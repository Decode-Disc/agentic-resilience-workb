import type { Doc, Id } from "@convex/_generated/dataModel";
import { type QueryCtx, query } from "@convex/_generated/server";
import { mergeRunCompanyMetadata } from "@convex/domain/companyMetadata";
import { statedGap } from "@convex/domain/documentaryGap";
import {
    hasPersonalByline,
    publishingSiteName,
} from "@convex/domain/publishingSite";
import {
    formatResearchSummary,
    readResearchState,
    sourcesStopReason,
    sourcesStopReasonText,
} from "@convex/domain/researchState";
import { researchStateValidator } from "@convex/domain/researchStateContracts";
import {
    captureAvailability,
    sourceCaptureAvailabilityValidator as readingValidator,
    sourceCaptureState,
} from "@convex/domain/sourceCaptureState";
import { hasSourcesLibrary } from "@convex/domain/sourcePreparationAuthority";
import {
    isPdfDocument,
    projectSourceProducer,
    sourceProducerValidator,
} from "@convex/domain/sourceProducer";
import {
    findCaptureIndex,
    sourceCaptureScopeKey,
} from "@convex/domain/sourceRetrievalPolicy";
import { SourceReviewReads } from "@convex/domain/sourceReviewReads";
import {
    checkReasonFields,
    checkReasonsValidator,
    earlierDecisionValidator,
    resolveSourceRevisionHistory,
    revisionHistoryStatusValidator,
} from "@convex/domain/sourceRevisionHistory";
import {
    secFilingKind,
    secFilingKindValidator,
} from "@convex/domain/sourceSelectionPolicy";
import {
    contributionsForNeed,
    controlledSourcesContributions,
    latestSourceQualifications,
    projectDossierSource,
    projectSourceDocumentState,
    readSourcesCoverage,
    readSourcesMission,
    sourcesPreparationPhase,
    sourcesSettlementCause,
    sourcesSettlementReason,
    tallyDocumentaryContributions,
    unreadSearchResultRows,
    withoutDocumentCopies,
} from "@convex/domain/sources";
import {
    documentaryContributionTallyValidator as contributionTallyValidator,
    type DocumentaryContributionTally,
    documentaryContributionValidator,
    documentaryExaminationValidator,
    documentaryFindingValidator,
    documentaryRestrictionPreviewValidator,
    earlierStatedGapValidator,
    sourceDocumentStateValidator,
    sourcesCoverage,
    statedGapValidator,
} from "@convex/domain/sourcesContracts";
import {
    projectUnopenedSuppliedDocuments,
    unopenedSuppliedDocumentValidator,
} from "@convex/domain/suppliedLinks";
import { isResumableResearchPause } from "@convex/domain/transitions";
import { executionError } from "@convex/execution/errors";
import { missionStatusValidator } from "@convex/execution/executionProtocol";
import { sourceDossierCandidateLimit } from "@convex/resourceLimits";
import {
    SOURCES_HANDOFF_READ_CAPACITY,
    SOURCES_READER_CONTEXT_PASSAGES,
    SOURCES_READER_OPENING_PASSAGES,
} from "@convex/resourcePolicy";
import {
    requireBrowserFixtureContext,
    requireBrowserTestOwner,
    requireWorkspaceRun,
} from "@convex/runWorkspace";
import schema from "@convex/schema";
import { type Infer, v } from "convex/values";

const preparationStatus =
    schema.tables.sourceSelectionProposalRebuilds.validator.fields.status;
const contributionKind = documentaryContributionValidator.fields.kind;
const conclusion = documentaryFindingValidator.fields.conclusion;
const permittedUse = documentaryFindingValidator.fields.permittedUse;
const documentDateFields = {
    publishedAt: v.optional(v.number()),
    dateKind: v.optional(
        v.union(v.literal("filing"), v.literal("publication")),
    ),
};

