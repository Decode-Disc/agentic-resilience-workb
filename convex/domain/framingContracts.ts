import { type Infer, v } from "convex/values";

const noEvent = v.object({ kind: v.literal("none") });
const analystEvent = v.object({
    kind: v.literal("analyst"),
    excerpt: v.string(),
});
export const framingCitationPolicy = v.object({
    revision: v.number(),
    requireContextRead: v.boolean(),
});
export const DEFAULT_FRAMING_CITATION_POLICY = {
    revision: 0,
    requireContextRead: false,
} as const;

/** Adopted displayed passages cited by a public basis or a candidate event. */
const adoptedDocumentaryBasis = v.object({
    kind: v.literal("public"),
    references: v.array(v.string()),
});
const documentaryPublicEvent = adoptedDocumentaryBasis.extend({
    label: v.string(),
});
export const unresolvedEventInput = v.object({
    kind: v.literal("unresolved_event"),
    activityExcerpt: v.string(),
    eventPhrase: v.string(),
    candidates: v.array(
        v.object({
            id: v.string(),
            label: v.string(),
            basis: adoptedDocumentaryBasis,
        }),
    ),
});
export const framingEventBasisInput = v.union(
    noEvent,
    analystEvent,
    documentaryPublicEvent,
    unresolvedEventInput,
    // Keeps the event of the current revision while the scope is unchanged.
    v.object({ kind: v.literal("saved") }),
);
const unresolvedEvent = v.object({
    kind: v.literal("unresolved_event"),
    eventPhrase: v.string(),
    activityExcerpt: v.string(),
    candidates: v.array(
        v.object({
            id: v.string(),
            label: v.string(),
            references: v.array(v.string()),
        }),
    ),
});
/** Stored revision union: an identified event, none, or an unresolved event with named candidates. */
export const framingEventBasis = v.union(
    unresolvedEvent,
    noEvent,
    analystEvent.extend({
        messageId: v.id("agentMessageDeliveries"),
        clarifiedRevisionId: v.optional(v.id("framingRevisions")),
    }),
    documentaryPublicEvent,
);

export const framingRevisionResult = v.object({
    revision: v.number(),
});

/** Search results with no known publication date that nobody opened, as observed by a save. */
export const undatedResultsNotOpened = v.object({
    total: v.number(),
    results: v.array(
        v.object({ reference: v.optional(v.string()), title: v.string() }),
    ),
    /** References of this save's set-aside entries that name one of these pages. */
    setAsideReferences: v.array(v.string()),
});

export const framingWriteReceipt = framingRevisionResult.extend({
    undatedResultsNotOpened: v.optional(undatedResultsNotOpened),
    eventBasis: v.union(
        v.literal("public"),
        v.literal("analyst"),
        v.literal("none"),
        v.literal("unspecified"),
        v.literal("unresolved_event"),
    ),
    publicCitations: v.union(
        v.object({
            event: v.array(v.string()),
            candidates: v.array(
                v.object({
                    candidateId: v.string(),
                    references: v.array(v.string()),
                }),
            ),
        }),
        v.object({
            event: v.array(v.string()),
            // Always empty: the shape every receipt without candidates carries.
            conditions: v.array(
                v.object({
                    questionId: v.string(),
                    references: v.array(v.string()),
                }),
            ),
        }),
    ),
});

export const FRAMING_RECEIPT_OPERATION_VERSION = 3;

const framingQuestionValidator = v.object({
    id: v.string(),
    text: v.string(),
    rationale: v.string(),
    shortLabel: v.string(),
    candidateIds: v.optional(v.array(v.string())),
});
export const framingContentValidator = v.object({
    scope: v.string(),
    questions: v.array(framingQuestionValidator),
});

/** Structural program prerequisite shared by initial completion and analyst Start. */
export function hasFramingProgram(
    content: Infer<typeof framingContentValidator> | null | undefined,
): boolean {
    return Boolean(content?.scope.trim() && content.questions.length);
}

/** Whether a program has been written; the first acknowledgement runs only before one. */
export function framingWriteState(
    content:
        | Pick<Infer<typeof framingContentValidator>, "scope">
        | null
        | undefined,
): "initial" | "established" {
    return content?.scope.trim() ? "established" : "initial";
}
