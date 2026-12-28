import type { QueryCtx } from "@convex/_generated/server";
import { researchStateValidator } from "@convex/domain/researchStateContracts";
import {
    executionStatusValidator,
    researchRunLifecycleValidator,
} from "@convex/domain/validators";
import {
    MAX_OPERATION_RESULT_BYTES,
    MAX_VALIDATION_FEEDBACK_FIELD_CHARS,
    MAX_VALIDATION_FEEDBACK_ISSUES,
} from "@convex/resourcePolicy";
import type { Validator } from "convex/values";
import { type Infer, v } from "convex/values";
import { type ValidationError, validate } from "convex-helpers/validators";

/** Shared observations cannot depend on a particular agent's business result schema. */
export const advisoryValidator = v.object({
    code: v.string(),
    factsJson: v.string(),
});
export type OperationAdvisory = Infer<typeof advisoryValidator>;

export const commonOperationSuccessValidator = v.object({
    advisories: v.optional(v.array(advisoryValidator)),
    progressKeys: v.optional(v.array(v.string())),
    kind: v.literal("success"),
    valueJson: v.string(),
});

const historyFrontierValidator = v.union(
    v.object({ source: v.literal("mission"), sequence: v.number() }),
    v.object({
        source: v.literal("conversation"),
        throughCreationTime: v.number(),
        throughMessageId: v.union(v.id("agentMessageDeliveries"), v.null()),
        publicationRevision: v.number(),
    }),
);

export const historyPositionValidator = v.union(
    v.object({
        source: v.literal("mission"),
        sequence: v.number(),
        offset: v.number(),
    }),
    v.object({
        source: v.literal("conversation"),
        cursor: v.union(v.string(), v.null()),
        offset: v.number(),
    }),
);

/** Private evidence of exactly which immutable fragments an authorized read exposed. */
export const historyReadReceiptValidator = v.object({
    version: v.literal(1),
    source: v.union(v.literal("conversation"), v.literal("mission")),
    runId: v.id("researchRuns"),
    missionId: v.id("agentMissions"),
    generation: v.number(),
    instructionVersion: v.optional(v.number()),
    frontier: historyFrontierValidator,
    fragmentIds: v.array(v.string()),
    restorable: v.optional(v.boolean()),
    next: v.union(historyPositionValidator, v.null()),
});

export type HistoryReadReceipt = Infer<typeof historyReadReceiptValidator>;

export const historyReadPinValidator = v.object({
    kind: v.literal("history_read"),
    reference: v.optional(v.id("agentExecutionEvents")),
    source: v.union(v.literal("conversation"), v.literal("mission")),
    frontier: v.optional(historyFrontierValidator),
});

const fragmentFields = {
    offset: v.number(),
    totalCharacters: v.number(),
    content: v.string(),
};
const missionHistoryEntryValidator = v.object({
    sequence: v.number(),
    ...fragmentFields,
});
export const conversationHistoryEntryValidator = v.object({
    receivedAt: v.optional(v.string()),
    messageId: v.id("agentMessageDeliveries"),
    turnId: v.optional(v.id("agentConversationTurns")),
    role: v.union(v.literal("user"), v.literal("assistant")),
    ...fragmentFields,
});
export const historyPageValidator = v.object({
    entries: v.array(
        v.union(
            missionHistoryEntryValidator,
            conversationHistoryEntryValidator,
        ),
    ),
    continueCursor: v.union(v.string(), v.null()),
});

/** Administration-only cause, excluded from model and analyst projections. */
export const protectedDiagnosticValidator = v.object({
    phase: v.union(
        v.literal("before_callback"),
        v.literal("read_callback"),
        v.literal("effect_callback"),
        v.literal("validate_outcome"),
        v.literal("reduce_progress"),
        v.literal("provider_transport"),
    ),
    name: v.string(),
    message: v.string(),
    causeHash: v.string(),
});

export const dispatchFailureValidator = v.object({
    category: v.union(
        v.literal("authority"),
        v.literal("incident"),
        v.literal("uncertain_effect"),
    ),
    code: v.string(),
    diagnostic: v.optional(protectedDiagnosticValidator),
});