/** Where documentary work on one need stands; never a verdict on the questions it serves. */
export const needOutcomeValidator = v.union(
    v.literal("in_progress"),
    v.literal("on_hold"),
    v.literal("prepared"),
    v.literal("gap"),
    v.literal("unperformed"),
);
const overviewValidator = v.object({
    research: researchStateValidator,
    researchSummary: v.string(),
    /** Short analyst wording for the Source preparation stop, in order. */
    stopReasons: v.array(v.string()),
    /** System settlement notes already stated in `stopReasons`, never repeated under a need. */
    settlementNotes: v.array(v.string()),
    preparationId: v.id("sourceSelectionProposalRebuilds"),
    preparationStatus,
    missionStatus: v.optional(missionStatusValidator),
    coverage: v.optional(sourcesCoverage),
    materialOutcome: v.union(
        v.literal("complete"),
        v.literal("partial"),
        v.literal("blocked"),
        v.null(),
    ),
    questions: v.array(
        v.object({
            id: v.string(),
            text: v.string(),
            shortLabel: v.string(),
        }),
    ),
    needs: v.array(
        v.object({
            id: v.string(),
            information: v.string(),
            questionIds: v.array(v.string()),
            outcome: needOutcomeValidator,
            gap: v.optional(
                v.union(
                    statedGapValidator.pick("points"),
                    earlierStatedGapValidator.pick("statement"),
                ),
            ),
            unperformed: v.array(v.string()),
            /** Documents and contributions usable for this need, counted the same way before and after the handoff. */
            documents: v.number(),
            sourceIds: v.array(v.id("sources")),
            contributions: v.number(),
            conflicts: v.number(),
        }),
    ),
    collect: v.object({
        searchResults: v.number(),
        searches: v.number(),
        acquisitions: v.number(),
    }),
    reading: v.object({
        captured: v.number(),
        full: v.number(),
        partial: v.number(),
        unknown: v.number(),
        unavailable: v.number(),
        capturing: v.number(),
        /** Search results that were never captured: open search results, not judged irrelevant. */
        notCaptured: v.number(),
    }),
    /** Documents found by discovery and left unread by the handoff, in dossier order. */
    unreadSearchResults: v.array(
        v.object({
            sourceId: v.id("sources"),
            title: v.string(),
            url: v.string(),
            ...documentDateFields,
        }),
    ),
    /** Documents the analyst supplied that the handoff left unopened or could not read. */
    unopenedSuppliedDocuments: v.array(
        v.object({
            ...unopenedSuppliedDocumentValidator.fields,
            title: v.string(),
            url: v.string(),
        }),
    ),
    /** Every control performed, including documents later not retained. */
    contributions: contributionTallyValidator,
    /** Controls on the documents retained in the handed-off material. */
    retainedContributions: contributionTallyValidator,
    organize: v.object({
        retained: v.number(),
        contextOnly: v.number(),
        notRetained: v.number(),
        /** No committed capture is currently available, including failed or ongoing acquisition. */
        notRetainedWithoutAvailableCapture: v.number(),
        excluded: v.number(),
        restricted: v.number(),
    }),
});

const sourceRowValidator = v.object({
    sourceId: v.id("sources"),
    title: v.string(),
    url: v.string(),
    host: v.string(),
    /** The name the publishing site gives itself; it never establishes who produced the document. */
    siteName: v.optional(v.string()),
    origin: v.union(
        v.literal("sec"),
        v.literal("exa"),
        v.literal("analyst_url"),
    ),
    analystSupplied: v.boolean(),
    ...documentDateFields,
    secForm: v.optional(v.string()),
    /** What an SEC filing's form says it is. */
    filingKind: v.optional(secFilingKindValidator),
    producer: sourceProducerValidator,
    reading: readingValidator,
    ...sourceDocumentStateValidator.fields,
    /** One contribution of the row's recorded qualification: a conflict first, then documentary use. */
    leadStatement: v.optional(v.string()),
});

