import type { Doc } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import { commonRefusals } from "@convex/execution/commonRefusals";
import { executionError } from "@convex/execution/errors";
import {
    MAX_OPERATION_RESULT_BYTES,
    SOURCES_HANDOFF_READ_CAPACITY,
} from "@convex/resourcePolicy";
import { type Infer, v } from "convex/values";
import { validate } from "convex-helpers/validators";
import { documentaryRefusals } from "./documentaryRefusals";
import { sha256Hex, stableStringify } from "./sourcePassages";
import { SourceReviewReads } from "./sourceReviewReads";
import {
    controlledSourcesContributions,
    projectPreparedMaterial,
} from "./sources";
import type { preparedNeedInspectionValidator } from "./sourcesContracts";
import { workbenchRefusals } from "./workbenchRefusals";

const continuationValidator = v.object({
    version: v.literal(1),
    kind: v.literal("prepared_need"),
    scope: v.string(),
    contentHash: v.string(),
    offset: v.number(),
});

type Inspection = Infer<typeof preparedNeedInspectionValidator>;
/** Every contribution of the need with everything that refers to it, before any paging. */
type CompleteNeed = Omit<
    Inspection,
    "contributionCounts" | "unreturnedContributions" | "continuation"
>;

const identityKey = (taskId: string, contributionId: string, version: number) =>
    JSON.stringify([taskId, contributionId, version]);

const fits = (value: Inspection) =>
    new TextEncoder().encode(JSON.stringify(value)).length <=
    MAX_OPERATION_RESULT_BYTES;

/**
 * Cuts a need into results within the operation capacity. Contributions keep their stored order and
 * each part carries the need's own gap and unperformed work, plus only the references, documents and
 * restrictions of its contributions. A contribution that no result can hold is named instead.
 */
function paginate(
    complete: CompleteNeed,
    continuationAt: (offset: number) => string,
) {
    const units = complete.controlledDocuments.flatMap((qualification) =>
        qualification.contributions.map((contribution) => ({
            taskId: qualification.taskId,
            contribution,
        })),
    );
    const total = units.length;
    const byUseForThisNeed = {
        documentary: 0,
        attributed_argument_only: 0,
        context_only: 0,
        blocked: 0,
    };
    for (const { contribution } of units)
        byUseForThisNeed[contribution.useForThisNeed]++;
    const whole: Inspection = {
        ...complete,
        contributionCounts: {
            total,
            byUseForThisNeed,
            inThisResult: total,
            notReturnable: 0,
            remaining: 0,
        },
    };
    if (fits(whole)) return new Map([[0, whole]]);

    const unreturnable = new Set<number>();
    const assemble = (start: number, end: number): Inspection => {
        const slice = units.slice(start, end);
        const inPart = new Set(
            slice.map(({ taskId, contribution }) =>
                identityKey(taskId, contribution.id, contribution.version),
            ),
        );
        const contributions = complete.outcome.contributions.filter((entry) =>
            inPart.has(
                identityKey(
                    entry.qualificationTaskId,
                    entry.contributionId,
                    entry.version,
                ),
            ),
        );
        const restricted = new Set(
            slice.map(({ contribution }) =>
                JSON.stringify([contribution.id, contribution.version]),
            ),
        );
        const omitted = slice.filter((_, index) =>
            unreturnable.has(start + index),
        );
        return {
            ...complete,
            outcome: { ...complete.outcome, contributions },
            controlledDocuments: complete.controlledDocuments.flatMap(
                (qualification) => {
                    const kept = slice.flatMap((unit, index) =>
                        unit.taskId === qualification.taskId &&
                        !unreturnable.has(start + index)
                            ? [unit.contribution]
                            : [],
                    );
                    return kept.length
                        ? [{ ...qualification, contributions: kept }]
                        : [];
                },
            ),
            documents: complete.documents.flatMap((document) => {
                const listed = document.contributions.filter((entry) =>
                    inPart.has(
                        identityKey(
                            document.qualificationTaskId,
                            entry.id,
                            entry.version,
                        ),
                    ),
                );
                return listed.length
                    ? [{ ...document, contributions: listed }]
                    : [];
            }),
            restrictions: complete.restrictions.filter((restriction) =>
                restricted.has(
                    JSON.stringify([
                        restriction.contributionId,
                        restriction.version,
                    ]),
                ),
            ),
            ...(omitted.length
                ? {
                      unreturnedContributions: omitted.map(
                          ({ taskId, contribution }) => ({
                              qualificationTaskId: taskId,
                              contributionId: contribution.id,
                              version: contribution.version,
                              permittedUse: contribution.permittedUse,
                              useForThisNeed: contribution.useForThisNeed,
                              reason: "operation_result_capacity" as const,
                          }),
                      ),
                  }
                : {}),
            contributionCounts: {
                total,
                byUseForThisNeed,
                inThisResult: slice.length - omitted.length,
                notReturnable: omitted.length,
                remaining: total - end,
            },
            ...(end < total ? { continuation: continuationAt(end) } : {}),
        };
    };

    const parts = new Map<number, Inspection>();
    let start = 0;
    do {
        // A unit too large on its own is named instead of returned.
        if (start < total && !fits(assemble(start, start + 1)))
            unreturnable.add(start);
        let end = Math.min(start + 1, total);
        if (!fits(assemble(start, end))) return null;
        while (end < total && fits(assemble(start, end + 1))) end += 1;
        parts.set(start, assemble(start, end));
        start = end;
    } while (start < total);
    return parts;
}

