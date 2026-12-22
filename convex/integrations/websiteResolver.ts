/**
 * Cascade resolver for a company's marketing/customer website URL.
 *
 * Layered architecture: this is a pure function that takes its dependencies
 * (the Exa client adapter and the SEC-IR classifier) as injected arguments.
 * Convex wiring in `companyResolution.ts` builds these deps; tests inject
 * mocks. No Exa-specific types leak out — the only types exported here are
 * domain shapes (`WebsiteResolution`).
 *
 * Cascade order (cheapest first):
 *   1. SEC `investorWebsite`, accepted only when `classifyIr` returns it
 *      (i.e. it is not an IR-vendor subdomain).
 *   2. Exa `category: 'company'` search — semantic index returns the real
 *      homepage even for renamed/hyphenated/non-`.com` companies. Picks the
 *      best candidate via `pickBestExaCompanyResult`.
 *   3. `null` — honest "we could not resolve". The UI renders the building
 *      icon fallback.
 *
 * The company-resolution action runs a Wikidata-by-CIK step before this search
 * stage; this module stays free of provider payloads and owns the Exa pick.
 */

import { parse } from "tldts";

/** Bump when the cascade or its selection rules change, so cached websites resolve again. */
export const WEBSITE_RESOLVER_VERSION = "wikidata-company-website-v3";

export type WebsiteSource = "sec_ir" | "wikidata" | "exa" | "probe";

export type WebsiteResolution = {
    url: string;
    source: WebsiteSource;
};

/** Normalized Exa result shape after the adapter strips provider-specific data. */
export type ExaCompanyCandidate = {
    url: string;
    /** Entity name returned by Exa's structured company data, or page title. */
    entityName: string;
};

/** Injected HTTP-level Exa search. The adapter in exa.ts builds this. */
export type ExaCompanySearch = (
    query: string,
) => Promise<ReadonlyArray<ExaCompanyCandidate>>;

/** Injected SEC-IR classifier. Twin of `classifyIrAsWebsite` from sec.ts. */
export type ClassifyIrUrl = (
    investorRelationsUrl: string | undefined,
) => string | undefined;

export const AGGREGATOR_DOMAINS = new Set([
    "wikipedia.org",
    "wikimedia.org",
    "crunchbase.com",
    "linkedin.com",
    "bloomberg.com",
    "reuters.com",
    "forbes.com",
    "glassdoor.com",
    "indeed.com",
    "yahoo.com",
    "marketwatch.com",
    "stockanalysis.com",
    "macrotrends.net",
    "businessinsider.com",
    "wsj.com",
    "sec.gov",
    "nyse.com",
    "nasdaq.com",
]);

function parseHostname(url: string): string | null {
    try {
        return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
        return null;
    }
}

/**
 * Registrable identity of a hostname, shared by aggregator rejection, the Exa
 * tie ambiguity check and the Wikidata same-brand filter.
 *
 * Private suffixes are deliberately not allowed: `nvidia.github.io` is hosted
 * on GitHub's shared platform, so its registrable owner is `github.io`, not
 * NVIDIA. IP addresses have no registrable identity and are rejected.
 */
export function registrableIdentity(
    hostname: string,
): { domain: string; brand: string } | null {
    const { domain, domainWithoutSuffix } = parse(hostname, {
        allowPrivateDomains: false,
    });
    return domain && domainWithoutSuffix
        ? { domain, brand: domainWithoutSuffix }
        : null;
}

function isAggregator(hostname: string | null): boolean {
    if (!hostname) {
        return true;
    }
    const identity = registrableIdentity(hostname);
    return (
        !identity ||
        AGGREGATOR_DOMAINS.has(identity.domain) ||
        AGGREGATOR_DOMAINS.has(hostname)
    );
}

function pathDepth(url: string): number {
    try {
        const u = new URL(url);
        const segments = u.pathname.split("/").filter(Boolean);
        return segments.length;
    } catch {
        return Number.POSITIVE_INFINITY;
    }
}