export const readerValidator = v.object({
    source: sourceRowValidator,
    /** The document's own words naming a stated producer. */
    producerPassage: v.optional(v.string()),
    capture: v.union(
        v.null(),
        v.object({
            captureId: v.id("sourceCaptures"),
            mediaType: v.optional(v.string()),
            retrievedAt: v.optional(v.number()),
            omittedPassageCount: v.optional(v.number()),
        }),
    ),
    excerpts: v.union(
        v.literal("cited"),
        v.literal("opening"),
        v.literal("none"),
    ),
    sections: v.array(
        v.object({
            id: v.string(),
            heading: v.optional(v.string()),
            passages: v.array(
                v.object({ order: v.number(), quotation: v.string() }),
            ),
        }),
    ),
    contributions: v.array(
        v.object({
            id: v.string(),
            version: v.number(),
            kind: contributionKind,
            statement: v.string(),
            period: v.string(),
            attribution: v.string(),
            needIds: v.array(v.string()),
            passageOrders: v.array(v.number()),
            /** Effective use after controls, exclusions and restrictions. */
            permittedUse,
            needs: v.record(v.string(), permittedUse),
            restrictions: v.array(documentaryRestrictionPreviewValidator),
            /** What the control reported; it never widens the effective use. */
            reportedUse: v.optional(permittedUse),
            conclusion: v.optional(conclusion),
            diagnostic: v.optional(v.union(v.string(), v.null())),
            restricted: v.boolean(),
            /** Each applicable check retains its own scope and explanation. */
            checkReasons: v.optional(checkReasonsValidator),
            /** Identity of the decision that produced this contribution; resets the disclosure. */
            currentDecisionId: v.optional(v.string()),
            /** The last materially different decision for this contribution, kept one disclosure away. */
            earlierDecision: v.optional(earlierDecisionValidator),
        }),
    ),
    /** Optional history degrades to unavailable; the current reader never depends on it. */
    historyStatus: revisionHistoryStatusValidator,
    historicalExamination: v.optional(
        documentaryExaminationValidator.members[1],
    ),
    observedLinks: v.array(
        v.object({
            index: v.number(),
            url: v.string(),
            label: v.optional(v.string()),
            captured: v.boolean(),
        }),
    ),
});

/** Authorizes the owner and loads the mission preparation; legacy dossiers return null. */
async function missionContext(ctx: QueryCtx, runId: Id<"researchRuns">) {
    const { run } = await requireWorkspaceRun(ctx, runId);
    return buildMissionContext(ctx, run);
}

async function buildMissionContext(
    ctx: QueryCtx,
    run: Doc<"researchRuns">,
    capacity?: { bytes: number; ranges: number },
) {
    const preparation = run.sourcePreparationId
        ? await ctx.db.get(run.sourcePreparationId)
        : null;
    if (!hasSourcesLibrary(run, preparation)) return null;
    const reads = new SourceReviewReads(
        ctx.db,
        run._id,
        capacity ?? SOURCES_HANDOFF_READ_CAPACITY,
    );
    const controlled = await controlledSourcesContributions(
        ctx,
        preparation,
        reads,
    );
    return {
        run,
        preparation,
        data: preparation.sourcesMission,
        reads,
        controlled,
    };
}

function addTally(
    into: DocumentaryContributionTally,
    from: DocumentaryContributionTally | null,
) {
    if (!from) return into;
    into.total += from.total;
    for (const kind of Object.keys(
        into.kinds,
    ) as (keyof DocumentaryContributionTally["kinds"])[])
        into.kinds[kind] += from.kinds[kind];
    into.supported += from.supported;
    into.conflict += from.conflict;
    into.notEstablished += from.notEstablished;
    into.unchecked += from.unchecked;
    into.restricted += from.restricted;
    into.inspectionOnly += from.inspectionOnly;
    for (const use of Object.keys(
        into.effectiveUses,
    ) as (keyof DocumentaryContributionTally["effectiveUses"])[])
        into.effectiveUses[use] += from.effectiveUses[use];
    return into;
}