/** Bounded immutable journal content; absent historical detail is never reconstructed. */
export const retainedPayloadValidator = v.object({
    version: v.literal(1),
    state: v.union(v.literal("complete"), v.literal("incomplete")),
    json: v.optional(v.string()),
    textId: v.optional(v.id("retainedTexts")),
    contentHash: v.optional(v.string()),
    sizeBytes: v.number(),
    code: v.optional(v.string()),
});

/** Only the shared history declarations may issue private read receipts. */
export function historySourceFor(
    kind: string,
): "conversation" | "mission" | undefined {
    return kind === "consult_conversation"
        ? "conversation"
        : kind === "consult_mission_state"
          ? "mission"
          : undefined;
}

/** Consultation audit entries cannot manufacture new retained source material. */
export function isCommonConsultation(kind: string): boolean {
    return kind === "consult_run_state" || historySourceFor(kind) !== undefined;
}

export const validationFeedbackValidator = v.object({
    path: v.string(),
    expected: v.string(),
});
type ValidationFeedback = Infer<typeof validationFeedbackValidator>;

export function repairDiagnostic(issue: ValidationFeedback): string {
    return `Repair ${issue.path}: ${issue.expected}`;
}

/** Admit the longest repair prefix that fits both the structured and text copies on the native wire. */
export function boundedOperationIssues(
    issues: readonly ValidationFeedback[],
    code: string,
) {
    const encoder = new TextEncoder();
    const jsonBytes = (value: unknown) =>
        encoder.encode(JSON.stringify(value)).length;
    let bytes = jsonBytes({
        kind: "unavailable",
        code,
        issues: [],
        diagnostic: "",
    });
    const admitted = [];
    for (const issue of issues) {
        // The diagnostic string already owns its quotation marks. Later repairs add a comma and an escaped newline.
        bytes +=
            jsonBytes(issue) +
            jsonBytes(repairDiagnostic(issue)) -
            2 +
            (admitted.length ? 3 : 0);
        if (
            bytes > MAX_OPERATION_RESULT_BYTES ||
            admitted.length >= MAX_VALIDATION_FEEDBACK_ISSUES
        )
            break;
        admitted.push(issue);
    }
    return admitted;
}
export const completionFeedbackValidator = v.object({
    fingerprint: v.optional(v.string()),
    code: v.string(),
    issues: v.array(validationFeedbackValidator),
});

/** Only the invocation record needs the key used to recognize an already-reviewed chronology. */
export function visibleCompletionFeedback({
    code,
    issues,
}: Infer<typeof completionFeedbackValidator>) {
    return { code, issues };
}

const runStateBaseValidator = v.object({
    lifecycleState: researchRunLifecycleValidator,
    executionStatus: executionStatusValidator,
    executionGeneration: v.number(),
});
export const runStateResultValidator = runStateBaseValidator.extend({
    research: researchStateValidator,
});
type FeedbackSchema = Validator<unknown, "required" | "optional", string>;
type FeedbackFailure = { path: string; expected: string; depth: number };

function joinFeedbackPath(prefix: string, key: string) {
    return prefix ? `${prefix}.${key}` : key;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return false;
    const prototype = Object.getPrototypeOf(value);
    return (
        prototype === null ||
        prototype === Object.prototype ||
        prototype?.constructor?.name === "Object"
    );
}

function describeSchema(validator: FeedbackSchema): string {
    if (validator.kind === "id" && "tableName" in validator)
        return `Id<${validator.tableName}>`;
    if (validator.kind === "union" && "members" in validator)
        return [
            ...new Set(
                (validator.members as FeedbackSchema[]).map(describeSchema),
            ),
        ].join(" | ");
    if (validator.kind === "literal" && "value" in validator)
        return String(validator.value);
    return validator.kind === "float64"
        ? "number"
        : validator.kind === "record"
          ? "object"
          : validator.kind;
}

function matchesDiscriminatorLiterals(
    member: FeedbackSchema,
    value: Record<string, unknown>,
): boolean {
    if (member.kind !== "object" || !("fields" in member)) return false;
    const fields = member.fields as Record<string, FeedbackSchema>;
    let hasDiscriminator = false;
    for (const [key, field] of Object.entries(fields)) {
        if (field.kind === "literal" && "value" in field) {
            hasDiscriminator = true;
            if (value[key] !== field.value) return false;
        }
    }
    return hasDiscriminator;
}

