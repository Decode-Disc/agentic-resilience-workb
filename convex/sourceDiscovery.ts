import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import {
    readingEntry,
    storedReadingTarget,
} from "@convex/domain/documentReadingPlan";
import {
    dateEvidenceValidator,
    unionDateEvidence,
} from "@convex/domain/documentDates";
import { stableStringify } from "@convex/domain/sourcePassages";
import {
    documentMetadata,
    modelSourceDocumentMetadata,
    modelSourceDocumentMetadataValidator,
} from "@convex/domain/sourceRetrievalPolicy";
import { hasAnalystSourceProvenance } from "@convex/domain/sourceSelectionPolicy";
import {
    readSourcesReplay,
    sourcesReplaySearchResults,
} from "@convex/qualificationSourceReplay";
import { patchQualificationReceipt } from "@convex/qualificationUsage";
import {
    simulatedSourceSearchResult,
    sourcesSimulationEnabled,
} from "@convex/sourcesSimulation";
import { type Infer, v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import {
    mergeRunCompanyMetadata,
    normalizedCik,
} from "./domain/companyMetadata";
import { copiedFilingDocument, sourceStandingFor } from "./domain/filingCopies";
import { readSourceCandidateCapacity } from "./domain/sourceCandidateCapacity";
import {
    assertPreparationExecutionFence,
    sourcePreparationError,
} from "./domain/sourcePreparationAuthority";
import { upsertSourceReviewItem } from "./domain/sourceReviewProjection";
import { sourceDossierCandidateLimit } from "./resourceLimits";

const searchResultValidator = v.object({
    canonicalUrl: v.string(),
    title: v.string(),
    origin: v.union(v.literal("sec"), v.literal("exa")),
    category: v.string(),
    publishedAt: v.optional(v.number()),
    publishedDate: v.optional(dateEvidenceValidator),
    providerReference: v.optional(v.string()),
    secForm: v.optional(v.string()),
    secAccessionNumber: v.optional(v.string()),
    secPrimaryDocument: v.optional(v.string()),
    providerResultPosition: v.optional(v.number()),
    discoveryQueryIndex: v.optional(v.number()),
});

const persistedSearchDocumentValidator = v.object({
    sourceId: v.id("sources"),
    status: v.union(v.literal("new"), v.literal("already_known")),
    url: v.string(),
    ...modelSourceDocumentMetadataValidator.fields,
});

export const persistSearchResults = internalMutation({
    args: {
        runId: v.id("researchRuns"),
        corpusRevisionId: v.id("corpusRevisions"),
        preparationId: v.optional(v.id("sourceSelectionProposalRebuilds")),
        executionGeneration: v.number(),
        operationKey: v.string(),
        operationEpoch: v.optional(v.number()),
        /** The caller fixed the addresses it reads when it admitted its request, so no other source may stand for them. */
        addressesFixed: v.optional(v.boolean()),
        /** The operation request whose search first added these documents, when a request owns the call. */
        foundByRequestId: v.optional(v.id("agentOperationRequests")),
        searchResults: v.array(searchResultValidator),
        providerCompletion: v.optional(
            v.object({
                providerCallId: v.id("providerCalls"),
                status: v.union(v.literal("succeeded"), v.literal("partial")),
                latencyMs: v.number(),
                accepted: v.number(),
                rejected: v.number(),
                searchTime: v.optional(v.number()),
                httpStatus: v.optional(v.number()),
                retryAfterAt: v.optional(v.number()),
                reportedCost: v.optional(v.number()),
            }),
        ),
    },
    returns: v.object({
        inserted: v.number(),
        total: v.number(),
        notAdded: v.number(),
        documents: v.array(persistedSearchDocumentValidator),
    }),
    handler: async (ctx, args) => {
        const run = await ctx.db.get(args.runId);
        const revision = await ctx.db.get(args.corpusRevisionId);
        if (
            !run ||
            run.executionGeneration !== args.executionGeneration ||
            run.executionStatus !== "running" ||
            (!args.preparationId &&
                run.lifecycleState !== "discovering_sources") ||
            run.activeCorpusRevisionId !== args.corpusRevisionId ||
            revision?.runId !== run._id ||
            revision.status !== "draft"
        ) {
            throw new Error("Research execution is no longer active");
        }
        if (args.foundByRequestId) {
            const request = await ctx.db.get(args.foundByRequestId);
            if (
                !request ||
                request.runId !== run._id ||
                !args.operationKey.split(":").includes(args.foundByRequestId)
            )
                throw sourcePreparationError("discovery_result_invalid");
        }

        const preparationState = args.preparationId
            ? await assertPreparationExecutionFence(ctx.db, {
                  preparationId: args.preparationId,
                  now: Date.now(),
              })
            : null;
        if (preparationState && !preparationState.preparation.sourcesMission)
            throw sourcePreparationError("discovery_result_invalid");
        const fetchIds = new Set<Id<"secFilingIndexFetches">>();
        for (const searchResult of args.searchResults) {
            if (hasAnalystSourceProvenance(searchResult))
                throw new Error(
                    "Discovery search results cannot have analyst provenance",
                );
            const origin = searchResult.publishedDate?.origin;
            if (origin?.kind === "sec_field" && origin.fetchId)
                fetchIds.add(origin.fetchId);
        }
        const company = mergeRunCompanyMetadata(
            run.companySnapshot,
            run.companyId ? await ctx.db.get(run.companyId) : null,
        );
        if (fetchIds.size) {
            if (!company)
                throw sourcePreparationError("discovery_result_invalid");
            const cik = normalizedCik(company.cik);
            for (const fetchId of fetchIds) {
                const fetch = await ctx.db.get(fetchId);
                if (!fetch || normalizedCik(fetch.cik) !== cik)
                    throw sourcePreparationError("discovery_result_invalid");
            }
        }
        const replay = preparationState?.preparation.sourcesMission
            ? await readSourcesReplay(ctx, run._id)
            : null;
        if (
            preparationState?.preparation.sourcesMission &&
            (replay || (await sourcesSimulationEnabled(ctx, run._id)))
        ) {
            const work = preparationState.preparation.sourcesMission.work.find(
                (w) =>
                    w.kind === "discover_sources_for_need" &&
                    args.operationKey === `sources:${w.requestId}:search`,
            );
            if (
                !work ||
                args.providerCompletion ||
                stableStringify(args.searchResults) !==
                    stableStringify(
                        (replay
                            ? sourcesReplaySearchResults(replay).slice(
                                  0,
                                  args.searchResults.length,
                              )
                            : [simulatedSourceSearchResult(run._id)]
                        ).map((searchResult) => ({
                            ...searchResult,
                            origin: "exa",
                            category: "search_result",
                        })),
                    ) ||
                (replay &&
                    (args.searchResults.length === 0 ||
                        args.searchResults.length > replay.documents.length))
            )
                throw sourcePreparationError("discovery_result_invalid");
            await ctx.runQuery(internal.sourcesMission.assertActive, {
                requestId: work.requestId,
                epoch: args.operationEpoch,
                expectedGeneration: args.executionGeneration,
            });
        } else if (preparationState?.preparation.sourcesMission) {
            const call = args.providerCompletion
                ? await ctx.db.get(args.providerCompletion.providerCallId)
                : null;
            if (
                !call ||
                call.runId !== run._id ||
                call.preparationId !== args.preparationId ||
                call.executionGeneration !== args.executionGeneration ||
                call.operation !== "source_need_search" ||
                call.operationKey !== args.operationKey ||
                !(
                    call.status === "started" ||
                    (call.status === "succeeded" &&
                        call.dispatchOutcome === "response_received")
                )
            )
                throw sourcePreparationError("discovery_result_invalid");
        }
        const capacity = await readSourceCandidateCapacity(
            ctx.db,
            run._id,
            preparationState &&
                preparationState.preparation.sourcesMission?.phase !== "initial"
                ? "dossier"
                : "initial_discovery",
        );
        const remaining = capacity.remaining;
        let inserted = 0;
        let notAdded = 0;
        const notAddedUrls = new Set<string>();
        const listedUrls = new Set<string>();
        const documents: Infer<typeof persistedSearchDocumentValidator>[] = [];
        const now = Date.now();
        let dossier: Doc<"sources">[] | undefined;
        const listKnown = (
            source: Doc<"sources">,
            status: "new" | "already_known",
        ) => {
            if (listedUrls.has(source.canonicalUrl)) return;
            listedUrls.add(source.canonicalUrl);
            documents.push({
                sourceId: source._id,
                status,
                url: source.canonicalUrl,
                ...modelSourceDocumentMetadata(documentMetadata(source)),
            });
        };
        for (const {
            publishedAt: _publishedAt,
            publishedDate,
            ...searchResult
        } of args.searchResults) {
            const existing = await ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (query) =>
                    query
                        .eq("runId", run._id)
                        .eq("canonicalUrl", searchResult.canonicalUrl),
                )
                .unique();
            const dateEvidence = publishedDate ? [publishedDate] : [];
            if (existing) {
                const mergedDateEvidence = dateEvidence.length
                    ? unionDateEvidence(existing.dateEvidence, dateEvidence)
                    : existing.dateEvidence;
                if (mergedDateEvidence.length !== existing.dateEvidence.length)
                    await ctx.db.patch(existing._id, {
                        dateEvidence: mergedDateEvidence,
                    });
                listKnown(
                    { ...existing, dateEvidence: mergedDateEvidence },
                    args.foundByRequestId &&
                        existing.foundByRequestId === args.foundByRequestId
                        ? "new"
                        : "already_known",
                );
                continue;
            }
            const origin =
                company &&
                readingEntry(
                    searchResult.canonicalUrl,
                    company.cik,
                    "exa_search_result",
                ) === "sec_filing"
                    ? "sec"
                    : searchResult.origin;
            const identity =
                origin === "sec" || args.addressesFixed
                    ? undefined
                    : copiedFilingDocument(searchResult.canonicalUrl);
            if (identity) {
                dossier ??= await ctx.db
                    .query("sources")
                    .withIndex("by_run_and_url", (query) =>
                        query.eq("runId", run._id),
                    )
                    .take(sourceDossierCandidateLimit(run.sourcePreparationId));
                const known = await sourceStandingFor(
                    ctx.db,
                    { runId: run._id, corpusRevisionId: revision._id },
                    identity,
                    dossier,
                );
                if (known) {
                    listKnown(known, "already_known");
                    continue;
                }
            }
            if (inserted >= remaining) {
                if (!notAddedUrls.has(searchResult.canonicalUrl)) {
                    notAddedUrls.add(searchResult.canonicalUrl);
                    notAdded += 1;
                }
                continue;
            }
            const sec = company
                ? storedReadingTarget({ ...searchResult, origin }, company.cik)
                      .sec
                : undefined;
            const sourceId = await ctx.db.insert("sources", {
                runId: run._id,
                ...searchResult,
                origin,
                ...(args.foundByRequestId
                    ? { foundByRequestId: args.foundByRequestId }
                    : {}),
                secAccessionNumber:
                    sec?.accession ?? searchResult.secAccessionNumber,
                secPrimaryDocument:
                    sec?.primaryDocument ?? searchResult.secPrimaryDocument,
                dateEvidence,
                createdAt: now,
            });
            const decisionId = await ctx.db.insert("sourceDecisions", {
                runId: run._id,
                corpusRevisionId: revision._id,
                sourceId,
                decisionKey: `${args.operationKey}:${searchResult.canonicalUrl}`,
                decision: "pending",
                occurredAt: now,
            });
            await upsertSourceReviewItem(ctx, {
                runId: run._id,
                corpusRevisionId: revision._id,
                sourceId,
                decision: "pending",
                sourceCreatedAt: now,
                latestDecisionId: decisionId,
                decisionOccurredAt: now,
            });
            inserted += 1;
            if (dossier) {
                const added = await ctx.db.get(sourceId);
                if (added) dossier.push(added);
            }
            if (!listedUrls.has(searchResult.canonicalUrl)) {
                listedUrls.add(searchResult.canonicalUrl);
                documents.push({
                    sourceId,
                    status: "new",
                    url: searchResult.canonicalUrl,
                    ...modelSourceDocumentMetadata(
                        documentMetadata({
                            title: searchResult.title,
                            secForm: searchResult.secForm,
                            dateEvidence,
                        }),
                    ),
                });
            }
        }
        const total = capacity.total + inserted;
        await ctx.db.patch(run._id, {
            nextEventSequence: run.nextEventSequence + 1,
            updatedAt: now,
        });
        await ctx.db.insert("runEvents", {
            runId: run._id,
            sequence: run.nextEventSequence + 1,
            type: "source_discovery_progress",
            lifecycleState: run.lifecycleState,
            executionStatus: run.executionStatus,
            stepKey: "discover_sources",
            messageKey: "source_search_results_persisted",
            current: total,
            occurredAt: now,
        });
        if (args.providerCompletion) {
            const providerCall = await ctx.db.get(
                args.providerCompletion.providerCallId,
            );
            if (
                !providerCall ||
                providerCall.runId !== run._id ||
                providerCall.executionGeneration !== args.executionGeneration ||
                !(
                    providerCall.status === "started" ||
                    (args.preparationId &&
                        providerCall.operation === "source_need_search" &&
                        providerCall.status === "succeeded" &&
                        providerCall.dispatchOutcome === "response_received")
                )
            ) {
                throw new Error("Provider attempt cannot be completed");
            }
            await patchQualificationReceipt(ctx, providerCall, {
                status: args.providerCompletion.status,
                dispatchOutcome: "response_received",
                httpStatus: args.providerCompletion.httpStatus,
                retryAfterAt: args.providerCompletion.retryAfterAt,
                latencyMs: args.providerCompletion.latencyMs,
                usage: {
                    accepted: args.providerCompletion.accepted,
                    rejected: args.providerCompletion.rejected,
                    searchTime: args.providerCompletion.searchTime,
                },
                reportedCost: args.providerCompletion.reportedCost,
                completedAt: now,
            });
        }
        return { inserted, total, notAdded, documents };
    },
});

