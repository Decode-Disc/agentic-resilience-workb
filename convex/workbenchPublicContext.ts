import type { Id } from "@convex/_generated/dataModel";
import { internalQuery, type QueryCtx } from "@convex/_generated/server";
import { requireFramingAcquisitionRequest } from "@convex/domain/documentaryAccess";
import {
    type DateEvidence,
    dateEvidenceValidator,
} from "@convex/domain/documentDates";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { sourcePreparationError } from "@convex/domain/sourcePreparationAuthority";
import { authorizeDocumentaryDiscovery } from "@convex/domain/sources";
import {
    explicitFramingPreservation,
    explicitResearchCommand,
} from "@convex/domain/workbenchContracts";
import { requireMissionAuthority } from "@convex/execution/authority";
import {
    conversationInstructions,
    requireInstructionVersion,
} from "@convex/execution/conversationCore";
import { executionError } from "@convex/execution/errors";
import { missionScope } from "@convex/execution/missionData";
import {
    piDispatchLeaseValidator,
    requirePiDispatchLease,
} from "@convex/execution/piSession";
import {
    framingReplaySchema,
    resolveFramingReplay,
} from "@convex/qualificationCampaignPolicy";
import { requireCampaignLot } from "@convex/qualificationCampaigns";
import { DOCUMENTARY_SEARCH_QUERY_MAX_CHARS } from "@convex/resourcePolicy";
import {
    readWorkbenchQualification,
    requireBrowserFixtureContext,
    requireBrowserTestRunOwner,
} from "@convex/runWorkspace";
import { v } from "convex/values";
import { zodToConvex } from "convex-helpers/server/zod4";

type SuppliedReference = {
    url: string;
    publishedAt?: number;
    publishedDate?: DateEvidence;
    confirmedSec?: { cik: string; accession: string };
};

/** Retained receipts keep their original input identity. Canonical acquisition also binds the admitted target. */
export function framingProviderInputHash(
    input: unknown,
    acquisitionInputHash?: string,
) {
    return sha256Hex(
        stableStringify(
            acquisitionInputHash === undefined
                ? input
                : { acquisitionInputHash, input },
        ),
    );
}

/** The same claimed-turn fence protects provider admission and observation adoption. */
export async function requirePublicContextRequest(
    ctx: QueryCtx,
    requestId: Id<"agentOperationRequests">,
    expectedGeneration: number,
) {
    const request = await ctx.db.get(requestId);
    const acquisition =
        request?.input.kind === "acquire_document"
            ? await requireFramingAcquisitionRequest(
                  ctx,
                  requestId,
                  expectedGeneration,
              )
            : undefined;
    if (
        !request?.missionId ||
        (!acquisition &&
            (request.input.kind !== "search_public_context" ||
                request.status !== "running" ||
                request.expectedGeneration !== expectedGeneration))
    )
        throw executionError("request_unavailable");
    const { run, mission } =
        acquisition ??
        (await requireMissionAuthority(
            ctx,
            request.missionId,
            expectedGeneration,
        ));
    await requireInstructionVersion(ctx, mission, request.instructionVersion);
    const turn = mission.conversationTurnId
        ? await ctx.db.get(mission.conversationTurnId)
        : null;
    if (
        turn?.responseControl?.correction?.instructionVersion ===
            request.instructionVersion &&
        turn?.responseControl?.correction
    )
        throw executionError("instruction_not_authorized");
    const scope = missionScope(mission);
    const company = run.companySnapshot;
    if (
        scope.kind !== "workbench_v1" ||
        !company ||
        run.lifecycleState !== "framing" ||
        run.researchStartedAt !== undefined ||
        request.runId !== run._id ||
        !run.currentFramingRevisionId ||
        (!acquisition &&
            (request.pin?.kind !== "framing_revision" ||
                request.pin.revisionId !== run.currentFramingRevisionId))
    )
        throw executionError("framing_version_conflict");
    const messageId =
        acquisition?.pin.scope.cause.messageId ??
        ("messageId" in request.input ? request.input.messageId : undefined);
    const instructions = acquisition
        ? undefined
        : await conversationInstructions(ctx, mission);
    if (
        !acquisition &&
        (!instructions?.messages.some(
            (message) =>
                message.messageId === messageId &&
                !explicitResearchCommand(message.text),
        ) ||
            instructions.messages.some((message) =>
                explicitFramingPreservation(message.text),
            ))
    )
        throw executionError("instruction_not_authorized");
    const query = acquisition
        ? acquisition.reference.url
        : request.input.kind === "search_public_context"
          ? authorizeDocumentaryDiscovery(run.coveragePreset, request.input)
                .query
          : "";
    if (
        !query ||
        (!acquisition && query.length > DOCUMENTARY_SEARCH_QUERY_MAX_CHARS)
    )
        throw executionError("discovery_query_invalid");
    let allowance = run.publicContextAllowance;
    let qualificationDeadline: number | undefined;
    let replay: import("zod").infer<typeof framingReplaySchema> | undefined;
    if (run.purpose === "browser_test") {
        const qualification = await readWorkbenchQualification(ctx, run);
        const context = run.browserTestContextId
            ? await ctx.db.get(run.browserTestContextId)
            : null;
        const binding = (
            qualification?.scenarios ?? context?.simulatedScenarios
        )?.find((entry) => entry.runId === run._id);
        if (!binding || !context?.campaignLotId)
            throw executionError("paid_work_disabled");
        const { lot, campaign } = await requireCampaignLot(
            ctx,
            context.campaignLotId,
        );
        const scenario = campaign.manifest.scenarios.find(
            (entry) => entry.id === binding.id,
        );
        if (!scenario?.framingPublicContext)
            throw executionError("paid_work_disabled");
        if (scenario.framingReplay) {
            const visitor = await requireBrowserTestRunOwner(ctx, run);
            if (
                (await requireBrowserFixtureContext(ctx, visitor)) !==
                context._id
            )
                throw executionError("instruction_not_authorized");
            replay = resolveFramingReplay(campaign.manifest, scenario);
            qualificationDeadline = Math.min(
                context.expiresAt,
                campaign.manifest.expiresAt,
            );
            allowance = { searches: 0, readings: 0 }; // Frozen operations perform no external I/O or provider reservation.
        } else {
            if (!qualification) throw executionError("paid_work_disabled");
            allowance = {
                searches: Math.min(
                    lot.allocation.search,
                    scenario.limits?.search ?? Infinity,
                ),
                readings: Math.min(
                    lot.allocation.acquisition,
                    scenario.limits?.acquisition ?? Infinity,
                ),
            };
            qualificationDeadline = qualification.deadlineAt;
        }
    }
    const suppliedReference: SuppliedReference | undefined =
        acquisition?.reference;
    const secWithinMission =
        run.purpose === "research" && run.framingSecReads === "within_mission";
    if (!allowance && !(secWithinMission && suppliedReference?.confirmedSec))
        throw executionError("public_context_allowance_unavailable");
    return {
        mission,
        run,
        operation: request.input.kind,
        allowance: allowance ?? { searches: 0, readings: 0 },
        secWithinMission,
        qualificationDeadline,
        companyCik: company.cik,
        query: `${company.legalName}: ${query}`,
        suppliedReference,
        selectedSearchResult: acquisition?.selectedSearchResult ?? false,
        acquisitionInputHash: acquisition?.pin.target.requestInputHash,
        replay,
    };
}

