import { AssertionError } from "node:assert";
import type { FunctionReturnType } from "convex/server";
import type { internal } from "../../../convex/_generated/api.js";
export type Snapshot = FunctionReturnType<
    typeof internal.execution.fixtures.inspectWorkbench
>;
export type Diagnostic = {
    step: string;
    category: string;
    code?: string;
    expectation?: string;
    cause?: string;
};

export type QualificationFailureCode =
    | "qualification_failed"
    | "model_unavailable"
    | "interrupted"
    | "sources_material_unavailable"
    | "start_handoff_mismatch"
    | `configuration_${"missing" | "invalid"}:${string}`
    | `step_deadline_exceeded:${string}`
    | `start_refused:${string}`
    | `framing_save_refused:${string}`
    | `message_not_admitted:${string}`
    | `resume_refused:${string}`
    | `stop_refused:${string}`
    | `research_${"failed" | "cancelled"}`
    | `conversation_${"admission_blocked" | "blocked"}:${string}`
    | `sources_blocked:${string}`
    | `fault_unreachable:${string}`;

export class QualificationFailure extends Error {
    readonly code: QualificationFailureCode;

    constructor(code: QualificationFailureCode, options?: ErrorOptions) {
        super(code, options);
        this.code = code;
    }
}

/**
 * Recognizes a read refused by the Convex function time limit, which the HTTP client reports only as message text.
 * The text classifies the failure and is never retained.
 */
export function isConvexFunctionTimeout(error: unknown) {
    const seen = new Set<object>();
    let current = error;
    while (current && typeof current === "object" && !seen.has(current)) {
        seen.add(current);
        if (
            current instanceof Error &&
            current.message.includes("Function execution timed out")
        )
            return true;
        current = "cause" in current ? current.cause : undefined;
    }
    return false;
}

export function qualificationFailureCode(error: unknown) {
    return (
        qualificationDiagnostic("qualification", error).code ??
        "qualification_failed"
    );
}

type SchemaIssue = {
    code?: string;
    path?: PropertyKey[];
    message?: string;
    errors?: SchemaIssue[][];
};

/** Unions report one opaque issue; descend into the branch whose declared version matched. */
function schemaIssueLines(issues: SchemaIssue[], prefix: PropertyKey[] = []) {
    return issues.flatMap((issue): string[] => {
        const path = [...prefix, ...(issue.path ?? [])];
        if (issue.code === "invalid_union" && issue.errors?.length) {
            const branch =
                issue.errors.find(
                    (candidate) =>
                        !candidate.some(
                            (inner) =>
                                inner.path?.length === 1 &&
                                inner.path[0] === "version",
                        ),
                ) ??
                [...issue.errors].sort((a, b) => a.length - b.length)[0] ??
                [];
            return schemaIssueLines(branch, path);
        }
        return [
            `${path.length ? path.map(String).join(".") : "manifest"}: ${issue.message}`,
        ];
    });
}

/**
 * Explains an operator-correctable failure for terminal output and retained failure evidence. Manifest schema issues and
 * messages authored in runner assertions are code-owned; backend exception text and generated
 * assertion messages, which can embed arbitrary values, are never returned.
 */
export function qualificationFailureCause(error: unknown): string | undefined {
    const seen = new Set<object>();
    let current = error;
    while (current && typeof current === "object" && !seen.has(current)) {
        seen.add(current);
        if (
            current instanceof Error &&
            current.name === "ZodError" &&
            "issues" in current &&
            Array.isArray(current.issues)
        ) {
            const issues = [
                ...new Set(schemaIssueLines(current.issues as SchemaIssue[])),
            ];
            return `Manifest validation failed: ${issues.slice(0, 12).join("; ")}${issues.length > 12 ? `; ${issues.length - 12} more` : ""}`;
        }
        if (
            (current instanceof AssertionError && !current.generatedMessage) ||
            (current instanceof Error && current.name === "LocalRuntimeError")
        )
            return current.message;
        current = "cause" in current ? current.cause : undefined;
    }
    return undefined;
}

/**
 * Retains actionable classifications and code-owned causes without persisting arbitrary exception text
 * or credentials.
 */
