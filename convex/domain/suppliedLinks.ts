import type { Doc, Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import { type Infer, v } from "convex/values";
import { captureAvailability, readingFailed } from "./sourceCaptureState";
import type { SourceReviewReads } from "./sourceReviewReads";
import { hasAnalystSourceProvenance } from "./sourceSelectionPolicy";

/** One link the analyst sent with a request: the dossier document it names, or why none was added. */
export const suppliedLinkValidator = v.union(
    v.object({ url: v.string(), sourceId: v.id("sources") }),
    v.object({
        url: v.string(),
        notAdded: v.union(
            v.literal("address_not_supported"),
            v.literal("excluded"),
            v.literal("dossier_full"),
            v.literal("preparation_ended"),
        ),
    }),
);
export type SuppliedLink = Infer<typeof suppliedLinkValidator>;

export const unopenedSuppliedDocumentValidator = v.object({
    sourceId: v.id("sources"),
    reason: v.union(v.literal("not_opened"), v.literal("unreadable")),
});
export type UnopenedSuppliedDocument = Infer<
    typeof unopenedSuppliedDocumentValidator
>;

/**
 * Supplied documents without a saved capture when preparation hands off, except those the analyst
 * excluded. A linked document can come from a search, so provenance alone does not identify them.
 */
export async function readUnopenedSuppliedDocuments(
    ctx: QueryCtx,
    reads: SourceReviewReads,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
): Promise<UnopenedSuppliedDocument[]> {
    const supplied = new Set<Id<"sources">>();
    for (const source of await reads.sources())
        if (hasAnalystSourceProvenance(source)) supplied.add(source._id);
    for await (const request of ctx.db
        .query("workbenchInstructions")
        .withIndex("by_run", (q) => q.eq("runId", preparation.runId)))
        if (request.preparationId === preparation._id)
            for (const link of request.links ?? [])
                if ("sourceId" in link) supplied.add(link.sourceId);
    const unopened: UnopenedSuppliedDocument[] = [];
    for (const sourceId of supplied) {
        const capture = await reads.captureState(sourceId);
        if (
            capture.committed ||
            (await reads.decision(preparation.corpusRevisionId, sourceId)) ===
                "rejected"
        )
            continue;
        unopened.push({
            sourceId,
            reason: readingFailed(captureAvailability(capture))
                ? "unreadable"
                : "not_opened",
        });
    }
    return unopened;
}

/** The handoff's unopened supplied documents as both readers list them, without those the analyst excluded since. */
export async function projectUnopenedSuppliedDocuments(
    reads: SourceReviewReads,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
) {
    const documents = [];
    for (const { sourceId, reason } of preparation.sourcesMission?.result
        ?.unopenedSuppliedDocuments ?? []) {
        const source = await reads.source(sourceId);
        if (
            source &&
            (await reads.decision(preparation.corpusRevisionId, sourceId)) !==
                "rejected"
        )
            documents.push({
                sourceId,
                title: source.title,
                url: source.canonicalUrl,
                reason,
            });
    }
    return documents;
}

const linkStatements = {
    not_opened: "Not opened",
    unreadable: "Could not be read",
    address_not_supported:
        "Not added because only public HTTPS addresses can be read",
    dossier_full: "Not added because the dossier reached its document limit",
    excluded: "Not opened because you excluded it",
} as const;

/** The analyst-facing account of a finished request's links; undefined when every link was opened. */
export function unopenedLinksStatement(
    links: readonly SuppliedLink[],
    unopened: readonly UnopenedSuppliedDocument[],
): string | undefined {
    const reasons = new Map(
        unopened.map(({ sourceId, reason }) => [sourceId, reason]),
    );
    const grouped = new Map<keyof typeof linkStatements, string[]>();
    for (const link of links) {
        const reason =
            "sourceId" in link
                ? reasons.get(link.sourceId)
                : link.notAdded === "preparation_ended"
                  ? "not_opened"
                  : link.notAdded;
        if (reason)
            grouped.set(reason, [...(grouped.get(reason) ?? []), link.url]);
    }
    return grouped.size
        ? [...grouped]
              .map(
                  ([reason, urls]) =>
                      `${linkStatements[reason]}: ${urls.join(", ")}.`,
              )
              .join(" ")
        : undefined;
}