/** Requires allowance for the next reading or search, including in-flight calls. */
export async function requireFramingProviderAllowance(
    ctx: QueryCtx,
    authority: Awaited<ReturnType<typeof requirePublicContextRequest>>,
    operation: "framing_context_search" | "framing_context_read",
    sec: boolean,
    /** The direct read this fallback continues; it is the same page, already counted. */
    continuedOperationKey?: string,
) {
    if (authority.secWithinMission && sec) return;
    const limit =
        operation === "framing_context_search"
            ? authority.allowance.searches
            : authority.allowance.readings;
    const exhausted = () =>
        sourcePreparationError("public_context_allowance_exhausted");
    if (limit <= 0) throw exhausted();
    const admitted = await ctx.db
        .query("providerCalls")
        .withIndex("by_run_operation_step", (q) =>
            q.eq("runId", authority.run._id).eq("operation", operation),
        )
        .filter((q) =>
            q.and(
                // The fallbacks continue a direct read already counted for this page,
                // and admission requires that direct receipt, so a page costs one.
                q.neq(q.field("stepKey"), "reading_exa_fallback"),
                q.neq(q.field("stepKey"), "reading_firecrawl"),
                ...(continuedOperationKey
                    ? [q.neq(q.field("operationKey"), continuedOperationKey)]
                    : []),
                authority.secWithinMission
                    ? q.neq(q.field("service"), "sec")
                    : q.or(
                          q.neq(q.field("service"), "sec"),
                          q.neq(q.field("dispatchOutcome"), "not_dispatched"),
                      ),
            ),
        )
        .take(limit);
    if (admitted.length >= limit) throw exhausted();
}

export const forExecution = internalQuery({
    args: {
        requestId: v.id("agentOperationRequests"),
        expectedGeneration: v.number(),
        piLease: v.optional(piDispatchLeaseValidator),
    },
    returns: v.object({
        replay: v.optional(zodToConvex(framingReplaySchema)),
        missionId: v.id("agentMissions"),
        runId: v.id("researchRuns"),
        corpusRevisionId: v.optional(v.id("corpusRevisions")),
        workflowVersion: v.number(),
        operation: v.union(
            v.literal("search_public_context"),
            v.literal("acquire_document"),
        ),
        deadlineAt: v.number(),
        acquisitionInputHash: v.optional(v.string()),
        query: v.string(),
        companyCik: v.string(),
        selectedSearchResult: v.boolean(),
        suppliedReference: v.optional(
            v.object({
                url: v.string(),
                publishedDate: v.optional(dateEvidenceValidator),
                publishedAt: v.optional(v.number()),
                confirmedSec: v.optional(
                    v.object({ cik: v.string(), accession: v.string() }),
                ),
            }),
        ),
    }),
    handler: async (ctx, args) => {
        const {
            mission,
            run,
            operation,
            companyCik,
            selectedSearchResult,
            query,
            suppliedReference,
            acquisitionInputHash,
            qualificationDeadline,
            replay,
        } = await requirePublicContextRequest(
            ctx,
            args.requestId,
            args.expectedGeneration,
        );
        if (args.piLease)
            await requirePiDispatchLease(
                ctx,
                mission,
                args.expectedGeneration,
                args.piLease,
            );
        return {
            ...(replay ? { replay } : {}),
            missionId: mission._id,
            runId: run._id,
            corpusRevisionId: run.activeCorpusRevisionId,
            workflowVersion: mission.definitionVersion,
            operation: operation as
                | "search_public_context"
                | "acquire_document",
            companyCik,
            selectedSearchResult,
            deadlineAt: Math.min(
                mission.deadlineAt,
                qualificationDeadline ?? Infinity,
            ),
            query,
            acquisitionInputHash,
            ...(suppliedReference ? { suppliedReference } : {}),
        };
    },
});
