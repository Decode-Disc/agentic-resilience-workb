/**
 * Decides, from recorded facts only, whether a document comes from the producer
 * it names. No model judgement and no I/O. The website the model proposes never
 * confirms anything: it only chooses among organizations Wikidata already lists
 * under the stated name.
 */

import { registrableIdentity } from "@convex/integrations/websiteResolver";
import { type Infer, v } from "convex/values";
import type { DocumentProducer, PageDeclaration } from "./sourcesContracts";

/** Platforms hosting many companies' investor pages: the host alone names no company. */
const SHARED_INVESTOR_RELATIONS_HOSTS = [
    "q4cdn.com",
    "q4inc.com",
    "q4ir.com",
    "nasdaqomx.com",
];

export function normalizedHost(value: string): string {
    try {
        return new URL(value).hostname
            .toLocaleLowerCase("en")
            .replace(/^www\./, "");
    } catch {
        return "";
    }
}

function matchesHost(host: string, registeredHost: string): boolean {
    return host === registeredHost || host.endsWith(`.${registeredHost}`);
}

/** A stored official host may be a bare host name or a URL; both normalize to a host. */
function normalizedRegisteredHost(value: string): string {
    return (
        normalizedHost(value) ||
        value
            .trim()
            .toLocaleLowerCase("en")
            .replace(/^www\./, "")
    );
}

function isSharedInvestorRelationsHost(host: string): boolean {
    return SHARED_INVESTOR_RELATIONS_HOSTS.some((shared) =>
        matchesHost(host, shared),
    );
}

type CompanySites = {
    websiteUrl?: string;
    additionalWebsiteHosts?: ReadonlyArray<string>;
    investorRelationsUrl?: string;
};

/** Whose official host this is when code alone can tell: the SEC or the company. */
export function officialHostOwner(
    host: string,
    company: CompanySites | undefined,
): "regulator" | "company" | undefined {
    if (matchesHost(host, "sec.gov")) return "regulator";
    const companyHost = normalizedHost(company?.websiteUrl ?? "");
    if (companyHost && matchesHost(host, companyHost)) return "company";
    if (
        company?.additionalWebsiteHosts?.some((additionalHost) =>
            matchesHost(host, normalizedRegisteredHost(additionalHost)),
        )
    )
        return "company";
    const investorHost = normalizedHost(company?.investorRelationsUrl ?? "");
    if (
        investorHost &&
        matchesHost(host, investorHost) &&
        !isSharedInvestorRelationsHost(host)
    )
        return "company";
    return undefined;
}

export const producerConfirmationValidator = v.union(
    v.object({
        state: v.literal("confirmed"),
        check: v.union(
            v.literal("official_host"),
            v.literal("address"),
            v.literal("declared_original"),
            v.literal("title_search"),
        ),
        // The document itself, the official site, the declared original, or the page found, respectively.
        address: v.string(),
    }),
    v.object({
        state: v.literal("not_confirmed"),
        reason: v.literal("no_known_official_site"),
    }),
    v.object({
        state: v.literal("not_confirmed"),
        reason: v.literal("not_found_on_official_site"),
    }),
    // The title search could not run or end; a later delivery tries again.
    v.object({
        state: v.literal("not_confirmed"),
        reason: v.literal("search_not_run"),
        cause: v.union(
            v.literal("paid_work_disabled"),
            v.literal("exa_not_configured"),
            v.literal("rate_limited"),
            v.literal("provider_unavailable"),
            v.literal("no_usable_title"),
        ),
    }),
    // The name belongs to several organizations and nothing tells them apart.
    v.object({
        state: v.literal("not_confirmed"),
        reason: v.literal("ambiguous_name"),
    }),
    // The lookup failed after its attempts; a later delivery tries again.
    v.object({
        state: v.literal("not_confirmed"),
        reason: v.literal("lookup_unavailable"),
    }),
    v.object({ state: v.literal("not_established") }),
);
export type ProducerConfirmation = Infer<typeof producerConfirmationValidator>;
export type SearchNotRunCause = Extract<
    ProducerConfirmation,
    { reason: "search_not_run" }
>["cause"];

/** What the recorded facts alone decide: an outcome, or a title search on these sites. */
export type RecordedFactsResult =
    | ProducerConfirmation
    | {
          state: "not_confirmed";
          reason: "not_on_official_site";
          officialSites: string[];
      };

