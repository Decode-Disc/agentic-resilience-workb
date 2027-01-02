"use node";
import type { Doc } from "@convex/_generated/dataModel";
import {
    documentaryExaminationInstructions,
    documentaryExaminationSchema,
} from "@convex/domain/documentaryExamination";
import {
    documentaryControlFeedback,
    documentaryControlFromReply,
} from "@convex/domain/documentaryUsePolicy";
import type {
    DocumentaryContribution,
    DocumentaryControlV3,
    documentaryNeedValidator,
} from "@convex/domain/sourcesContracts";
import type { Infer } from "convex/values";
import {
    type AttemptReceipt,
    invokeOneShot,
    type OneShotDependencies,
    type OneShotRetry,
    rejectedOutputDiagnostic,
} from "./modelTransport";
import type { SourceQualificationRoute } from "./sourceQualificationConfig";

export type DocumentaryControlAttempt = AttemptReceipt &
    (
        | { status: "succeeded"; output: DocumentaryControlV3 }
        | { status: "failed"; errorCode: string; retryable: boolean }
    );

/** Full feedback first, then the reason alone; the transport keeps the richest one the model window allows. */
function examinationRetry(
    input: object,
    previousDiagnostic: Doc<"providerCalls">["diagnostic"],
): OneShotRetry | undefined {
    if (!previousDiagnostic) return undefined;
    const feedback = documentaryControlFeedback(previousDiagnostic);
    const { reason, explanation } = feedback;
    return {
        feedbackPrompts: [feedback, { reason, explanation }].map(
            (retryFeedback) => JSON.stringify({ ...input, retryFeedback }),
        ),
        refusedReplyBytes: previousDiagnostic.originalBytes,
    };
}

/** Examines exact supplied evidence and preserves independently useful documentary contributions. */
export async function examineDocumentaryContributions(
    input: {
        contributions: DocumentaryContribution[];
        needs: Infer<typeof documentaryNeedValidator>[];
        evidence: unknown[];
    },
    route: SourceQualificationRoute,
    dependencies: OneShotDependencies,
    previousDiagnostic?: Doc<"providerCalls">["diagnostic"],
): Promise<DocumentaryControlAttempt> {
    const attempt = await invokeOneShot({
        route,
        dependencies,
        instructions: documentaryExaminationInstructions(),
        prompt: JSON.stringify(input),
        retry: examinationRetry(input, previousDiagnostic),
        schema: documentaryExaminationSchema,
        schemaName: "documentary_control",
    });
    if (attempt.status === "failed") return attempt;
    const { value: reply, assistantOutput, ...receipt } = attempt;
    const result = documentaryControlFromReply(input.contributions, reply);
    if ("issue" in result)
        return {
            ...receipt,
            status: "failed",
            errorCode: "invalid_output",
            retryable: false,
            outputDiagnostic: {
                ...rejectedOutputDiagnostic(
                    result.issue.code,
                    assistantOutput,
                    "stop",
                ),
                explanation: result.issue.explanation,
            },
        };
    return { ...receipt, status: "succeeded", output: result.control };
}
