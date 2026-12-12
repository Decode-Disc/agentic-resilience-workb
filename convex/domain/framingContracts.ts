import { type Infer, v } from "convex/values";
import {
    analystEvent,
    noEvent,
    openFramingActivity,
    provisionalOpenEvent,
    publicEvent,
    publicReadEvent,
} from "./framingBasisContracts";

export const framingCitationPolicy = v.object({
    revision: v.number(),
    requireContextRead: v.boolean(),
});
export const DEFAULT_FRAMING_CITATION_POLICY = {
    revision: 0,
    requireContextRead: false,
} as const;

/** Adopted displayed passages cited by a public basis; the only v14 condition basis. */
export const adoptedDocumentaryBasis = v.object({
    kind: v.literal("public"),
    references: v.array(v.string()),
});
const documentaryPublicEvent = adoptedDocumentaryBasis.extend({
    label: v.string(),
});
/** One condition shared by one or more questions of an open v14 program. */
export const attributedOpenCondition = v.object({
    questionIds: v.array(v.string()),
    hypothesis: v.string(),
    basis: adoptedDocumentaryBasis,
});
/**
 * v14 open input: every question is classified once as common or conditional.
 * `commonQuestionIds` and grouped conditions are request-only; the write
 * boundary unfolds them into per-question stored conditions.
 */
export const attributedOpenEventInput = openFramingActivity.extend({
    commonQuestionIds: v.optional(v.array(v.string())),
    conditions: v.optional(v.array(attributedOpenCondition)),
});
/**
 * True when an open request supplies no partition field. Such a payload can
 * only repeat an unchanged saved open program; it never classifies questions.
 */
export function isMinimalAttributedOpenInput(
    basis: Infer<typeof attributedOpenEventInput>,
): boolean {
    return (
        basis.activityExcerpt === undefined &&
        !("candidates" in basis) &&
        !("eventPhrase" in basis) &&
        basis.conditions === undefined &&
        basis.commonQuestionIds === undefined
    );
}
/** v10-v13 per-question conditions: an analyst excerpt or adopted references. */
const documentaryOpenEvent = openFramingActivity.extend({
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
export const supportedProvisionalOpenEvent = v.union(
    provisionalOpenEvent,
    documentaryOpenEvent,
);
export const documentaryFramingEventBasisInput = v.union(
    noEvent,
    documentaryOpenEvent,
    analystEvent,
    documentaryPublicEvent,
);
export const initialDocumentaryFramingEventBasisInput = v.union(
    noEvent,
    documentaryOpenEvent.extend({ activityExcerpt: v.string() }),
    analystEvent,
    documentaryPublicEvent,
);
export const attributedFramingEventBasisInput = v.union(
    noEvent,
    attributedOpenEventInput,
    analystEvent,
    documentaryPublicEvent,
);
export const initialAttributedFramingEventBasisInput = v.union(
    noEvent,
    attributedOpenEventInput.extend({ activityExcerpt: v.string() }),
    analystEvent,
    documentaryPublicEvent,
);

export const uncertainOpenInput = openFramingActivity.extend({
    eventPhrase: v.string(),
    commonQuestionIds: v.array(v.string()),
    candidates: v.array(
        v.object({
            id: v.string(),
            label: v.string(),
            basis: adoptedDocumentaryBasis,
            questionIds: v.array(v.string()),
        }),
    ),
});
export const uncertaintyBasisInput = v.union(
    noEvent,
    uncertainOpenInput,
    openFramingActivity.pick("kind"),
    analystEvent,
    documentaryPublicEvent,
);
export const initialUncertaintyBasisInput = v.union(
    noEvent,
    uncertainOpenInput.extend({ activityExcerpt: v.string() }),
    analystEvent,
    documentaryPublicEvent,
);
/** Request union: every accepted historical input shape plus the v14 grouped contract. */
export const framingEventBasisInput = v.union(
    uncertainOpenInput,
    noEvent,
    attributedOpenEventInput,
    supportedProvisionalOpenEvent,
    analystEvent,
    publicEvent,
    publicReadEvent,
    documentaryPublicEvent,
);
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
export const unresolvedBasisInput = v.union(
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
export const uncertainOpenEvent = openFramingActivity.extend({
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
/** Stored revision union: per-question conditions or named candidates; grouped v14 input is never persisted. */
export const framingEventBasis = v.union(
    unresolvedEvent,
    uncertainOpenEvent,
    noEvent,
    supportedProvisionalOpenEvent,
    analystEvent.extend({
        messageId: v.id("agentMessageDeliveries"),
        clarifiedRevisionId: v.optional(v.id("framingRevisions")),
    }),
    publicEvent,
    publicReadEvent,
    documentaryPublicEvent,
);

const savedCitationReference = v.union(
    v.string(),
    v.object({
        lookupRequestId: v.id("agentOperationRequests"),
        index: v.number(),
    }),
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
            event: v.array(savedCitationReference),
            candidates: v.array(
                v.object({
                    candidateId: v.string(),
                    references: v.array(v.string()),
                }),
            ),
        }),
        v.object({
            event: v.array(savedCitationReference),
            conditions: v.array(
                v.object({
                    questionId: v.string(),
                    references: v.array(savedCitationReference),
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

export const legacyFramingQuestionValidator = v.object({
    id: v.string(),
    text: v.string(),
    rationale: v.string(),
    shortLabel: v.string(),
});
export const legacyFramingContentValidator = v.object({
    scope: v.string(),
    questions: v.array(legacyFramingQuestionValidator),
});

export const framingQuestionValidator = legacyFramingQuestionValidator.extend({
    candidateIds: v.optional(v.array(v.string())),
});
export const framingContentValidator = v.object({
    ...legacyFramingContentValidator.fields,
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
