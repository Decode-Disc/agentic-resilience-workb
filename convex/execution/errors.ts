import { sha256Hex } from "@convex/domain/hashing";
import { MAX_VALIDATION_FEEDBACK_ISSUES } from "@convex/resourcePolicy";
import type { Infer } from "convex/values";
import { ConvexError } from "convex/values";
import { validate } from "convex-helpers/validators";
import type { commonRefusals } from "./commonRefusals";
import {
    boundedOperationIssues,
    type dispatchFailureValidator,
    type protectedDiagnosticValidator,
    validationFeedbackValidator,
} from "./operationContracts";
import type { RefusalCatalogCode } from "./refusalCatalog";
import type { CatalogRefusalCode, ExecutionErrorCode } from "./refusalCodes";

type Diagnostic = Infer<typeof protectedDiagnosticValidator>;

/** Retain a bounded cause without copying credentials or arbitrary exception objects. */
export function protectedDiagnostic(
    error: unknown,
    phase: Diagnostic["phase"],
): Diagnostic {
    const name =
        typeof error === "object" &&
        error !== null &&
        "name" in error &&
        typeof error.name === "string"
            ? error.name
            : "UnknownError";
    const message =
        typeof error === "object" &&
        error !== null &&
        "message" in error &&
        typeof error.message === "string"
            ? error.message
            : "Non-Error exception";
    const redact = (value: string, limit: number) =>
        value
            .replace(/\bBearer\s+[^\s;,]+/gi, "Bearer [redacted]")
            .replace(/\b(?:sk|pk)-[a-z0-9_-]+/gi, "[redacted]")
            .replace(
                /(["']?(?:api[_-]?key|token|secret|password|authorization)["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s;,]+)/gi,
                "$1[redacted]",
            )
            .replace(/https?:\/\/[^\s]+/gi, "[url redacted]")
            .slice(0, limit);
    return {
        phase,
        name: redact(name, 80),
        message: redact(message, 512),
        causeHash: sha256Hex(`${name}\n${message}`),
    };
}

export function executionError(
    code: ExecutionErrorCode,
    issues?: { path: string; expected: string }[],
) {
    return new ConvexError({ code, ...(issues ? { issues } : {}) });
}

/** Rethrows a failure code already persisted in a Convex record, validator return, or caught ConvexError. */
export function persistedExecutionError(
    code: string | undefined,
    fallback: ExecutionErrorCode,
    issues?: { path: string; expected: string }[],
) {
    return new ConvexError({
        code: code && code.length > 0 ? code : fallback,
        ...(issues ? { issues } : {}),
    });
}

/** Marks a deterministic pin refusal or revalidation mismatch so pre-callback settlement keeps its code without an incident diagnostic. */
export function operationPinRefusalError(code: CatalogRefusalCode) {
    return new ConvexError({
        code,
        pinRefusal: true,
    });
}

function convexErrorData(error: unknown): Record<string, unknown> | undefined {
    if (
        !(error instanceof ConvexError) ||
        typeof error.data !== "object" ||
        !error.data
    )
        return undefined;
    return error.data;
}

function operationPinRefusalCode(error: unknown): string | undefined {
    const data = convexErrorData(error);
    if (data?.pinRefusal !== true) return undefined;
    return typeof data.code === "string" ? data.code : undefined;
}

export function executionFailureCode(error: unknown): string | undefined {
    const data = convexErrorData(error);
    if (!data || !("code" in data)) return undefined;
    return typeof data.code === "string" ? data.code : undefined;
}

/** Only domain-authored field guidance crosses the model boundary; exception text stays protected. */
export function executionFailureIssues(error: unknown) {
    if (
        !(error instanceof ConvexError) ||
        !error.data ||
        typeof error.data !== "object" ||
        !("issues" in error.data) ||
        !Array.isArray(error.data.issues)
    )
        return undefined;
    const issues = [];
    for (const issue of error.data.issues) {
        if (!validate(validationFeedbackValidator, issue)) continue;
        issues.push({
            path: issue.path.slice(0, 256),
            expected: issue.expected.slice(0, 1024),
        });
        if (issues.length === MAX_VALIDATION_FEEDBACK_ISSUES) break;
    }
    return issues.length ? issues : undefined;
}

type Feedback = Infer<typeof validationFeedbackValidator>;

export function refusalIssues(outcome: {
    issues?: Feedback[];
    validation?: Feedback;
}) {
    return outcome.issues ?? (outcome.validation ? [outcome.validation] : []);
}

export function buildOperationRefusal<K extends "refused" | "unavailable">(
    kind: K,
    code: CatalogRefusalCode,
    issues?: Feedback[],
) {
    return {
        kind,
        code,
        ...(issues?.length
            ? { issues: boundedOperationIssues(issues, code) }
            : {}),
    };
}

export const AUTHORITY_FAILURE_CODES: readonly RefusalCatalogCode<
    typeof commonRefusals
>[] = [
    "not_authorized",
    "stale_execution",
    "stale_instructions",
    "active_turn_required",
    "execution_deadline",
    "execution_not_running",
    "execution_interrupted",
    "mission_cancelled",
    "mission_completed",
    "mission_blocked",
    "operation_outcome_unknown",
];

const AUTHORITY_FAILURES: ReadonlySet<string> = new Set(
    AUTHORITY_FAILURE_CODES,
);

/** An exception after an effectful callback starts cannot establish that nothing happened. */
export function classifyDispatchFailure(
    error: unknown,
    phase: "before_callback" | "read_callback" | "effect_callback",
): Infer<typeof dispatchFailureValidator> {
    if (phase === "before_callback") {
        const pinCode = operationPinRefusalCode(error);
        if (pinCode) return { category: "authority", code: pinCode };
    }
    const code = executionFailureCode(error);
    if (code && AUTHORITY_FAILURES.has(code))
        return { category: "authority", code };
    const diagnostic = protectedDiagnostic(error, phase);
    return phase === "effect_callback"
        ? {
              category: "uncertain_effect",
              code: "operation_outcome_unknown",
              diagnostic,
          }
        : {
              category: "incident",
              code: "operation_execution_failed",
              diagnostic,
          };
}
