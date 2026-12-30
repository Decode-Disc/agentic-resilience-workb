/**
 * What the analyst is told about who produced a document: code settles official
 * hosts, the latest qualification states the producer of the others, and the
 * saved check says whether that statement was confirmed. Item ids and provider
 * causes stay on the server.
 */

import { type Infer, v } from "convex/values";
import {
    normalizedHost,
    officialHostOwner,
    type ProducerConfirmation,
    type SearchNotRunCause,
} from "./producerConfirmation";
import { type DocumentProducer, producerNature } from "./sourcesContracts";

// A confirmation by official host names the owner itself, so it is never shown as a check.
const confirmedCheckValidator = v.object({
    state: v.literal("confirmed"),
    check: v.union(
        v.literal("address"),
        v.literal("declared_original"),
        v.literal("title_search"),
    ),
    address: v.string(),
});

const producerCheckValidator = v.union(
    v.object({ state: v.literal("pending") }),
    confirmedCheckValidator,
    v.object({
        state: v.literal("not_confirmed"),
        reason: v.union(
            v.literal("no_known_official_site"),
            v.literal("not_found_on_official_site"),
            v.literal("ambiguous_name"),
            v.literal("lookup_unavailable"),
        ),
    }),
    v.object({
        state: v.literal("not_confirmed"),
        reason: v.literal("search_not_run"),
        // Why the search could not run, only where it helps read the document.
        limit: v.optional(
            v.union(
                v.literal("no_searchable_title"),
                v.literal("search_unavailable"),
            ),
        ),
    }),
);
export type ProducerCheck = Infer<typeof producerCheckValidator>;

export const sourceProducerValidator = v.union(
    v.object({
        state: v.literal("official"),
        owner: v.union(v.literal("regulator"), v.literal("company")),
    }),
    v.object({
        state: v.literal("stated"),
        name: v.string(),
        nature: producerNature,
        check: producerCheckValidator,
    }),
    v.object({ state: v.literal("not_established") }),
    v.object({ state: v.literal("declared_by_site"), name: v.string() }),
    // Qualified before producers were recorded.
    v.object({ state: v.literal("not_stated") }),
    v.object({ state: v.literal("not_examined") }),
);
export type SourceProducer = Infer<typeof sourceProducerValidator>;

// Paid-work and configuration causes are operational and have no entry.
const searchLimits: Partial<
    Record<SearchNotRunCause, "no_searchable_title" | "search_unavailable">
> = {
    no_usable_title: "no_searchable_title",
    rate_limited: "search_unavailable",
    provider_unavailable: "search_unavailable",
};

function producerCheck(
    outcome: ProducerConfirmation | undefined,
): ProducerCheck {
    // `not_established` answers an unstated producer, so it says nothing about a stated one.
    if (!outcome || outcome.state === "not_established")
        return { state: "pending" };
    if (outcome.state === "confirmed") {
        const { check, address } = outcome;
        // Reached only when the company no longer lists the host that confirmed it.
        return check === "official_host"
            ? { state: "pending" }
            : { state: "confirmed", check, address };
    }
    if (outcome.reason !== "search_not_run") return outcome;
    const limit = searchLimits[outcome.cause];
    return {
        state: "not_confirmed",
        reason: "search_not_run",
        ...(limit ? { limit } : {}),
    };
}

/** A PDF by saved format or by address, including captures saved before the format field. */
export function isPdfDocument(
    urls: readonly string[],
    format?: "pdf",
): boolean {
    return (
        format === "pdf" ||
        urls.some(
            (url) =>
                URL.canParse(url) &&
                new URL(url).pathname.toLowerCase().endsWith(".pdf"),
        )
    );
}

export function projectSourceProducer(input: {
    documentUrl: string;
    company: Parameters<typeof officialHostOwner>[1];
    /** The latest qualification's statement and saved outcome; absent when the document was not examined. */
    qualification:
        | { producer?: DocumentProducer; outcome?: ProducerConfirmation }
        | undefined;
    /** The `publishingSiteName` result, offered only for a signed article that is neither a PDF nor an SEC filing. */
    siteName?: string;
}): SourceProducer {
    const ownerOf = (url: string) =>
        officialHostOwner(normalizedHost(url), input.company);
    const saved = input.qualification?.outcome;
    // The check judges where the capture ended up, which can be official when the shown address is not.
    const owner =
        ownerOf(input.documentUrl) ??
        (saved?.state === "confirmed" && saved.check === "official_host"
            ? ownerOf(saved.address)
            : undefined);
    if (owner) return { state: "official", owner };
    if (!input.qualification) return { state: "not_examined" };
    const { producer, outcome } = input.qualification;
    if (!producer) return { state: "not_stated" };
    if (producer.state !== "stated")
        return producer.state === "not_established" && input.siteName
            ? { state: "declared_by_site", name: input.siteName }
            : { state: "not_established" };
    return {
        state: "stated",
        name: producer.name,
        nature: producer.nature,
        check: producerCheck(outcome),
    };
}