/** An object of the submitted value, outermost first, with the fields it accepts. */
type EnclosingObject = {
    path: string;
    fields: Record<string, FeedbackSchema>;
};

/** What to do with a field its object does not accept: the level that declares it, when one is near. */
function misplacedField(key: string, levels: EnclosingObject[]): string {
    const declares = (fields: Record<string, FeedbackSchema>) =>
        Object.getOwnPropertyDescriptor(fields, key) !== undefined;
    const outer = levels
        .slice(0, -1)
        .reverse()
        .find(({ fields }) => declares(fields));
    const current = levels.at(-1);
    const child = Object.entries(current?.fields ?? {}).find(
        ([, field]) =>
            field.kind === "object" &&
            "fields" in field &&
            declares(field.fields as Record<string, FeedbackSchema>),
    );
    const owner =
        outer?.path ??
        (current && child
            ? joinFeedbackPath(current.path, child[0])
            : undefined);
    return owner === undefined
        ? "nothing"
        : `nothing here; it belongs at ${joinFeedbackPath(owner, key)}`;
}

function expectsStructure(validator: FeedbackSchema): boolean {
    return validator.kind === "union" && "members" in validator
        ? (validator.members as FeedbackSchema[]).some(expectsStructure)
        : ["array", "object", "record"].includes(validator.kind);
}

/** Characters quoted on each side of the place where submitted JSON text breaks. */
const JSON_BREAK_CONTEXT_CHARACTERS = 40;

/** Why text arrived where a list or object is expected. A malformed value reaches us as its unparsed text. */
function jsonTextProblem(text: string): string {
    try {
        JSON.parse(text);
        return "; send the value itself, not JSON text";
    } catch (error) {
        const position = /position (\d+)/.exec(String(error))?.[1];
        const at = position === undefined ? text.length : Number(position);
        const near = text.slice(
            Math.max(0, at - JSON_BREAK_CONTEXT_CHARACTERS),
            at + JSON_BREAK_CONTEXT_CHARACTERS,
        );
        return ` that is not valid JSON; check brackets, braces and quotes at character ${at}, near: ${near}`;
    }
}

function* feedbackFailures(
    validator: FeedbackSchema,
    value: unknown,
    path: string,
    depth: number,
    db?: QueryCtx["db"],
    enclosing: EnclosingObject[] = [],
): Generator<FeedbackFailure> {
    const valid: boolean = validate(validator, value, { db });
    if (valid) return;
    if (validator.kind === "union" && "members" in validator) {
        const members = validator.members as FeedbackSchema[];
        const candidates = isPlainObject(value)
            ? members.filter((member) =>
                  matchesDiscriminatorLiterals(member, value),
              )
            : [];
        if (candidates.length === 1 && candidates[0]) {
            yield* feedbackFailures(
                candidates[0],
                value,
                path,
                depth,
                db,
                enclosing,
            );
            return;
        }
        // Alternatives describe competing repairs. Only report the best matching branch.
        const firstFailures = (candidates.length ? candidates : members)
            .flatMap((member) => {
                const first = feedbackFailures(
                    member,
                    value,
                    path,
                    depth,
                    db,
                    enclosing,
                ).next();
                return first.done ? [] : [{ member, failure: first.value }];
            })
            .sort((left, right) => right.failure.depth - left.failure.depth);
        const best = firstFailures[0];
        if (best) {
            const expected = [
                ...new Set(
                    firstFailures
                        .filter(
                            (entry) =>
                                entry.failure.path === best.failure.path &&
                                entry.failure.depth === best.failure.depth,
                        )
                        .map((entry) => entry.failure.expected),
                ),
            ].join(" | ");
            const branch = feedbackFailures(
                best.member,
                value,
                path,
                depth,
                db,
                enclosing,
            );
            branch.next();
            yield { ...best.failure, expected };
            if (candidates.length || firstFailures.length === 1) yield* branch;
            return;
        }
    }
    if (
        validator.kind === "object" &&
        "fields" in validator &&
        isPlainObject(value)
    ) {
        const fields = validator.fields as Record<string, FeedbackSchema>;
        const levels = [...enclosing, { path, fields }];
        for (const [key, child] of Object.entries(fields))
            yield* feedbackFailures(
                child,
                value[key],
                joinFeedbackPath(path, key),
                depth + 1,
                db,
                levels,
            );
        for (const key of Object.keys(value))
            if (
                !Object.getOwnPropertyDescriptor(fields, key) &&
                value[key] !== undefined
            )
                yield {
                    path: joinFeedbackPath(path, key),
                    expected: misplacedField(key, levels),
                    depth: depth + 1,
                };
        return;
    }
    if (
        validator.kind === "array" &&
        "element" in validator &&
        Array.isArray(value)
    ) {
        for (const [index, item] of (value as unknown[]).entries())
            yield* feedbackFailures(
                validator.element as FeedbackSchema,
                item,
                `${path}[${index}]`,
                depth + 1,
                db,
                enclosing,
            );
        return;
    }
    if (
        validator.kind === "record" &&
        "key" in validator &&
        "value" in validator &&
        isPlainObject(value)
    ) {
        for (const [key, item] of Object.entries(value)) {
            if (item === undefined) continue;
            const entryPath = joinFeedbackPath(path, key);
            yield* feedbackFailures(
                validator.key as FeedbackSchema,
                key,
                entryPath,
                depth + 1,
                db,
            );
            yield* feedbackFailures(
                validator.value as FeedbackSchema,
                item,
                entryPath,
                depth + 1,
                db,
            );
        }
        return;
    }
    const expected = describeSchema(validator);
    yield {
        path,
        expected:
            typeof value === "string" && expectsStructure(validator)
                ? `${expected}, but received text${jsonTextProblem(value)}`
                : expected,
        depth,
    };
}

