/**
 * Wikidata official-website lookup for a company identified by its SEC CIK.
 *
 * Wikidata stores the SEC CIK in `P5531` and official websites in `P856`.
 * Each `P856` statement has a rank (`preferred`, `normal`, `deprecated`) and
 * may carry a `P407` (language of work) qualifier, which is how regional
 * variants such as `nvidia.cn` are distinguished from the main site.
 *
 * The API needs no key but refuses bursts of requests, so callers cache the
 * resolved website and treat every failure as "unavailable": the Exa search
 * remains the last resort. Raw API payloads stay inside this module; callers
 * receive a domain outcome only.
 */

import { WIKIDATA_RESPONSE_MAX_BYTES } from "@convex/resourcePolicy";
import { AGGREGATOR_DOMAINS, registrableHost } from "./websiteResolver";

const WIKIDATA_API_URL = "https://www.wikidata.org/w/api.php";

/** Wikimedia asks for a descriptive agent; this is a project identifier, not a contact address. */
export const WIKIDATA_USER_AGENT = "AgenticResilienceWorkbench/1.0";

export type WikidataWebsiteRank = "preferred" | "normal" | "deprecated";

export type WikidataOfficialWebsite = {
    url: string;
    rank: WikidataWebsiteRank;
    /** `P407` qualifier value, present on regional or language-specific sites. */
    languageOfWork?: string;
};

export type WikidataWebsiteOutcome =
    | {
          kind: "resolved";
          url: string;
          /**
           * Normalized hosts of the company's other non-deprecated `P856`
           * values, excluding the main website host. Absent when the main site
           * is the only official website.
           */
          additionalWebsiteHosts?: string[];
      }
    | { kind: "ambiguous" }
    | { kind: "missing" }
    | { kind: "failed"; errorCode: string };

export type WikidataFetch = (
    url: string,
    init: { headers: Record<string, string>; signal?: AbortSignal },
) => Promise<Response>;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Zero-pads a CIK to the ten-digit form `P5531` stores. */
function paddedCik(cik: string): string | undefined {
    const digits = cik.replace(/\D/g, "");
    if (!digits || digits.length > 10) return undefined;
    return digits.padStart(10, "0");
}

function wikidataCikSearchUrl(cik: string): string | undefined {
    const padded = paddedCik(cik);
    if (!padded) return undefined;
    const url = new URL(WIKIDATA_API_URL);
    url.searchParams.set("action", "query");
    url.searchParams.set("list", "search");
    url.searchParams.set("srsearch", `haswbstatement:P5531=${padded}`);
    url.searchParams.set("srnamespace", "0");
    // Two rows are enough to detect a conflicting entity without reading more.
    url.searchParams.set("srlimit", "2");
    url.searchParams.set("format", "json");
    url.searchParams.set("formatversion", "2");
    return url.toString();
}

function wikidataOfficialWebsiteClaimsUrl(entityId: string): string {
    const url = new URL(WIKIDATA_API_URL);
    url.searchParams.set("action", "wbgetclaims");
    url.searchParams.set("entity", entityId);
    url.searchParams.set("property", "P856");
    url.searchParams.set("format", "json");
    return url.toString();
}

/** Entity ids returned by the CIK search, deduplicated in provider order. */
export function parseWikidataCikSearch(
    payload: unknown,
): ReadonlyArray<string> {
    const query = isRecord(payload) ? payload.query : undefined;
    const search = isRecord(query) ? query.search : undefined;
    if (!Array.isArray(search)) return [];
    const ids = search.flatMap((item) =>
        isRecord(item) &&
        typeof item.title === "string" &&
        /^Q\d+$/.test(item.title)
            ? [item.title]
            : [],
    );
    return [...new Set(ids)];
}

function parseRank(value: unknown): WikidataWebsiteRank | undefined {
    return value === "preferred" || value === "normal" || value === "deprecated"
        ? value
        : undefined;
}

function qualifierEntityId(value: unknown): string | undefined {
    if (typeof value === "string") return value;
    if (isRecord(value) && typeof value.id === "string") return value.id;
    return undefined;
}