function normalizeForMatch(value: string): Set<string> {
    return new Set(
        value
            .toLowerCase()
            .replace(/[.,&!"?()[\]']/g, " ")
            .replace(/inc|corp|corporation|holdings|limited|ltd|co\b/g, " ")
            .split(/\s+/)
            .filter((token) => token.length > 1),
    );
}

/**
 * Scores an Exa candidate against the company's legal name. Returns a number
 * where higher is better, or `null` when the candidate should be discarded
 * outright (aggregator host, no token overlap).
 */
function scoreCandidate(
    candidate: ExaCompanyCandidate,
    legalNameTokens: Set<string>,
    ticker: string,
): number | null {
    const hostname = parseHostname(candidate.url);
    if (isAggregator(hostname)) {
        return null;
    }
    const entityTokens = normalizeForMatch(candidate.entityName);
    if (legalNameTokens.size === 0) {
        return null;
    }
    let overlap = 0;
    for (const token of legalNameTokens) {
        if (entityTokens.has(token)) {
            overlap += 1;
        }
    }
    const overlapRatio = overlap / legalNameTokens.size;
    if (overlapRatio === 0) {
        return null;
    }
    const tickerBonus = entityTokens.has(ticker.toLowerCase()) ? 0.05 : 0;
    // No root-path bonus: it made a regional root outrank the main site's
    // localized home page. Path depth only breaks ties within one domain.
    return overlapRatio + tickerBonus;
}

function registrableDomain(url: string): string {
    const hostname = parseHostname(url);
    if (!hostname) return "";
    return registrableIdentity(hostname)?.domain ?? "";
}

/** Whether the candidate's registrable brand is one of the company's legal-name tokens. */
function brandMatchesLegalName(
    url: string,
    legalNameTokens: Set<string>,
): boolean {
    const hostname = parseHostname(url);
    if (!hostname) return false;
    const identity = registrableIdentity(hostname);
    return identity !== null && legalNameTokens.has(identity.brand);
}

/** Host labels, so an apex domain outranks a product subdomain on an otherwise equal candidate. */
function hostnameLabelCount(url: string): number {
    const hostname = parseHostname(url);
    return hostname ? hostname.split(".").length : Number.POSITIVE_INFINITY;
}

/**
 * Picks the best Exa candidate for a company's marketing homepage. Scoring
 * balances legal-name/token overlap and the ticker hint, while rejecting
 * aggregator domains outright. Among equal scores, candidates whose
 * registrable brand names the company rank above the rest; if those still
 * span different registrable domains the result is ambiguous and returns
 * `undefined` instead of letting result order decide. Within one domain the
 * shortest path wins, then the fewest host labels, then the URL.
 */
export function pickBestExaCompanyResult(
    candidates: ReadonlyArray<ExaCompanyCandidate>,
    company: { legalName: string; ticker: string },
): ExaCompanyCandidate | undefined {
    const legalNameTokens = normalizeForMatch(company.legalName);
    const scored = candidates.flatMap((candidate) => {
        const score = scoreCandidate(
            candidate,
            legalNameTokens,
            company.ticker,
        );
        return score === null ? [] : [{ candidate, score }];
    });
    const MINIMUM_SCORE_THRESHOLD = 0.5;
    const bestScore = Math.max(
        Number.NEGATIVE_INFINITY,
        ...scored.map((entry) => entry.score),
    );
    if (bestScore < MINIMUM_SCORE_THRESHOLD) {
        return undefined;
    }
    const best = scored.filter((entry) => entry.score === bestScore);
    const brandMatches = best.filter((entry) =>
        brandMatchesLegalName(entry.candidate.url, legalNameTokens),
    );
    const finalists = brandMatches.length > 0 ? brandMatches : best;
    const domains = new Set(
        finalists.map((entry) => registrableDomain(entry.candidate.url)),
    );
    if (domains.size > 1) {
        return undefined;
    }
    const [winner] = [...finalists].sort(
        (left, right) =>
            pathDepth(left.candidate.url) - pathDepth(right.candidate.url) ||
            hostnameLabelCount(left.candidate.url) -
                hostnameLabelCount(right.candidate.url) ||
            left.candidate.url.localeCompare(right.candidate.url),
    );
    return winner?.candidate;
}

/**
 * Decides whether a candidate URL should be canonicalized before persisting
 * as the company website. Strips trailing path segments when the URL points
 * to the homepage (depth 0 or 1 with a non-meaningful segment), keeps
 * otherwise. Always strips hash and port per the public-HTTPS contract.
 */
function canonicalizeWebsiteUrl(url: string): string {
    const parsed = new URL(url);
    parsed.hash = "";
    parsed.port = "";
    // Prefer the bare host as the canonical website: favicons resolve from
    // the hostname regardless of path, and a root URL is the most stable
    // bookmark. Deep paths like /early-careers pass through unchanged.
    if (pathDepth(parsed.toString()) <= 1) {
        parsed.pathname = "/";
    }
    return parsed.toString();
}

/**
 * Resolves the marketing website URL for a company. See module docstring for
 * the cascade rationale.
 *
 * Errors from the Exa adapter are swallowed and treated as "no result": a
 * transient provider failure must not break preflight. The auditor can spot a
 * persistent failure via the `providerCalls` records.
 */
export async function resolveWebsiteUrl(
    company: {
        legalName: string;
        ticker: string;
        investorRelationsUrl?: string;
    },
    deps: {
        exaSearch: ExaCompanySearch;
        classifyIr: ClassifyIrUrl;
    },
): Promise<WebsiteResolution | null> {
    const secWebsite = deps.classifyIr(company.investorRelationsUrl);
    if (secWebsite) {
        return { url: secWebsite, source: "sec_ir" };
    }

    const query = `${company.legalName} official website`;
    let results: ReadonlyArray<ExaCompanyCandidate>;
    try {
        results = await deps.exaSearch(query);
    } catch {
        return null;
    }
    const best = pickBestExaCompanyResult(results, company);
    if (!best) {
        return null;
    }
    return { url: canonicalizeWebsiteUrl(best.url), source: "exa" };
}
