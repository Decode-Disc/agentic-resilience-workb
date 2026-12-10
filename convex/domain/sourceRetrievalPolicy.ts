import type { DataModel, Doc, Id } from "@convex/_generated/dataModel";
import {
    type DateEvidence,
    type DocumentDates,
    dateEvidenceKey,
    documentDates,
    documentDatesValidator,
    flattenDateEvidence,
    modelDateEvidence,
    modelDocumentDates,
    modelDocumentDatesValidator,
    unambiguousDocumentTime,
} from "@convex/domain/documentDates";
import {
    CONVEX_MAX_ARRAY_VALUES,
    CONVEX_MAX_DOCUMENT_BYTES,
} from "@convex/resourcePolicy";
import type { GenericDatabaseReader } from "convex/server";
import { getDocumentSize, type Infer, v } from "convex/values";
/** Persisted embedding format identity; changing it requires rebuilding derived indexes. */
export const SOURCE_EMBEDDING_PROFILE_VERSION = "evidence-embedding-v1";
export const SOURCE_RETRIEVAL_VERSION = "structured-v1";
export const SOURCE_RETRIEVAL_RANKING_POLICY = "stable-passages-v1";
export const sourceCaptureScopeKey = (runId: Id<"researchRuns">) =>
    `${runId}:document:${SOURCE_RETRIEVAL_VERSION}`;

const sourceDocumentFields = {
    title: v.string(),
    publishedAt: v.union(v.number(), v.null()),
    date: v.union(v.string(), v.null()),
    dateKind: v.union(v.literal("filing"), v.literal("publication"), v.null()),
    form: v.union(v.string(), v.null()),
};

export const storedCaptureDocumentValidator = v.object({
    title: sourceDocumentFields.title,
    form: sourceDocumentFields.form,
});

export const documentMetadataValidator = v.object({
    dates: documentDatesValidator,
    ...sourceDocumentFields,
});

export const modelSourceDocumentMetadataValidator = v.object({
    dates: v.optional(modelDocumentDatesValidator),
    ...sourceDocumentFields,
});

/** Projects computed metadata to the shape retained by documentary operations. */
export function modelSourceDocumentMetadata({
    dates,
    ...document
}: Infer<typeof documentMetadataValidator>) {
    return { ...document, dates: modelDocumentDates(dates) };
}

/** Check capture metadata before serialization and again before persistence. */
export function captureDateEvidenceFits(
    dateEvidence: DateEvidence[],
    displayedDateEvidence: DateEvidence[] = [],
) {
    return (
        dateEvidence.length <= CONVEX_MAX_ARRAY_VALUES &&
        displayedDateEvidence.length <= CONVEX_MAX_ARRAY_VALUES &&
        getDocumentSize({ dateEvidence, displayedDateEvidence }) <=
            CONVEX_MAX_DOCUMENT_BYTES
    );
}

function documentDateTime(dates: DocumentDates) {
    const kind: "publication" | "filing" =
        dates.filing.status === "unknown" ? "publication" : "filing";
    return { kind, timestamp: unambiguousDocumentTime(dates[kind]) };
}

function documentDateAliases(dates: DocumentDates) {
    const { kind, timestamp } = documentDateTime(dates);
    return {
        publishedAt: timestamp ?? null,
        date:
            timestamp === undefined ? null : new Date(timestamp).toISOString(),
        dateKind: timestamp === undefined ? null : kind,
    } as const;
}

/** All readers share the source row's dates. A capture can identify its title and form. */
export function documentMetadata(
    source: Pick<Doc<"sources">, "title" | "secForm" | "dateEvidence">,
    capture?: Pick<Doc<"sourceCaptures">, "document">,
): Infer<typeof documentMetadataValidator> {
    const dates = documentDates(source.dateEvidence);
    return {
        title: capture?.document?.title ?? source.title,
        form: capture?.document
            ? capture.document.form
            : (source.secForm ?? null),
        dates,
        ...documentDateAliases(dates),
    };
}

export function sourcePublishedAt(
    source: Pick<Doc<"sources">, "dateEvidence">,
) {
    return documentDateTime(documentDates(source.dateEvidence)).timestamp;
}