/** Official websites from a `wbgetclaims` payload, deprecated statements excluded. */
export function parseWikidataOfficialWebsites(
    payload: unknown,
): ReadonlyArray<WikidataOfficialWebsite> {
    const claims = isRecord(payload) ? payload.claims : undefined;
    const p856 = isRecord(claims) ? claims.P856 : undefined;
    if (!Array.isArray(p856)) return [];
    const websites: Array<WikidataOfficialWebsite> = [];
    for (const claim of p856) {
        if (!isRecord(claim)) continue;
        const rank = parseRank(claim.rank) ?? "normal";
        if (rank === "deprecated") continue;
        const mainsnak = isRecord(claim.mainsnak) ? claim.mainsnak : undefined;
        const datavalue = isRecord(mainsnak?.datavalue)
            ? mainsnak.datavalue
            : undefined;
        const value = datavalue?.value;
        if (typeof value !== "string") continue;
        const qualifiers = isRecord(claim.qualifiers)
            ? claim.qualifiers
            : undefined;
        const languageClaims = qualifiers?.P407;
        const languageOfWork = Array.isArray(languageClaims)
            ? languageClaims
                  .map((qualifier) =>
                      isRecord(qualifier) && isRecord(qualifier.datavalue)
                          ? qualifierEntityId(qualifier.datavalue.value)
                          : undefined,
                  )
                  .find((id): id is string => id !== undefined)
            : undefined;
        websites.push({
            url: value,
            rank,
            ...(languageOfWork ? { languageOfWork } : {}),
        });
    }
    return websites;
}

function exactlyOne<T>(items: ReadonlyArray<T>): T | undefined {
    if (items.length !== 1) return undefined;
    const [only] = items;
    return only;
}

function isPersistableWebsiteUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password;
    } catch {
        return false;
    }
}

/** Lowercased host without a leading `www.`, or undefined for an unusable URL. */
function websiteHost(url: string): string | undefined {
    try {
        const host = new URL(url).hostname
            .toLocaleLowerCase("en")
            .replace(/^www\./, "");
        return host || undefined;
    } catch {
        return undefined;
    }
}

/** The brand label of a registrable domain: `nvidia` for `nvidia.com` or `nvidia.co.jp`. */
function brandLabel(domain: string): string {
    return domain.split(".")[0] ?? "";
}

/**
 * A resolved main website, plus the hosts of the company's other official
 * sites. A regional site is kept only when it shares the main site's brand and
 * is not a shared publishing platform: an openly editable `P856` value must not
 * make every document on an unrelated domain read as company-authored.
 */
function resolvedWebsite(
    url: string,
    websites: ReadonlyArray<WikidataOfficialWebsite>,
): WikidataWebsiteOutcome {
    const mainHost = websiteHost(url);
    const mainBrand = mainHost
        ? brandLabel(registrableHost(mainHost))
        : undefined;
    const additionalWebsiteHosts =
        mainHost && mainBrand
            ? [
                  ...new Set(
                      websites.flatMap((website) => {
                          const host = websiteHost(website.url);
                          if (!host || host === mainHost) return [];
                          const domain = registrableHost(host);
                          return brandLabel(domain) === mainBrand &&
                              !AGGREGATOR_DOMAINS.has(domain)
                              ? [host]
                              : [];
                      }),
                  ),
              ]
            : [];
    return additionalWebsiteHosts.length > 0
        ? { kind: "resolved", url, additionalWebsiteHosts }
        : { kind: "resolved", url };
}

/**
 * Chooses the main official website:
 * 1. the single `preferred` value;
 * 2. otherwise the single value;
 * 3. otherwise the only value without a `P407` language qualifier.
 * Several equally plausible values are ambiguous, never a silent first pick.
 * The hosts of the other non-deprecated values travel with the resolution, so a
 * regional official site is still recognized as the same company.
 */
