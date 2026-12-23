import type { DataModel, Doc, Id } from "@convex/_generated/dataModel";
import type { GenericDatabaseReader } from "convex/server";
import { filingDocumentIdentity, secArchiveFiling } from "./framingUrls";
import {
    captureAvailability,
    readingFailed,
    sourceCaptureState,
} from "./sourceCaptureState";
import { readPreparationSourceDecision } from "./sourcePreparationAuthority";

/** The filing document an incoming address copies; a SEC address is never a copy. */
export function copiedFilingDocument(url: string) {
    return secArchiveFiling(url) ? undefined : filingDocumentIdentity(url);
}

/**
 * The dossier source that stands for a copy of its filing document, so the same
 * text is not read twice. A failed reading stands for nothing, since the copy
 * is then the fallback, unless the analyst excluded the source: the copy must
 * not get around that.
 */
export async function sourceStandingFor(
    db: GenericDatabaseReader<DataModel>,
    scope: {
        runId: Id<"researchRuns">;
        corpusRevisionId: Id<"corpusRevisions">;
    },
    identity: string,
    dossier: readonly Doc<"sources">[],
) {
    const standing: { source: Doc<"sources">; unread: boolean }[] = [];
    for (const source of dossier) {
        if (filingDocumentIdentity(source.canonicalUrl) !== identity) continue;
        const reading = captureAvailability(
            await sourceCaptureState({ db }, source._id),
        );
        if (
            readingFailed(reading) &&
            (await readPreparationSourceDecision(db, {
                ...scope,
                sourceId: source._id,
            })) !== "rejected"
        )
            continue;
        standing.push({
            source,
            unread: !["full", "partial", "unknown"].includes(reading),
        });
    }
    standing.sort(
        (a, b) =>
            Number(a.source.origin !== "sec") -
                Number(b.source.origin !== "sec") ||
            Number(a.unread) - Number(b.unread) ||
            a.source.canonicalUrl.localeCompare(b.source.canonicalUrl),
    );
    return standing[0]?.source;
}