function hostOf(url: string) {
    try {
        return new URL(url).hostname.replace(/^www\./, "");
    } catch {
        return url;
    }
}

async function statedProducer(
    reads: SourceReviewReads,
    taskId: Id<"aiTaskResults">,
) {
    const output = (await reads.task(taskId))?.output;
    return output?.kind === "documentary_qualification"
        ? output.producer
        : undefined;
}

function leadStatement(
    controlled: Parameters<typeof latestSourceQualifications>[0],
    recorded: Infer<typeof sourceDocumentStateValidator>["qualification"],
) {
    if (recorded.status !== "recorded") return {};
    const contributions =
        controlled.find(
            (qualification) =>
                qualification.taskId === recorded.taskId &&
                qualification.version === recorded.version,
        )?.contributions ?? [];
    const lead =
        contributions.find(
            (item) => item.finding?.conclusion === "documentary_conflict",
        ) ??
        contributions.find((item) => item.permittedUse === "documentary") ??
        contributions[0];
    return lead ? { leadStatement: lead.statement } : {};
}

async function sourceRows(
    ctx: QueryCtx,
    context: NonNullable<Awaited<ReturnType<typeof missionContext>>>,
) {
    const { run, preparation, reads, controlled } = context;
    const limit = sourceDossierCandidateLimit(run.sourcePreparationId);
    const records = await ctx.db
        .query("sources")
        .withIndex("by_run_and_url", (q) => q.eq("runId", run._id))
        .take(limit + 1);
    if (records.length > limit)
        throw new Error("Source projection exceeds dossier capacity");
    const company = mergeRunCompanyMetadata(
        run.companySnapshot,
        run.companyId ? await ctx.db.get(run.companyId) : null,
    );
    const qualifications = latestSourceQualifications(controlled);
    // At most one outcome per qualification of the dossier.
    const outcomes = new Map(
        (
            await ctx.db
                .query("producerConfirmations")
                .withIndex("by_run", (q) => q.eq("runId", run._id))
                .collect()
        ).map((row) => [row.qualificationTaskId, row.outcome]),
    );
    return Promise.all(
        records.map(async (source) => {
            const taskId = qualifications.get(source._id)?.taskId;
            const projected = await projectDossierSource(
                reads,
                preparation,
                source,
                controlled,
                qualifications,
            );
            const { committed } = await reads.captureState(source._id);
            const site = committed
                ? {
                      resolvedUrl: committed.resolvedUrl,
                      declarations: committed.pageDeclarations?.items ?? [],
                  }
                : undefined;
            const siteName = publishingSiteName({
                url: source.canonicalUrl,
                title: source.title,
                ...(site ? { capture: site } : {}),
            });
            const isFiling =
                source.secForm !== undefined || source.origin === "sec";
            const pdf = isPdfDocument(
                [
                    source.canonicalUrl,
                    ...(committed?.resolvedUrl ? [committed.resolvedUrl] : []),
                ],
                committed?.documentFormat,
            );
            // The site signs only a personal byline on an article it did not merely host.
            const signedSiteName =
                !isFiling &&
                !pdf &&
                hasPersonalByline({
                    url: source.canonicalUrl,
                    siteName,
                    ...(site ? { capture: site } : {}),
                })
                    ? siteName
                    : undefined;
            return {
                ...projected,
                ...leadStatement(controlled, projected.qualification),
                host: hostOf(source.canonicalUrl),
                ...(siteName ? { siteName } : {}),
                origin: source.origin,
                ...(source.secForm
                    ? {
                          secForm: source.secForm,
                          filingKind: secFilingKind(source.secForm),
                      }
                    : {}),
                producer: projectSourceProducer({
                    documentUrl: source.canonicalUrl,
                    company,
                    qualification: taskId
                        ? {
                              producer: await statedProducer(reads, taskId),
                              outcome: outcomes.get(taskId),
                          }
                        : undefined,
                    ...(signedSiteName ? { siteName: signedSiteName } : {}),
                }),
            };
        }),
    );
}