export function selectWikidataOfficialWebsite(
    websites: ReadonlyArray<WikidataOfficialWebsite>,
): WikidataWebsiteOutcome {
    const unique = [
        ...new Map(
            websites
                .filter((website) => isPersistableWebsiteUrl(website.url))
                .map((website) => [website.url, website]),
        ).values(),
    ];
    if (unique.length === 0) return { kind: "missing" };
    const preferred = unique.filter((website) => website.rank === "preferred");
    const preferredWebsite = exactlyOne(preferred);
    if (preferredWebsite) return resolvedWebsite(preferredWebsite.url, unique);
    if (preferred.length > 1) return { kind: "ambiguous" };
    const normal = unique.filter((website) => website.rank === "normal");
    const onlyNormal = exactlyOne(normal);
    if (onlyNormal) return resolvedWebsite(onlyNormal.url, unique);
    if (normal.length === 0) return { kind: "missing" };
    const unqualified = normal.filter(
        (website) => website.languageOfWork === undefined,
    );
    const onlyUnqualified = exactlyOne(unqualified);
    return onlyUnqualified
        ? resolvedWebsite(onlyUnqualified.url, unique)
        : { kind: "ambiguous" };
}

type JsonRead =
    | { kind: "ok"; value: unknown }
    | { kind: "failed"; errorCode: string };

async function readJson(
    deps: {
        fetch: WikidataFetch;
        signal?: AbortSignal;
        userAgent?: string;
    },
    url: string,
): Promise<JsonRead> {
    let response: Response;
    try {
        response = await deps.fetch(url, {
            headers: {
                Accept: "application/json",
                "User-Agent": deps.userAgent ?? WIKIDATA_USER_AGENT,
            },
            ...(deps.signal ? { signal: deps.signal } : {}),
        });
    } catch (error) {
        return {
            kind: "failed",
            errorCode: error instanceof Error ? error.name : "network_error",
        };
    }
    if (!response.ok) {
        await response.body?.cancel();
        return {
            kind: "failed",
            errorCode:
                response.status === 429
                    ? "rate_limited"
                    : `http_${response.status}`,
        };
    }
    const declared = Number(response.headers.get("content-length"));
    if (declared > WIKIDATA_RESPONSE_MAX_BYTES) {
        await response.body?.cancel();
        return { kind: "failed", errorCode: "response_too_large" };
    }
    const reader = response.body?.getReader();
    if (!reader) return { kind: "failed", errorCode: "invalid_response" };
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = "";
    try {
        while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            bytes += chunk.value.byteLength;
            if (bytes > WIKIDATA_RESPONSE_MAX_BYTES) {
                await reader.cancel();
                return { kind: "failed", errorCode: "response_too_large" };
            }
            text += decoder.decode(chunk.value, { stream: true });
        }
    } catch (error) {
        return {
            kind: "failed",
            errorCode: error instanceof Error ? error.name : "network_error",
        };
    } finally {
        reader.releaseLock();
    }
    try {
        return { kind: "ok", value: JSON.parse(text + decoder.decode()) };
    } catch {
        return { kind: "failed", errorCode: "invalid_response" };
    }
}

/**
 * Resolves the official website of the company with this CIK.
 *
 * One attempt, no retry: a failure already falls back to the Exa search, and
 * retrying a `429` is exactly the burst Wikidata refuses. The caller owns the
 * deadline (`COMPANY_WEBSITE_TIMEOUT_MS` through `withWebsiteTimeout`).
 */
export async function lookupWikidataWebsite(
    cik: string,
    deps: {
        fetch: WikidataFetch;
        signal?: AbortSignal;
        userAgent?: string;
    },
): Promise<WikidataWebsiteOutcome> {
    const searchUrl = wikidataCikSearchUrl(cik);
    if (!searchUrl) return { kind: "missing" };
    const search = await readJson(deps, searchUrl);
    if (search.kind === "failed") return search;
    const entityIds = parseWikidataCikSearch(search.value);
    if (entityIds.length === 0) return { kind: "missing" };
    if (entityIds.length > 1) return { kind: "ambiguous" };
    const [entityId] = entityIds;
    if (!entityId) return { kind: "missing" };
    const claims = await readJson(
        deps,
        wikidataOfficialWebsiteClaimsUrl(entityId),
    );
    if (claims.kind === "failed") return claims;
    return selectWikidataOfficialWebsite(
        parseWikidataOfficialWebsites(claims.value),
    );
}
