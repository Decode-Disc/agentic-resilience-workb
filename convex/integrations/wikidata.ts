/**
 * Wikidata official-website lookups: for a company identified by its SEC CIK,
 * and for a document producer identified by name and site.
 *
 * Wikidata stores the SEC CIK in `P5531` and official websites in `P856`.
 * Each `P856` statement has a rank (`preferred`, `normal`, `deprecated`) and
 * may carry a `P407` (language of work) qualifier, which is how regional
 * variants such as `nvidia.cn` are distinguished from the main site.
 *
 * The API needs no key but limits each client's request rate. Company callers
 * cache the resolved website and treat every failure as "unavailable": the Exa
 * search remains the last resort. Raw API payloads stay inside this module; callers
 * receive a domain outcome only.
 */

import { PUBLIC_READER_USER_AGENT } from "@convex/domain/publicReaderIdentity";
import { WIKIDATA_RESPONSE_MAX_BYTES } from "@convex/resourcePolicy";
import { AGGREGATOR_DOMAINS, registrableIdentity } from "./websiteResolver";

const WIKIDATA_API_URL = "https://www.wikidata.org/w/api.php";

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

function wikidataClaimsUrl(
    entityId: string,
    property: "P856" | "P123",
): string {
    const url = new URL(WIKIDATA_API_URL);
    url.searchParams.set("action", "wbgetclaims");
    url.searchParams.set("entity", entityId);
    url.searchParams.set("property", property);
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
        ? registrableIdentity(mainHost)?.brand
        : undefined;
    const additionalWebsiteHosts =
        mainHost && mainBrand
            ? [
                  ...new Set(
                      websites.flatMap((website) => {
                          const host = websiteHost(website.url);
                          if (!host || host === mainHost) return [];
                          const identity = registrableIdentity(host);
                          return identity &&
                              identity.brand === mainBrand &&
                              !AGGREGATOR_DOMAINS.has(identity.domain)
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
    | { kind: "failed"; errorCode: string; retryAfter?: string };

function rateLimited(response: Response): JsonRead {
    const retryAfter = response.headers.get("retry-after");
    return {
        kind: "failed",
        errorCode: "rate_limited",
        ...(retryAfter ? { retryAfter } : {}),
    };
}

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
                "User-Agent": deps.userAgent ?? PUBLIC_READER_USER_AGENT,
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
        return response.status === 429
            ? rateLimited(response)
            : { kind: "failed", errorCode: `http_${response.status}` };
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
    let value: unknown;
    try {
        value = JSON.parse(text + decoder.decode());
    } catch {
        return { kind: "failed", errorCode: "invalid_response" };
    }
    // The Action API also reports errors as HTTP 200 with an `error` object.
    const error = isRecord(value) ? value.error : undefined;
    if (!isRecord(error)) return { kind: "ok", value };
    const code = typeof error.code === "string" ? error.code : "error";
    return code === "ratelimited" || code === "maxlag"
        ? rateLimited(response)
        : { kind: "failed", errorCode: `api_${code}` };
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
    if (search.kind === "failed")
        return { kind: "failed", errorCode: search.errorCode };
    const entityIds = parseWikidataCikSearch(search.value);
    if (entityIds.length === 0) return { kind: "missing" };
    if (entityIds.length > 1) return { kind: "ambiguous" };
    const [entityId] = entityIds;
    if (!entityId) return { kind: "missing" };
    const claims = await readJson(deps, wikidataClaimsUrl(entityId, "P856"));
    if (claims.kind === "failed")
        return { kind: "failed", errorCode: claims.errorCode };
    return selectWikidataOfficialWebsite(
        parseWikidataOfficialWebsites(claims.value),
    );
}

export type ProducerOfficialSite = { itemId: string; url: string };

export type ProducerSitesOutcome =
    | { kind: "found"; sites: ProducerOfficialSite[] }
    | { kind: "none" }
    /** `retryAfter` is the provider's `Retry-After` header on `rate_limited`. */
    | { kind: "failed"; errorCode: string; retryAfter?: string };

/** The producer name as looked up: line breaks and control characters are only separators. */
export function normalizedProducerName(name: string): string {
    return name.replace(/[\s\p{Cc}]+/gu, " ").trim();
}

/**
 * The name as full-text search terms. It is untrusted, so the characters and
 * words that CirrusSearch reads as operators are removed or lowercased: phrases,
 * wildcards, fuzziness, escapes, `keyword:` filters, boolean operators and a
 * leading negation. Punctuation inside ordinary names stays.
 */
function producerSearchTerms(name: string): string {
    return name
        .replace(/["*?~\\|:]|&&/g, " ")
        .replace(/(^|\s)[-!+]+/g, "$1")
        .replace(/\b(AND|OR|NOT)\b/g, (word) => word.toLocaleLowerCase("en"))
        .replace(/\s+/g, " ")
        .trim();
}

function wikidataSearchUrl(params: Record<string, string>): string {
    return `${WIKIDATA_API_URL}?${new URLSearchParams({
        action: "query",
        ...params,
        format: "json",
        formatversion: "2",
    })}`;
}

/**
 * Domain bound: the matches read from each producer search, one result page.
 * A match beyond them is missed.
 */
const PRODUCER_SEARCH_LIMIT = "50";

/** Items holding a website whose words match the name, with their names. */
function producerCandidatesUrl(terms: string): string {
    return wikidataSearchUrl({
        generator: "search",
        gsrsearch: `${terms} haswbstatement:P856`,
        gsrnamespace: "0",
        gsrlimit: PRODUCER_SEARCH_LIMIT,
        prop: "entityterms",
        wbetterms: "label|alias",
        wbetlanguage: "en",
    });
}

/** The candidates whose label or alias is the name, with or without "The". */
function namedItems(payload: unknown, name: string): string[] | undefined {
    if (!isRecord(payload) || payload.batchcomplete === undefined)
        return undefined;
    // A search without any result carries no `query` at all.
    if (payload.query === undefined) return [];
    const pages = isRecord(payload.query) ? payload.query.pages : undefined;
    if (!Array.isArray(pages)) return undefined;
    const lowered = name.toLocaleLowerCase("en");
    const names = new Set([lowered, lowered.replace(/^the /, "")]);
    return pages.flatMap((page) => {
        if (!isRecord(page) || typeof page.title !== "string") return [];
        const terms = isRecord(page.entityterms) ? page.entityterms : {};
        const named = [terms.label, terms.alias]
            .flatMap((values) => (Array.isArray(values) ? values : []))
            .some(
                (term) =>
                    typeof term === "string" &&
                    names.has(term.toLocaleLowerCase("en")),
            );
        return named ? [page.title] : [];
    });
}

/**
 * The root addresses of a domain. The search matches a `P856` value exactly, so
 * each spelling is listed.
 */
function rootAddresses(domain: string): string[] {
    return ["http", "https"].flatMap((scheme) =>
        ["", "www."].flatMap((prefix) =>
            ["", "/"].map((path) => `${scheme}://${prefix}${domain}${path}`),
        ),
    );
}

/** Items with one of these websites, published by one of these organizations. */
function publishedSitesUrl(
    publisherIds: string[],
    addresses: string[],
): string {
    const anyOf = (values: string[]) => `haswbstatement:${values.join("|")}`;
    return wikidataSearchUrl({
        list: "search",
        srsearch: `${anyOf(publisherIds.map((id) => `P123=${id}`))} ${anyOf(
            addresses.map((address) => `P856=${address}`),
        )}`,
        srlimit: PRODUCER_SEARCH_LIMIT,
    });
}

function searchHits(payload: unknown): string[] | undefined {
    const query = isRecord(payload) ? payload.query : undefined;
    const search = isRecord(query) ? query.search : undefined;
    if (!Array.isArray(search)) return undefined;
    return [...parseWikidataCikSearch(payload)];
}

/** One property of an item. A payload without `claims` is not an empty item. */
async function readClaims(
    deps: Parameters<typeof readJson>[0],
    entityId: string,
    property: "P856" | "P123",
): Promise<JsonRead> {
    const read = await readJson(deps, wikidataClaimsUrl(entityId, property));
    if (read.kind === "failed") return read;
    return isRecord(read.value) && isRecord(read.value.claims)
        ? read
        : { kind: "failed", errorCode: "invalid_response" };
}

/** The non-deprecated publishers (`P123`) in a `wbgetclaims` payload. */
function publisherIds(payload: unknown): string[] {
    const claims = isRecord(payload) ? payload.claims : undefined;
    const p123 = isRecord(claims) ? claims.P123 : undefined;
    if (!Array.isArray(p123)) return [];
    return p123.flatMap((claim) => {
        if (!isRecord(claim) || claim.rank === "deprecated") return [];
        const mainsnak = isRecord(claim.mainsnak) ? claim.mainsnak : undefined;
        const datavalue = isRecord(mainsnak?.datavalue)
            ? mainsnak.datavalue
            : undefined;
        const id = qualifierEntityId(datavalue?.value);
        return id ? [id] : [];
    });
}

/**
 * Official websites Wikidata lists for a producer of this name: the items with
 * that label or alias, then their websites, then the sites at the root of the
 * document's domain that those items publish. The document's host only widens
 * the search to such a published site; it confirms nothing. Requests run in
 * series without retry and any failure fails the whole lookup. The caller owns
 * the deadline.
 */
export async function lookupProducerOfficialSites(
    name: string,
    documentHost: string,
    deps: {
        fetch: WikidataFetch;
        signal?: AbortSignal;
        userAgent?: string;
    },
): Promise<ProducerSitesOutcome> {
    const normalizedName = normalizedProducerName(name);
    const terms = producerSearchTerms(normalizedName);
    if (!terms) return { kind: "none" };
    const invalid = { kind: "failed", errorCode: "invalid_response" } as const;

    const candidates = await readJson(deps, producerCandidatesUrl(terms));
    if (candidates.kind === "failed") return candidates;
    const itemIds = namedItems(candidates.value, normalizedName);
    if (!itemIds) return invalid;

    const sites = new Map<string, ProducerOfficialSite>();
    const addSite = (itemId: string, url: string) =>
        sites.set(`${itemId} ${url}`, { itemId, url });
    for (const itemId of itemIds) {
        const claims = await readClaims(deps, itemId, "P856");
        if (claims.kind === "failed") return claims;
        for (const { url } of parseWikidataOfficialWebsites(claims.value))
            addSite(itemId, url);
    }

    const domain = registrableIdentity(documentHost)?.domain;
    if (itemIds.length > 0 && domain) {
        const addresses = rootAddresses(domain);
        const published = await readJson(
            deps,
            publishedSitesUrl(itemIds, addresses),
        );
        if (published.kind === "failed") return published;
        const hits = searchHits(published.value);
        if (!hits) return invalid;
        for (const hit of hits) {
            const claims = await readClaims(deps, hit, "P856");
            if (claims.kind === "failed") return claims;
            const urls = parseWikidataOfficialWebsites(claims.value)
                .map((website) => website.url)
                .filter((url) =>
                    addresses.includes(url.toLocaleLowerCase("en")),
                );
            let publishers = itemIds;
            // With several organizations, the hit does not say which published it.
            if (itemIds.length > 1) {
                const publisherClaims = await readClaims(deps, hit, "P123");
                if (publisherClaims.kind === "failed") return publisherClaims;
                const stated = publisherIds(publisherClaims.value);
                publishers = itemIds.filter((id) => stated.includes(id));
            }
            for (const publisher of publishers)
                for (const url of urls) addSite(publisher, url);
        }
    }
    return sites.size > 0
        ? { kind: "found", sites: [...sites.values()] }
        : { kind: "none" };
}