export const countSearchResults = internalQuery({
    args: {
        runId: v.id("researchRuns"),
        executionGeneration: v.number(),
    },
    returns: v.object({ total: v.number() }),
    handler: async (ctx, args) => {
        const run = await ctx.db.get(args.runId);
        if (
            !run ||
            run.executionGeneration !== args.executionGeneration ||
            run.executionStatus !== "running" ||
            run.lifecycleState !== "discovering_sources"
        ) {
            throw new Error("Research execution is no longer active");
        }
        const capacity = await readSourceCandidateCapacity(
            ctx.db,
            run._id,
            "initial_discovery",
        );
        return { total: capacity.total };
    },
});

export const getSearchResultCapacity = internalQuery({
    args: {
        runId: v.id("researchRuns"),
        executionGeneration: v.number(),
    },
    returns: v.object({
        limit: v.number(),
        total: v.number(),
        remaining: v.number(),
    }),
    handler: async (ctx, args) => {
        const run = await ctx.db.get(args.runId);
        if (
            !run ||
            run.executionGeneration !== args.executionGeneration ||
            run.executionStatus !== "running" ||
            run.lifecycleState !== "discovering_sources"
        ) {
            throw new Error("Research execution is no longer active");
        }
        return readSourceCandidateCapacity(
            ctx.db,
            run._id,
            "initial_discovery",
        );
    },
});

export const isExecutionActive = internalQuery({
    args: {
        runId: v.id("researchRuns"),
        executionGeneration: v.number(),
    },
    returns: v.boolean(),
    handler: async (ctx, args) => {
        const run = await ctx.db.get(args.runId);
        return (
            run?.executionGeneration === args.executionGeneration &&
            run.executionStatus === "running" &&
            run.lifecycleState === "discovering_sources"
        );
    },
});