export function qualificationDiagnostic(
    step: string,
    error: unknown,
    expectation?: string,
): Diagnostic {
    const known = new Set([
        "model_unavailable",
        "model_not_compatible",
        "qualification_budget_exhausted",
        "qualification_prerequisite_unfunded",
        "campaign_authorization_conflict",
        "campaign_closed_or_expired",
        "campaign_lot_pending",
        "campaign_objective_satisfied",
        "campaign_attempts_exhausted",
        "evaluation_dossier_not_authorized",
        "missing_configuration",
        "paid_work_disabled",
        "ENOSPC",
        "EACCES",
        "ENOENT",
        "ECONNRESET",
        "ECONNREFUSED",
        "ETIMEDOUT",
        "ERR_ASSERTION",
    ]);
    const seen = new Set<object>();
    let current = error;
    let code: string | undefined;
    let timeout = false;
    while (current && typeof current === "object" && !seen.has(current)) {
        seen.add(current);
        timeout ||= current instanceof Error && current.name === "TimeoutError";
        const domainData =
            "data" in current &&
            typeof current.data === "object" &&
            current.data
                ? current.data
                : null;
        const typedCode =
            domainData &&
            "code" in domainData &&
            typeof domainData.code === "string" &&
            known.has(domainData.code)
                ? domainData.code
                : undefined;
        code =
            (current instanceof QualificationFailure
                ? current.code
                : undefined) ??
            typedCode ??
            ("code" in current &&
            typeof current.code === "string" &&
            known.has(current.code)
                ? current.code
                : undefined);
        if (code) break;
        current = "cause" in current ? current.cause : undefined;
    }
    const cause = qualificationFailureCause(error);
    return {
        step,
        category:
            code === "ERR_ASSERTION"
                ? "assertion_failed"
                : timeout || isConvexFunctionTimeout(error)
                  ? "timeout"
                  : "operation_failed",
        ...(code ? { code } : {}),
        ...(expectation ? { expectation } : {}),
        ...(cause ? { cause } : {}),
    };
}

type CleanupActions = {
    disableRelay(): void | Promise<void>;
    captureFinal(): void | Promise<void>;
    closeContext(): void | Promise<void>;
    releasePublication?(): void | Promise<void>;
    closeBrowser(): void | Promise<void>;
    closeRelay(): void | Promise<void>;
    restoreFlags: Array<{ name: string; restore(): void | Promise<void> }>;
};
/** Every revocation is attempted even if evidence storage or a preceding cleanup operation fails. */
export async function cleanupQualification(actions: CleanupActions) {
    const diagnostics: Diagnostic[] = [];
    const attempt = async (
        step: string,
        operation: () => void | Promise<void>,
    ) => {
        try {
            await operation();
        } catch (error) {
            diagnostics.push(qualificationDiagnostic(step, error));
        }
    };
    await attempt("disable-relay", () => actions.disableRelay());
    await attempt("capture-final", () => actions.captureFinal());
    await attempt("close-context", () => actions.closeContext());
    if (actions.releasePublication)
        await attempt("release-publication", () =>
            actions.releasePublication?.(),
        );
    await attempt("close-browser", () => actions.closeBrowser());
    await attempt("close-relay", () => actions.closeRelay());
    for (const flag of actions.restoreFlags)
        await attempt(`restore-${flag.name}`, () => flag.restore());
    return diagnostics;
}

/** Selects only missions admitted for this attempt, regardless of database index ordering. */
export function attemptMissions(
    before: Pick<Snapshot, "missions">,
    after: Pick<Snapshot, "missions">,
) {
    return after.missions.filter(
        (m) => !before.missions.some((old) => old._id === m._id),
    );
}

export function malformedOutcome(evidence: {
    injected: boolean;
    refused: boolean;
    forbiddenEffect: boolean;
    continued: boolean;
}) {
    if (!evidence.injected || !evidence.refused) return "not_proven";
    return !evidence.forbiddenEffect && evidence.continued
        ? "passed"
        : "failed";
}

/** Acceptance requires complete exercised evidence and a resolved task verdict for every mandatory case. */
export function qualificationDecision(
    failure: boolean,
    required: string[],
    results: Array<Record<string, unknown>>,
    accounting = { unknownCharges: 0, reconciled: true },
) {
    if (
        failure ||
        !accounting.reconciled ||
        results.some(
            (r) =>
                r.executionIntegrity === "failed" ||
                r.semanticTask === "failed",
        )
    )
        return "failed";
    if (
        accounting.unknownCharges > 0 ||
        required.some((id) => {
            const result = results.find((r) => r.scenario === id);
            return (
                result?.executionIntegrity !== "passed" ||
                !["passed", "not_required"].includes(
                    String(result.semanticTask),
                )
            );
        })
    )
        return "inconclusive";
    return "passed";
}