/** An http(s) address in parsed form, or nothing. It is not resolved or fetched. */
export function webAddress(value: string, base?: string): URL | undefined {
    try {
        const url = new URL(value, base);
        return url.protocol === "https:" || url.protocol === "http:"
            ? url
            : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Whether the address is on the site: same host or a subdomain of it, and under
 * the site's path and query when it has them, so that one page of a shared
 * platform never confirms the whole platform.
 */
function isOnSite(address: URL, site: URL): boolean {
    if (!matchesHost(normalizedHost(address.href), normalizedHost(site.href)))
        return false;
    const segments = address.pathname.split("/").filter(Boolean);
    return (
        site.pathname
            .split("/")
            .filter(Boolean)
            .every((segment, index) => segments[index] === segment) &&
        [...site.searchParams].every(([name, value]) =>
            address.searchParams.getAll(name).includes(value),
        )
    );
}

export function confirmProducer(input: {
    documentUrl: string;
    company: CompanySites | undefined;
    producer: DocumentProducer | undefined;
    /** Official websites Wikidata lists under the stated producer name, per organization. */
    officialSites: ReadonlyArray<{ itemId: string; url: string }>;
    declarations: ReadonlyArray<PageDeclaration>;
}): RecordedFactsResult {
    const { documentUrl } = input;
    if (officialHostOwner(normalizedHost(documentUrl), input.company))
        return {
            state: "confirmed",
            check: "official_host",
            address: documentUrl,
        };
    if (input.producer?.state !== "stated") return { state: "not_established" };

    const sites = input.officialSites.flatMap(({ itemId, url }) => {
        const parsed = webAddress(url);
        return parsed ? [{ itemId, url, parsed }] : [];
    });
    if (sites.length === 0)
        return { state: "not_confirmed", reason: "no_known_official_site" };
    const siteOf = (address: URL | undefined) =>
        address && sites.find((site) => isOnSite(address, site.parsed));

    const hostingSite = siteOf(webAddress(documentUrl));
    if (hostingSite)
        return {
            state: "confirmed",
            check: "address",
            address: hostingSite.url,
        };
    // Only an original counts: what a page says about its own publisher proves nothing.
    for (const { kind, value } of input.declarations) {
        if (kind !== "canonical_url" && kind !== "based_on") continue;
        const original = webAddress(value, documentUrl);
        if (original && siteOf(original))
            return {
                state: "confirmed",
                check: "declared_original",
                address: original.href,
            };
    }
    let organization = sites;
    if (new Set(sites.map((site) => site.itemId)).size > 1) {
        const proposed = webAddress(input.producer.officialWebsite ?? "");
        const chosen = new Set(
            proposed
                ? sites
                      .filter((site) => isOnSite(proposed, site.parsed))
                      .map((site) => site.itemId)
                : [],
        );
        if (chosen.size !== 1)
            return { state: "not_confirmed", reason: "ambiguous_name" };
        organization = sites.filter((site) => chosen.has(site.itemId));
    }
    return {
        state: "not_confirmed",
        reason: "not_on_official_site",
        officialSites: [...new Set(organization.map((site) => site.url))],
    };
}

/** The title as words, without case, punctuation, quotes or dashes. */
function words(value: string): string[] {
    return value
        .normalize("NFKC")
        .toLocaleLowerCase("en")
        .split(/[^\p{L}\p{M}\p{N}\p{Sc}]+/u)
        .filter(Boolean);
}

type TitledDocument = {
    title: string;
    documentUrl: string;
    producerName: string;
    officialSites: ReadonlyArray<string>;
};

/** How a title may sign itself: the producer, or a hosting or official site by host or brand label. */
function attributionNames(producerName: string, addresses: string[]) {
    const hosts = addresses.map(normalizedHost).filter(Boolean);
    return new Set(
        [
            producerName,
            ...hosts,
            ...hosts.map((host) => registrableIdentity(host)?.brand ?? ""),
        ]
            .map((name) => words(name).join(""))
            .filter(Boolean),
    );
}

/** `| X`, `- X`, `– X`, `— X` or `By X`: hyphens and `By` only between spaces. */
const ATTRIBUTION_SEPARATOR = /\s*\|\s*|\s+[-–—]\s+|\s+By\s+/gu;

/** The title without one trailing attribution; any other last part belongs to it. */
function withoutAttribution(title: string, names: ReadonlySet<string>) {
    for (const match of [...title.matchAll(ATTRIBUTION_SEPARATOR)].reverse()) {
        const head = title.slice(0, match.index);
        const tail = title.slice(match.index + match[0].length);
        if (words(head).length > 0 && names.has(words(tail).join("")))
            return head;
    }
    return title;
}

/** A link, a host name or a bare signature is no title to search for. */
export function hasSearchableTitle(document: TitledDocument): boolean {
    const { title, documentUrl, producerName, officialSites } = document;
    const names = attributionNames(producerName, [
        documentUrl,
        ...officialSites,
    ]);
    const text = words(title).join("");
    return (
        !!text &&
        !webAddress(title.trim()) &&
        !names.has(text) &&
        !names.has(text.replace(/^www/, ""))
    );
}

/** The root address names the site, not a document of it. */
function isSiteRoot(address: URL, site: URL) {
    const depth = (url: URL) => url.pathname.split("/").filter(Boolean).length;
    return depth(address) === depth(site);
}

/**
 * The address of the first result that is a page of an official site under the
 * document's own title. Titles match word for word once one trailing
 * attribution is removed from each: a missed match is better than a false one.
 */
export function findSameTitleOnSite(
    input: TitledDocument & {
        results: ReadonlyArray<{ url: string; title: string }>;
    },
): string | undefined {
    const sites = input.officialSites.flatMap((url) => webAddress(url) ?? []);
    return input.results.find((result) => {
        const address = webAddress(result.url);
        if (
            !address ||
            !sites.some(
                (site) => isOnSite(address, site) && !isSiteRoot(address, site),
            )
        )
            return false;
        const names = attributionNames(input.producerName, [
            input.documentUrl,
            result.url,
            ...input.officialSites,
        ]);
        const compared = (title: string) =>
            words(withoutAttribution(title, names)).join(" ");
        return compared(result.title) === compared(input.title);
    })?.url;
}
