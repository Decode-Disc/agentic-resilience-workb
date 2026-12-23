import { type Infer, v } from "convex/values";

const noEvent = v.object({ kind: v.literal("none") });
const analystEvent = v.object({
    kind: v.literal("analyst"),
    excerpt: v.string(),
});
const openFramingActivity = v.object({
    kind: v.literal("open"),
    activityExcerpt: v.optional(v.string()),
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
/** Stored per-question conditions: an analyst excerpt or adopted references. */
const supportedProvisionalOpenEvent = openFramingActivity.extend({
    conditions: v.optional(
        v.array(
            v.object({
                questionId: v.string(),
                hypothesis: v.string(),
                basis: v.union(analystEvent, adoptedDocumentaryBasis),
            }),
        ),
    ),
});
export const unresolvedEventInput = v.object({
    kind: v.literal("unresolved_event"),
    activityExcerpt: v.optional(v.string()),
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
    unresolvedEventInput.pick("kind"),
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
const uncertainOpenEvent = openFramingActivity.extend({
    activityExcerpt: v.string(),
    eventPhrase: v.string(),
    candidates: v.array(
        v.object({
            id: v.string(),
            label: v.string(),
            references: v.array(v.string()),
            questionIds: v.array(v.string()),
        }),
    ),
});
/** Stored revision union: per-question conditions or named candidates. */
export const framingEventBasis = v.union(
    unresolvedEvent,
    uncertainOpenEvent,
    noEvent,
    supportedProvisionalOpenEvent,
    analystEvent.extend({
        messageId: v.id("agentMessageDeliveries"),
        clarifiedRevisionId: v.optional(v.id("framingRevisions")),
    }),
    documentaryPublicEvent,
);

export const framingRevisionResult = v.object({
    revision: v.number(),
});

export const legacyFramingWriteReceipt = framingRevisionResult.extend({
    eventBasis: v.union(
        v.literal("open"),
        v.literal("public"),
        v.literal("analyst"),
        v.literal("none"),
        v.literal("unspecified"),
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
            conditions: v.array(
                v.object({
                    questionId: v.string(),
                    references: v.array(v.string()),
                }),
            ),
        }),
    ),
});

export const framingWriteReceipt = v.object({
    ...legacyFramingWriteReceipt.fields,
    eventBasis: v.union(
        ...legacyFramingWriteReceipt.fields.eventBasis.members,
        v.literal("unresolved_event"),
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

/** Shared initial-write distinction for model projection and business validation. */
export function framingWriteState(
    content:
        | Pick<Infer<typeof framingContentValidator>, "scope">
        | null
        | undefined,
): "initial" | "established" {
    return content?.scope.trim() ? "established" : "initial";
}