/** Needs, questions and preparation figures for the Source preparation overview; null for dossiers without the Source preparation protocol. */
export const overview = query({
    args: { runId: v.id("researchRuns") },
    returns: v.union(v.null(), overviewValidator),
    handler: async (ctx, args) => {
        const context = await missionContext(ctx, args.runId);
        if (!context) return null;
        const { run, preparation, data, reads, controlled } = context;
        const mission = await readSourcesMission(ctx, run);
        const research = await readResearchState(ctx, run, {
            preparation,
            mission,
            reads,
            controlled,
        });
        const phase = sourcesPreparationPhase(run, preparation, mission);
        // Needs without a handed-off result are on hold only while research can still resume.
        const unsettledOutcome =
            phase === "collecting"
                ? ("in_progress" as const)
                : isResumableResearchPause(run)
                  ? ("on_hold" as const)
                  : ("unperformed" as const);
        const framingId =
            run.fixedFramingRevisionId ?? run.currentFramingRevisionId;
        const framing = framingId ? await ctx.db.get(framingId) : null;
        const rows = withoutDocumentCopies(await sourceRows(ctx, context));
        const contributions = controlled.flatMap(
            (qualification) => qualification.contributions,
        );
        const result = data.result;
        const stop = sourcesStopReason(research);
        // The stored result keeps the note text, so the cause is recovered only by exact match on a system settlement.
        const settlementNotes =
            result?.documentaryAssessment?.author.type === "system"
                ? [
                      ...new Set(
                          result.needs
                              .flatMap((need) => need.unperformed)
                              .filter((note) => Boolean(note.trim())),
                      ),
                  ]
                : [];
        const stopReasons = [
            ...new Set([
                ...(stop
                    ? [
                          sourcesStopReasonText(
                              stop,
                              research.sources?.executionStop?.resumesAt,
                          ),
                      ]
                    : []),
                ...settlementNotes.map((note) => {
                    const cause = sourcesSettlementCause(note);
                    return cause ? sourcesSettlementReason(cause) : note;
                }),
            ]),
        ];
        const coverage = await readSourcesCoverage(ctx, preparation, reads);
        const retainedStates = (result?.documents ?? [])
            .map((document) => {
                const qualification = controlled.find(
                    (item) =>
                        item.taskId === document.qualificationTaskId &&
                        item.version === document.qualificationVersion &&
                        item.sourceId === document.sourceId &&
                        item.captureId === document.captureId &&
                        item.contentHash === document.contentHash,
                );
                if (!qualification)
                    throw executionError("qualification_invalid");
                return projectSourceDocumentState({
                    preparationId: preparation._id,
                    sourceId: document.sourceId,
                    capture: {
                        captureId: document.captureId,
                        contentHash: document.contentHash,
                    },
                    result,
                    decision: qualification.sourceDecision,
                    qualifications: [qualification],
                });
            })
            .filter((state) => state.membership === "retained");
        const needs = data.needs.map((need) => {
            const served = contributionsForNeed(controlled, need.id, result);
            const usable = served.filter(
                ({ useForThisNeed }) => useForThisNeed !== "blocked",
            );
            const sourceIds = [
                ...new Set(usable.map(({ sourceId }) => sourceId)),
            ];
            const outcome = result?.needs.find(
                (entry) => entry.needId === need.id,
            );
            const gap = statedGap(outcome?.gap);
            return {
                id: need.id,
                information: need.information,
                questionIds: need.commonContext ? [] : need.questionIds,
                outcome: !outcome
                    ? unsettledOutcome
                    : outcome.contributions.length
                      ? ("prepared" as const)
                      : outcome.unperformed.length
                        ? ("unperformed" as const)
                        : ("gap" as const),
                ...(gap ? { gap } : {}),
                unperformed: outcome?.unperformed ?? [],
                documents: sourceIds.length,
                sourceIds,
                contributions: usable.length,
                conflicts: served.filter(
                    ({ contribution }) =>
                        contribution.finding?.conclusion ===
                        "documentary_conflict",
                ).length,
            };
        });
        const unopenedSuppliedDocuments =
            await projectUnopenedSuppliedDocuments(reads, preparation);
        const count = (predicate: (row: (typeof rows)[number]) => boolean) =>
            rows.filter(predicate).length;
        return {
            research,
            researchSummary: formatResearchSummary(research),
            stopReasons,
            settlementNotes,
            preparationId: preparation._id,
            preparationStatus: preparation.status,
            ...(mission ? { missionStatus: mission.status } : {}),
            materialOutcome: result?.outcome ?? null,
            ...(coverage ? { coverage } : {}),
            questions: (framing?.content.questions ?? []).map(
                ({ id, text, shortLabel }) => ({
                    id,
                    text,
                    shortLabel,
                }),
            ),
            needs,
            collect: {
                searchResults: rows.length,
                searches: data.searches,
                acquisitions: data.acquisitions,
            },
            reading: {
                captured: count((row) => row.capture !== null),
                full: count((row) => row.reading === "full"),
                partial: count((row) => row.reading === "partial"),
                unknown: count((row) => row.reading === "unknown"),
                unavailable: count((row) => row.reading === "unavailable"),
                capturing: count((row) => row.reading === "capturing"),
                notCaptured: count((row) => row.reading === "not_captured"),
            },
            unopenedSuppliedDocuments,
            unreadSearchResults: unreadSearchResultRows(
                rows,
                new Set(
                    unopenedSuppliedDocuments.map(({ sourceId }) => sourceId),
                ),
            ).map((row) => ({
                sourceId: row.sourceId,
                title: row.title,
                url: row.url,
                ...(row.publishedAt !== undefined && row.dateKind !== undefined
                    ? { publishedAt: row.publishedAt, dateKind: row.dateKind }
                    : {}),
            })),
            contributions: tallyDocumentaryContributions(contributions),
            retainedContributions: retainedStates.reduce(
                (into, state) => addTally(into, state.contributions),
                tallyDocumentaryContributions([]),
            ),
            organize: {
                retained: count((row) => row.membership === "retained"),
                contextOnly: retainedStates.filter((state) => state.contextOnly)
                    .length,
                notRetained: count((row) => row.membership === "not_retained"),
                notRetainedWithoutAvailableCapture: count(
                    (row) =>
                        row.membership === "not_retained" &&
                        row.capture === null,
                ),
                excluded: count((row) => row.membership === "excluded"),
                restricted: data.restrictedContributions.length,
            },
        };
    },
});

