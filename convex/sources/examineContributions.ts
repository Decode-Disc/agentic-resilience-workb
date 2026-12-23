"use node";

import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { documentaryRefusals } from "@convex/domain/documentaryRefusals";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { documentarySubmissionResult } from "@convex/domain/sourcesOperationResults";
import { sourcesRefusals } from "@convex/domain/sourcesRefusals";
import { documentaryQuotationMatches } from "@convex/domain/sourceUsage";
import { sourcesDocumentaryMethod } from "@convex/execution/agentSkillContracts";
import { commonRefusals } from "@convex/execution/commonRefusals";
import type { operationOutcomeValidator } from "@convex/execution/executionProtocol";
import { operationSuccess } from "@convex/execution/operationResults";
import { examineDocumentaryContributions } from "@convex/integrations/documentaryControl";
import { isOpenRouterConfigured } from "@convex/integrations/openRouterConfiguration";
import { SOURCE_CONTEXT_MAX_PASSAGES } from "@convex/resourcePolicy";
import { simulatedDocumentaryControl } from "@convex/sourcesSimulation";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { Infer } from "convex/values";
import { executePreparationModel } from "./preparationModel";

type Reservation = FunctionReturnType<typeof internal.sourcesMission.reserve>;

/** Reuses a retained control or examines contributions against their exact retained passages. */
export async function examineContributions(
    ctx: ActionCtx,
    args: FunctionArgs<typeof internal.sourcesMission.reserve>,
    {
        preparation,
        contributions,
        inputHash,
        sourceId,
        needContext,
        scheduledRecovery,
        originalExaminationJson,
    }: Reservation,
    simulation: boolean,
    executionDeadlineAt: number,
): Promise<Infer<typeof operationOutcomeValidator>> {
    if (!sourceId) return sourcesRefusals.refused("source_not_owned");
    const cached = await ctx.runQuery(internal.sourcesMission.cachedControl, {
        ...args,
        inputHash,
    });
    if (
        cached?.output.kind === "documentary_control" &&
        cached.output.examination.state === "examined" &&
        cached.providerCallId
    ) {
        const result = await ctx.runMutation(
            internal.sourcesMission.retainControl,
            {
                ...args,
                inputHash,
                contributions,
                control: cached.output.examination.control,
                providerCallId: cached.providerCallId,
            },
        );
        return operationSuccess(documentarySubmissionResult, result, {
            progressKeys: [sha256Hex(`control:${inputHash}`)],
        });
    }
    if (!simulation && !isOpenRouterConfigured())
        return commonRefusals.unavailable("missing_configuration");
    const evidence = [];
    const grouped = new Map<
        Id<"sourceCaptures">,
        Map<number, (typeof contributions)[number]["evidence"][number]>
    >();
    for (const reference of contributions.flatMap((c) => c.evidence)) {
        const passages = grouped.get(reference.captureId) ?? new Map();
        passages.set(reference.passageOrder, reference);
        grouped.set(reference.captureId, passages);
    }
    for (const [captureId, references] of grouped) {
        const capture = await ctx.runQuery(
            internal.sourceRetrieval.captureIdentityForPreparation,
            {
                preparationId: preparation._id,
                captureId,
            },
        );
        const cited = [...references.values()];
        // One capture's cumulative citations can exceed what a single verified reading request names.
        for (
            let start = 0;
            start < cited.length;
            start += SOURCE_CONTEXT_MAX_PASSAGES
        ) {
            const page = cited.slice(
                start,
                start + SOURCE_CONTEXT_MAX_PASSAGES,
            );
            const batch = await ctx.runAction(
                internal.sourceRetrievalActions.readApprovedMaterialForMission,
                {
                    runId: preparation.runId,
                    expectedGeneration: args.expectedGeneration,
                    sourceId: capture.sourceId,
                    exactCapture: {
                        preparationId: preparation._id,
                        captureId,
                        contentHash: capture.contentHash,
                    },
                    request: {
                        kind: "contexts",
                        passageOrders: page.map((r) => r.passageOrder),
                    },
                },
            );
            if (batch.status !== "ready" || batch.kind !== "contexts") {
                if (batch.status === "unavailable")
                    return sourcesRefusals.has(batch.reason) ||
                        documentaryRefusals.has(batch.reason) ||
                        commonRefusals.has(batch.reason)
                        ? { kind: "unavailable" as const, code: batch.reason }
                        : documentaryRefusals.unavailable(
                              "capture_unavailable",
                          );
                return sourcesRefusals.unavailable("documentary_quote_invalid");
            }
            for (const reference of page) {
                const reading = batch.contexts.find(
                    (r) => r.passage.order === reference.passageOrder,
                );
                if (
                    reading?.captureId !== reference.captureId ||
                    !documentaryQuotationMatches(
                        {
                            ...reading.passage,
                            contentHash: reading.contentHash,
                        },
                        capture.contentHash,
                        reference.quotation,
                    )
                )
                    return sourcesRefusals.unavailable(
                        "documentary_quote_invalid",
                    );
                evidence.push(reading);
            }
        }
    }
    const examination = { contributions, evidence, needs: needContext };
    // A successor must use the same method as the request it is recovering.
    const retained: unknown =
        originalExaminationJson === undefined
            ? undefined
            : JSON.parse(originalExaminationJson);
    const method =
        retained === undefined
            ? sourcesDocumentaryMethod.packageId
            : retained !== null &&
                typeof retained === "object" &&
                "method" in retained &&
                typeof retained.method === "string"
              ? retained.method
              : null;
    const examinationJson = JSON.stringify(
        method ? { ...examination, method } : examination,
    );
    if (
        originalExaminationJson !== undefined &&
        originalExaminationJson !== examinationJson
    )
        return commonRefusals.refused("version_conflict");
    const outcome = simulation
        ? {
              result: {
                  status: "succeeded" as const,
                  output: simulatedDocumentaryControl(contributions),
              },
              providerCallId: undefined,
          }
        : await executePreparationModel(ctx, {
              preparation,
              executionDeadlineAt,
              operationRequestId: args.requestId,
              operationEpoch: args.epoch,
              scheduledRecovery,
              sourceId,
              operation: "source_documentary_control",
              inputHash,
              invocationInputJson: originalExaminationJson ?? examinationJson,
              validate: async () => {
                  await ctx.runQuery(
                      internal.sourcesMission.assertActive,
                      args,
                  );
              },
              execute: (route, dependencies, previousDiagnostic) =>
                  examineDocumentaryContributions(
                      examination,
                      route,
                      dependencies,
                      method,
                      previousDiagnostic,
                  ),
          });
    if ("reasonCode" in outcome && outcome.pendingProviderCallId)
        return { kind: "waiting", reference: `operation:${args.requestId}` };
    if ("reasonCode" in outcome) {
        const refusalIssues =
            outcome.reasonCode === "invalid_output" || outcome.diagnosticReason
                ? {
                      issues: [
                          {
                              path: "documentaryControl",
                              expected: `A complete documentary examination matching the submitted contribution identities (${outcome.diagnosticReason ?? "invalid_output"}).`,
                          },
                      ],
                  }
                : undefined;
        if (outcome.reasonCode === "invalid_output")
            return sourcesRefusals.unavailable(
                "documentary_control_unperformed",
                refusalIssues,
            );
        return sourcesRefusals.has(outcome.reasonCode) ||
            documentaryRefusals.has(outcome.reasonCode) ||
            commonRefusals.has(outcome.reasonCode)
            ? {
                  kind: "unavailable" as const,
                  code: outcome.reasonCode,
                  ...refusalIssues,
              }
            : sourcesRefusals.unavailable(
                  "documentary_control_unperformed",
                  refusalIssues,
              );
    }
    if (outcome.result.status !== "succeeded")
        return sourcesRefusals.unavailable("documentary_control_unperformed");
    const result = await ctx.runMutation(
        internal.sourcesMission.retainControl,
        {
            ...args,
            inputHash,
            contributions,
            control: outcome.result.output,
            providerCallId: outcome.providerCallId,
        },
    );
    return operationSuccess(documentarySubmissionResult, result, {
        progressKeys: [sha256Hex(`control:${inputHash}`)],
    });
}