/**
 * Reads one need without hydrating captures or silently trimming its limitations. A need above one
 * result is read in parts; every continuation is bound to the version of the whole need.
 *
 * `permittedUse` keeps the overall use that the agent state counts. The use for the consulted need can
 * be narrower and has its own name and tally, so the two are never added together.
 */
export async function readPreparedNeed(
    ctx: QueryCtx,
    run: Doc<"researchRuns">,
    needId: string,
    continuation?: string,
) {
    const preparation = run.sourcePreparationId
        ? await ctx.db.get(run.sourcePreparationId)
        : null;
    if (!preparation?.sourcesMission || preparation.runId !== run._id)
        return workbenchRefusals.unavailable("prepared_material_unavailable");
    const prepared = projectPreparedMaterial(preparation);
    if (!prepared?.material)
        return workbenchRefusals.unavailable("prepared_material_unavailable");
    const need = prepared.needs.find((entry) => entry.id === needId);
    const outcome = prepared.material.needs.find(
        (entry) => entry.needId === needId,
    );
    if (!need || !outcome)
        return documentaryRefusals.unavailable("documentary_need_unavailable");
    const qualifications = new Set(
        outcome.contributions.map((entry) => entry.qualificationTaskId),
    );
    const restrictedVersions = new Set<string>();
    const reads = new SourceReviewReads(
        ctx.db,
        run._id,
        SOURCES_HANDOFF_READ_CAPACITY,
    );
    if (prepared.restrictions.length) {
        for (const taskId of preparation.sourcesMission.qualifications) {
            const task = await reads.task(taskId);
            if (
                task?.runId !== run._id ||
                task.output.kind !== "documentary_qualification" ||
                task.output.preparationId !== preparation._id
            )
                throw executionError("qualification_invalid");
            for (const contribution of task.output.contributions)
                if (contribution.needIds.includes(needId))
                    restrictedVersions.add(
                        JSON.stringify([contribution.id, contribution.version]),
                    );
        }
    }
    const ofNeed = new Set(
        outcome.contributions.map((entry) =>
            identityKey(
                entry.qualificationTaskId,
                entry.contributionId,
                entry.version,
            ),
        ),
    );
    // The document's own counts cover its other needs too, so they are left out beside this need's rows.
    const controlledDocuments = (
        await controlledSourcesContributions(ctx, preparation, reads)
    ).flatMap(
        ({
            contributionCount: _documentTotal,
            restrictionCount: _documentRestrictions,
            ...qualification
        }) => {
            const contributions = qualification.contributions
                .filter((contribution) => contribution.needIds.includes(needId))
                .map(({ useStatus: _overall, ...contribution }) => {
                    const useForThisNeed =
                        contribution.needs[needId] ?? ("blocked" as const);
                    return {
                        ...contribution,
                        useForThisNeed,
                        useStatusForThisNeed:
                            useForThisNeed === "blocked"
                                ? ("inspection_only" as const)
                                : ("support_with_restrictions" as const),
                        restrictions: contribution.restrictions.filter(
                            (restriction) =>
                                restriction.needIds.includes(null) ||
                                restriction.needIds.includes(needId),
                        ),
                    };
                });
            return contributions.length
                ? [
                      {
                          ...qualification,
                          contributions,
                          contributionsTotal: contributions.length,
                      },
                  ]
                : [];
        },
    );
    const documents = prepared.material.documents
        .filter((document) => qualifications.has(document.qualificationTaskId))
        .map((document) => {
            const contributions = document.contributions.filter((entry) =>
                ofNeed.has(
                    identityKey(
                        document.qualificationTaskId,
                        entry.id,
                        entry.version,
                    ),
                ),
            );
            return {
                ...document,
                contributions,
                contributionsTotal: contributions.length,
            };
        });
    const restrictions = prepared.restrictions.filter(
        (restriction) =>
            (restriction.needId === undefined ||
                restriction.needId === needId) &&
            restrictedVersions.has(
                JSON.stringify([
                    restriction.contributionId,
                    restriction.version,
                ]),
            ),
    );
    const complete: CompleteNeed = {
        preparationId: prepared.preparationId,
        needListRevision: prepared.material.needListRevision,
        ...(prepared.documentaryAssessment
            ? { documentaryAssessment: prepared.documentaryAssessment }
            : {}),
        need: { ...need, questionIdsTotal: need.questionIds.length },
        outcome: {
            ...outcome,
            contributionsTotal: outcome.contributions.length,
            unperformedTotal: outcome.unperformed.length,
            workRequestIdsTotal: outcome.workRequestIds.length,
            ...(outcome.coverageReadings
                ? { coverageReadingsTotal: outcome.coverageReadings.length }
                : {}),
        },
        controlledDocuments,
        controlledDocumentsTotal: controlledDocuments.length,
        documents,
        documentsTotal: documents.length,
        restrictions,
        restrictionsTotal: restrictions.length,
        nextCapability: prepared.nextCapability,
    };
    const contentHash = sha256Hex(stableStringify(complete));
    const scope = sha256Hex(stableStringify({ runId: run._id, needId }));
    let token: unknown;
    if (continuation !== undefined) {
        try {
            token = JSON.parse(continuation);
        } catch {
            return documentaryRefusals.unavailable(
                "material_continuation_invalid",
            );
        }
        if (!validate(continuationValidator, token) || token.scope !== scope)
            return documentaryRefusals.unavailable(
                "material_continuation_invalid",
            );
        if (token.contentHash !== contentHash)
            return workbenchRefusals.unavailable(
                "prepared_material_version_conflict",
            );
    }
    const parts = paginate(complete, (offset) =>
        JSON.stringify({
            version: 1,
            kind: "prepared_need",
            scope,
            contentHash,
            offset,
        } satisfies Infer<typeof continuationValidator>),
    );
    if (!parts) return commonRefusals.unavailable("operation_result_capacity");
    const value = parts.get(
        validate(continuationValidator, token) ? token.offset : 0,
    );
    if (!value)
        return documentaryRefusals.unavailable("material_continuation_invalid");
    return {
        kind: "available" as const,
        value,
        pin: {
            kind: "prepared_material" as const,
            preparationId: prepared.preparationId,
            hash: contentHash,
        },
    };
}