/** Every source of a Sources-protocol dossier with reading, contribution and membership kept as separate facts. */
export const listSources = query({
    args: { runId: v.id("researchRuns") },
    returns: v.union(v.null(), v.array(sourceRowValidator)),
    handler: async (ctx, args) => {
        const context = await missionContext(ctx, args.runId);
        return context
            ? withoutDocumentCopies(await sourceRows(ctx, context))
            : null;
    },
});

/** One source for the reader: cited excerpts with their neighbours, contributions and observed links. */
export const getSource = query({
    args: { runId: v.id("researchRuns"), sourceId: v.id("sources") },
    returns: v.union(v.null(), readerValidator),
    handler: async (ctx, args) => {
        const context = await missionContext(ctx, args.runId);
        return context ? sourceReader(ctx, args, context) : null;
    },
});

/** Shared reader projection; E2E inspection calls it only after slot-derived ownership is proven. */
async function sourceReader(
    ctx: QueryCtx,
    args: { runId: Id<"researchRuns">; sourceId: Id<"sources"> },
    context: NonNullable<Awaited<ReturnType<typeof buildMissionContext>>>,
) {
    const row = (await sourceRows(ctx, context)).find(
        (entry) => entry.sourceId === args.sourceId,
    );
    if (!row) return null;
    const { run, preparation, controlled } = context;
    const qualification = latestSourceQualifications(controlled).get(
        args.sourceId,
    );
    const producer =
        qualification && row.producer.state === "stated"
            ? await statedProducer(context.reads, qualification.taskId)
            : undefined;
    const state = await sourceCaptureState(ctx, args.sourceId);
    const capture =
        (qualification
            ? await ctx.db.get(qualification.captureId)
            : state.committed) ?? null;
    const index = capture
        ? await findCaptureIndex(ctx.db, preparation, capture._id)
        : null;
    if (index && index.contentHash !== capture?.contentHash)
        throw executionError("capture_identity_conflict");
    const scopeKey = index?.scopeKey ?? sourceCaptureScopeKey(run._id);
    const cited = new Set(
        qualification?.contributions.flatMap((contribution) =>
            contribution.evidence.map((evidence) => evidence.passageOrder),
        ) ?? [],
    );
    let passages: Doc<"sourceSearchPassages">[] = [];
    if (capture && cited.size) {
        const orders = new Set<number>();
        for (const order of cited)
            for (
                let offset = -SOURCES_READER_CONTEXT_PASSAGES;
                offset <= SOURCES_READER_CONTEXT_PASSAGES;
                offset++
            )
                if (order + offset >= 0) orders.add(order + offset);
        const sorted = [...orders].sort((a, b) => a - b);
        const runs: [number, number][] = [];
        for (const order of sorted) {
            const last = runs.at(-1);
            if (last && last[1] + 1 === order) last[1] = order;
            else runs.push([order, order]);
        }
        for (const [first, last] of runs)
            passages.push(
                ...(await ctx.db
                    .query("sourceSearchPassages")
                    .withIndex("by_scope_capture_order", (q) =>
                        q
                            .eq("scopeKey", scopeKey)
                            .eq("captureId", capture._id)
                            .gte("order", first)
                            .lte("order", last),
                    )
                    .take(last - first + 1)),
            );
    } else if (capture)
        passages = await ctx.db
            .query("sourceSearchPassages")
            .withIndex("by_scope_capture_order", (q) =>
                q.eq("scopeKey", scopeKey).eq("captureId", capture._id),
            )
            .take(SOURCES_READER_OPENING_PASSAGES);
    // Contiguous passages form one excerpt; a gap in order starts the next.
    const sections: {
        id: string;
        heading?: string;
        passages: { order: number; quotation: string }[];
    }[] = [];
    let previous: number | undefined;
    for (const passage of passages) {
        const heading = passage.headingPath.at(-1);
        const current = sections.at(-1);
        if (
            !current ||
            previous === undefined ||
            passage.order !== previous + 1
        )
            sections.push({
                id: `excerpt-${passage.order}`,
                ...(heading ? { heading } : {}),
                passages: [],
            });
        sections.at(-1)?.passages.push({
            order: passage.order,
            quotation: passage.quotation,
        });
        previous = passage.order;
    }
    const observedLinks = await Promise.all(
        (capture?.observedDestinations ?? []).map(async (link, index) => {
            const destination = await ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) =>
                    q.eq("runId", run._id).eq("canonicalUrl", link.url),
                )
                .first();
            const captured = destination
                ? !!(await sourceCaptureState(ctx, destination._id)).committed
                : false;
            return {
                index,
                url: link.url,
                ...(link.label ? { label: link.label } : {}),
                captured,
            };
        }),
    );
    const contributions =
        qualification?.contributions.map((contribution) => ({
            id: contribution.id,
            version: contribution.version,
            kind: contribution.kind,
            statement: contribution.statement,
            period: contribution.period,
            attribution: contribution.attribution,
            needIds: contribution.needIds,
            passageOrders: contribution.evidence.map(
                (evidence) => evidence.passageOrder,
            ),
            permittedUse: contribution.permittedUse,
            needs: contribution.needs,
            restrictions: contribution.restrictions,
            ...(contribution.finding
                ? {
                      conclusion: contribution.finding.conclusion,
                      diagnostic: contribution.finding.diagnostic,
                      reportedUse: contribution.finding.reportedUse,
                  }
                : {}),
            restricted: contribution.checkRestrictions.some(
                (restriction) => restriction.version === contribution.version,
            ),
        })) ?? [];
    const history = await resolveSourceRevisionHistory(ctx, {
        run,
        preparation,
        current: qualification
            ? {
                  taskId: qualification.taskId,
                  sourceId: args.sourceId,
                  captureId: qualification.captureId,
                  contentHash: qualification.contentHash,
                  contributions: qualification.contributions,
              }
            : null,
        reads: context.reads,
    });
    const displayed = projectSourceDocumentState({
        preparationId: preparation._id,
        sourceId: args.sourceId,
        capture: capture
            ? {
                  captureId: capture._id,
                  contentHash: capture.contentHash ?? null,
              }
            : null,
        result: preparation.sourcesMission?.result,
        decision:
            qualification?.sourceDecision ??
            (await context.reads.decision(
                preparation.corpusRevisionId,
                args.sourceId,
            )),
        qualifications: controlled,
    });
    const { leadStatement: _listed, ...listed } = row;
    return {
        ...(producer?.state === "stated"
            ? { producerPassage: producer.evidence.quotation }
            : {}),
        source: {
            ...listed,
            reading: captureAvailability(
                capture
                    ? {
                          committed: capture,
                          capturing: false,
                          unavailable: false,
                      }
                    : state,
            ),
            ...displayed,
            ...leadStatement(controlled, displayed.qualification),
        },
        capture: capture
            ? {
                  captureId: capture._id,
                  ...(capture.mediaType
                      ? { mediaType: capture.mediaType }
                      : {}),
                  ...(capture.retrievedAt !== undefined
                      ? { retrievedAt: capture.retrievedAt }
                      : {}),
                  ...(capture.omittedPassageCount !== undefined
                      ? { omittedPassageCount: capture.omittedPassageCount }
                      : {}),
              }
            : null,
        excerpts: !passages.length
            ? ("none" as const)
            : cited.size
              ? ("cited" as const)
              : ("opening" as const),
        sections,
        contributions: contributions.map((contribution) => {
            const checks = history.currentChecks.get(contribution.id) ?? [];
            return {
                ...contribution,
                ...checkReasonFields(checks),
                ...(qualification
                    ? {
                          currentDecisionId: [
                              qualification.taskId,
                              ...checks.map((check) => check.decisionId),
                          ].join(":"),
                      }
                    : {}),
                ...(history.decisions.has(contribution.id)
                    ? {
                          earlierDecision: history.decisions.get(
                              contribution.id,
                          ),
                      }
                    : {}),
            };
        }),
        historyStatus: history.status,
        ...(qualification?.examination
            ? { historicalExamination: qualification.examination }
            : {}),
        observedLinks,
    };
}

/**
 * E2E-only reader projection. Ownership comes from the claimed browser invitation slot,
 * never from a caller-supplied identity, and the same projection serves the public query.
 */
export async function fixtureSourceReader(
    ctx: QueryCtx,
    args: {
        runId: Id<"researchRuns">;
        sourceId: Id<"sources">;
        slotKey: string;
        capacity?: { bytes: number; ranges: number };
    },
) {
    const visitor = await requireBrowserTestOwner(ctx, args.slotKey);
    const run = await ctx.db.get(args.runId);
    if (!run || run.ownerVisitorId !== visitor._id) return null;
    const contextId = await requireBrowserFixtureContext(ctx, visitor);
    if (run.browserTestContextId !== contextId) return null;
    const context = await buildMissionContext(ctx, run, args.capacity);
    return context ? sourceReader(ctx, args, context) : null;
}