/** A settled result is a projection of the evidence it displayed at the time. */
export function shownDatesValid(
    shown: Infer<typeof modelSourceDocumentMetadataValidator>,
    recorded: readonly DateEvidence[],
): boolean {
    const shownEvidence = flattenDateEvidence(shown.dates);
    const recordedKeys = new Set(
        recorded.map((item) => dateEvidenceKey(modelDateEvidence(item))),
    );
    if (shownEvidence.some((item) => !recordedKeys.has(dateEvidenceKey(item))))
        return false;

    const dates = documentDates(shownEvidence);
    const aliases = documentDateAliases(dates);
    if (
        shown.publishedAt !== aliases.publishedAt ||
        shown.date !== aliases.date ||
        shown.dateKind !== aliases.dateKind
    )
        return false;

    return (["publication", "filing", "event"] as const).every((kind) => {
        const displayed = shown.dates?.[kind];
        const projected = dates[kind];
        const projectedKeys = new Set(projected.evidence.map(dateEvidenceKey));
        return (
            (displayed?.status ?? "unknown") === projected.status &&
            (displayed?.evidence ?? []).every((item) =>
                projectedKeys.has(dateEvidenceKey(item)),
            )
        );
    });
}

export type SourcePassageRankIdentity = {
    canonicalUrl: string;
    contentHash: string;
    order: number;
    startOffset: number;
    endOffset: number;
};

/** Database identities never decide between distinct captured passages. */
export function compareSourcePassageRanks(
    a: SourcePassageRankIdentity,
    b: SourcePassageRankIdentity,
): number {
    return (
        a.canonicalUrl.localeCompare(b.canonicalUrl) ||
        a.contentHash.localeCompare(b.contentHash) ||
        a.order - b.order ||
        a.startOffset - b.startOffset ||
        a.endOffset - b.endOffset
    );
}
/** Native vector filters cannot combine scope and capture with AND; one key owns both constraints. */
export function sourceEmbeddingScopeKey(
    scope: string,
    profile: string,
    captureId: string,
): string {
    return `${scope}:${profile}:${captureId}`;
}
export const retrievalModeValidator = v.union(
    v.literal("lexical"),
    v.literal("hybrid"),
);
export const retrievalMetadataValidator = v.object({
    version: v.literal(SOURCE_RETRIEVAL_VERSION),
    rankingPolicy: v.optional(v.literal(SOURCE_RETRIEVAL_RANKING_POLICY)),
    requestedMode: retrievalModeValidator,
    effectiveMode: retrievalModeValidator,
    degradationReason: v.optional(v.string()),
    selectedPassageKeys: v.array(v.string()),
    omittedCandidateCount: v.number(),
});
const STOP_WORDS = new Set(
    "the and for from with this that was were are is its not into about after also because their through within millionth".split(
        " ",
    ),
);
/** Native full-text queries have a 16-term bound. Reported values are not matching criteria; years remain periods. */
export function shortRetrievalQuery(text: string): string {
    const tokens = [
        ...new Set(
            (
                text
                    .toLowerCase()
                    .match(/[a-z][a-z0-9]{2,}|\b(?:19|20)\d{2}\b/g) ?? []
            ).filter((word) => !STOP_WORDS.has(word)),
        ),
    ];
    const metrics = new Set(
        "revenue arr retention margin income eps earnings debt cash profitability".split(
            " ",
        ),
    );
    const first = tokens.find((word) => metrics.has(word));
    if (first) {
        const qualifiers = new Set(
            "subscription recurring annual annualized total net gross operating million billion thousand usd dollars fiscal quarter quarters year months arr".split(
                " ",
            ),
        );
        const focused = tokens.filter(
            (word) =>
                word === first ||
                qualifiers.has(word) ||
                /^(?:19|20)\d{2}$/.test(word),
        );
        // Scope supplies company identity. Metric, period and basis take precedence over narrative vocabulary.
        return focused.slice(0, 16).join(" ");
    }
    return tokens.slice(0, 16).join(" ");
}
/** Shared comparison query input; retrieval applies the same bounded normalization in every caller. */
export function sourceComparisonQuery(
    finding: {
        passages: readonly { quotation: string }[];
        period: string;
        summary?: string;
        relevance?: string;
        scope?: string;
    },
    reportingPeriodEnd: string | null,
): string {
    const assertion =
        finding.relevance && finding.summary
            ? `${finding.summary} ${finding.scope ?? ""}`
            : finding.passages.map((p) => p.quotation).join(" ");
    return `${assertion} ${finding.period} ${reportingPeriodEnd ?? ""}`;
}
/** Equal-weight RRF avoids comparing incompatible lexical and cosine score scales. */
export function fuseRetrievalRanks(
    rankings: ReadonlyArray<readonly string[]>,
    identities?: ReadonlyMap<string, SourcePassageRankIdentity>,
): string[] {
    const scores = new Map<string, number>();
    for (const ranking of rankings)
        [...new Set(ranking)].forEach((id, index) => {
            scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + index + 1));
        });
    return [...scores]
        .sort((a, b) => {
            if (b[1] !== a[1]) return b[1] - a[1];
            if (!identities) return a[0].localeCompare(b[0]);
            const left = identities.get(a[0]),
                right = identities.get(b[0]);
            if (!left || !right)
                throw new Error("Retrieved passage rank identity is missing");
            return compareSourcePassageRanks(left, right);
        })
        .map(([id]) => id);
}