/** Error paths locate the canonical type; received prototype names are not expected types. */
export function operationInputFeedback(
    schema: FeedbackSchema,
    error: ValidationError,
    value?: unknown,
    db?: QueryCtx["db"],
): Infer<typeof validationFeedbackValidator>[] {
    if (value !== undefined) {
        const issues = [];
        for (const failure of feedbackFailures(schema, value, "", 0, db)) {
            issues.push({
                path: failure.path.slice(
                    0,
                    MAX_VALIDATION_FEEDBACK_FIELD_CHARS,
                ),
                expected: failure.expected.slice(
                    0,
                    MAX_VALIDATION_FEEDBACK_FIELD_CHARS,
                ),
            });
            if (issues.length === MAX_VALIDATION_FEEDBACK_ISSUES) break;
        }
        if (issues.length)
            return boundedOperationIssues(issues, "invalid_operation_input");
    }
    const path = error.path ?? "";
    const parts = path
        .replace(/\[(\d+)\]/g, ".$1")
        .split(".")
        .filter(Boolean);
    const locate = (
        validator: FeedbackSchema,
        remaining: string[],
    ): FeedbackSchema[] => {
        if (!remaining.length) return [validator];
        if (validator.kind === "union" && "members" in validator)
            return (validator.members as FeedbackSchema[]).flatMap((member) =>
                locate(member, remaining),
            );
        const [head, ...tail] = remaining;
        if (validator.kind === "object" && "fields" in validator && head) {
            const child = (validator.fields as Record<string, FeedbackSchema>)[
                head
            ];
            return child ? locate(child, tail) : [];
        }
        if (
            validator.kind === "array" &&
            "element" in validator &&
            head &&
            /^\d+$/.test(head)
        )
            return locate(validator.element as FeedbackSchema, tail);
        if (validator.kind === "record" && "value" in validator)
            return locate(validator.value as FeedbackSchema, tail);
        return [];
    };
    const expected =
        [...new Set(locate(schema, parts).map(describeSchema))].join(" | ") ||
        String(error.expected);
    return [
        {
            path: path.slice(0, MAX_VALIDATION_FEEDBACK_FIELD_CHARS),
            expected: expected.slice(0, MAX_VALIDATION_FEEDBACK_FIELD_CHARS),
        },
    ];
}

export const operationRequestStatusValidator = v.union(
    v.literal("pending"),
    v.literal("running"),
    v.literal("waiting"),
    v.literal("observed"),
    v.literal("unknown"),
    v.literal("completed"),
);