/** Resolves a published index for a retained capture in its authorized corpus. */
export function captureIndexAtScope(
    db: GenericDatabaseReader<DataModel>,
    scopeKey: string,
    captureId: Id<"sourceCaptures">,
) {
    return db
        .query("sourceSearchCaptures")
        .withIndex("by_scope_and_capture", (q) =>
            q.eq("scopeKey", scopeKey).eq("captureId", captureId),
        )
        .unique();
}

export async function findCaptureIndex(
    db: GenericDatabaseReader<DataModel>,
    revision: {
        runId: Id<"researchRuns">;
        corpusRevisionId: Id<"corpusRevisions">;
    },
    captureId: Id<"sourceCaptures">,
    observe?: (
        read: () => Promise<Doc<"sourceSearchCaptures"> | null>,
    ) => Promise<Doc<"sourceSearchCaptures"> | null>,
) {
    const atScope = async (scopeKey: string) => {
        const read = () => captureIndexAtScope(db, scopeKey, captureId);
        const state = await (observe ? observe(read) : read());
        return state?.building ? null : state;
    };
    return (
        (await atScope(sourceCaptureScopeKey(revision.runId))) ??
        atScope(
            `${revision.runId}:${revision.corpusRevisionId}:${SOURCE_RETRIEVAL_VERSION}`,
        )
    );
}

/** Reads completion and validates vector scope without loading document bodies. */
export async function readCaptureIndexState(
    db: GenericDatabaseReader<DataModel>,
    revision: {
        runId: Id<"researchRuns">;
        corpusRevisionId: Id<"corpusRevisions">;
    },
    captureId: Id<"sourceCaptures">,
) {
    const state = await findCaptureIndex(db, revision, captureId);
    if (state?.embeddingProfile && state.candidateCount > 0) {
        // finishIndex publishes completion only after every batch has been linked.
        const first = await db
            .query("sourceSearchPassages")
            .withIndex("by_scope_capture_order", (q) =>
                q.eq("scopeKey", state.scopeKey).eq("captureId", captureId),
            )
            .first();
        if (
            first?.embeddingScopeKey !==
            sourceEmbeddingScopeKey(
                state.scopeKey,
                state.embeddingProfile,
                captureId,
            )
        ) {
            return {
                ...state,
                embeddingProfile: undefined,
                embeddingDegradationReason: "embedding_scope_outdated",
            };
        }
    }
    return state;
}

/** Stable source identity and the immutable representation selected by the server. */
export const sourceMaterialReferenceValidator = v.object({
    sourceId: v.id("sources"),
    captureId: v.id("sourceCaptures"),
    contentHash: v.string(),
});
