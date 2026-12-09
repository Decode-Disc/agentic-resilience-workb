import type { Doc, Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import { conversationInstructions } from "@convex/execution/conversationCore";
import {
    executionError,
    executionFailureCode,
    executionFailureIssues,
} from "@convex/execution/errors";
import type { Infer } from "convex/values";
import { validate } from "convex-helpers/validators";
import { documentDatesAtUrl, unambiguousDocumentTime } from "./documentDates";
import { provisionalOpenEvent } from "./framingBasisContracts";
import {
    candidateQuestionLabel,
    isCandidateOpenEvent,
    isUnresolvedEvent,
    questionCandidateIds,
    supportsUnresolvedEventContract,
    uncertaintySentence,
} from "./framingCondition";
import type {
    attributedOpenEventInput,
    framingCitationPolicy,
    framingContentValidator,
    framingWriteReceipt,
    supportedProvisionalOpenEvent,
    uncertainOpenInput,
    unresolvedEventInput,
} from "./framingContracts";
import { adoptedDocumentaryBasis, framingWriteState } from "./framingContracts";
import {
    displayedDocumentaryPassage,
    resolveDocumentaryPinCapture,
} from "./savedMaterial";
import { containsDocumentaryReference } from "./savedMaterialOperations";
import { stableStringify } from "./sourcePassages";
import { hasSourcesLibrary } from "./sourcePreparationAuthority";
import {
    findCaptureIndex,
    modelSourceDocumentMetadata,
    storedCaptureDocument,
} from "./sourceRetrievalPolicy";
import {
    framingObservationRefusal,
    observedPublicContext,
    observedPublicRead,
    supportsDirectedFraming,
} from "./workbenchContracts";

/** Public references belong to the saved basis, outside analyst-facing framing text. */
export function framingDocumentaryFieldIssues(
    content: Infer<typeof framingContentValidator>,
) {
    const fields = [
        { path: "content.scope", text: content.scope },
        ...content.questions.flatMap(
            ({ text, shortLabel, rationale }, index) => [
                { path: `content.questions[${index}].text`, text },
                {
                    path: `content.questions[${index}].shortLabel`,
                    text: shortLabel,
                },
                {
                    path: `content.questions[${index}].rationale`,
                    text: rationale,
                },
            ],
        ),
    ];
    return fields
        .filter(({ text }) => containsDocumentaryReference(text))
        .map(({ path }) => ({
            path,
            expected:
                "Keep documentary reference tokens in the structured event or question basis. Use readable wording here.",
        }));
}

type PublicBasis = Extract<
    NonNullable<Doc<"framingRevisions">["eventBasis"]>,
    { kind: "public" }
>;

/** Records the associations themselves, even if a retained passage later becomes unavailable. */
export function savedFramingReceipt(
    revision: Pick<Doc<"framingRevisions">, "eventBasis" | "revision">,
): Infer<typeof framingWriteReceipt> {
    const basis = revision.eventBasis;
    const references = (
        citation:
            | ReadingAssociation
            | Pick<Infer<typeof adoptedDocumentaryBasis>, "references">,
    ) => {
        if ("references" in citation) return [...new Set(citation.references)];
        if ("readIds" in citation) return [...new Set(citation.readIds)];
        return [...new Set(citation.referenceIndexes)].map((index) => ({
            lookupRequestId: citation.lookupRequestId,
            index,
        }));
    };
    if (isCandidateOpenEvent(basis))
        return {
            revision: revision.revision,
            eventBasis: basis.kind,
            publicCitations: {
                event: [],
                candidates: basis.candidates.map((candidate) => ({
                    candidateId: candidate.id,
                    references: candidate.references,
                })),
            },
        };
    return {
        revision: revision.revision,
        eventBasis: basis?.kind ?? "unspecified",
        publicCitations: {
            event: basis?.kind === "public" ? references(basis) : [],
            conditions:
                basis?.kind === "open"
                    ? (basis.conditions ?? []).flatMap(
                          ({ questionId, basis }) =>
                              basis.kind === "public"
                                  ? [
                                        {
                                            questionId,
                                            references: references(basis),
                                        },
                                    ]
                                  : [],
                      )
                    : [],
        },
    };
}

type LegacyPublicBasis = Exclude<PublicBasis, { references: unknown }>;
type ReadingAssociation =
    | Pick<Extract<PublicBasis, { readIds: unknown }>, "readIds">
    | Pick<
          Exclude<LegacyPublicBasis, { readIds: unknown }>,
          "lookupRequestId" | "referenceIndexes"
      >;
type FramingWriteAuthority = {
    current: Doc<"framingRevisions">;
    mission: Doc<"agentMissions">;
    request: Doc<"agentOperationRequests">;
    citationPolicy?: Infer<typeof framingCitationPolicy>;
    messageId: Extract<
        Doc<"agentOperationRequests">["input"],
        { kind: "adjust_framing" }
    >["messageId"];
};

type DisplayedPassage = NonNullable<
    Awaited<ReturnType<typeof displayedDocumentaryPassage>>
>;

function documentaryAssociation(reference: string, passage: DisplayedPassage) {
    const { value, issuer, excerpt, range } = passage;
    const dates = documentDatesAtUrl(value.document.dates, value.canonicalUrl);
    return {
        reference,
        readId: issuer._id,
        sourceId: value.sourceId,
        captureId: value.captureId,
        contentHash: value.contentHash,
        url: value.canonicalUrl,
        publisher: new URL(value.canonicalUrl).hostname,
        excerpt,
        range,
        dates,
        publishedAt: value.document.publishedAt ?? undefined,
        eventAt: dates ? unambiguousDocumentTime(dates.event) : undefined,
    };
}

async function requireFreshDocumentaryReferences(
    ctx: QueryCtx,
    args: FramingWriteAuthority,
    references: string[],
    path: string,
) {
    if (
        !args.citationPolicy ||
        !references.length ||
        references.length !== new Set(references).size
    )
        throw executionError("framing_event_basis_invalid", [
            {
                path,
                expected:
                    "Select distinct displayed references from adopted documentary passages.",
            },
        ]);
    const associations = [];
    const issues = [];
    let code: string | undefined;
    for (const [index, reference] of references.entries()) {
        try {
            const passage = await displayedDocumentaryPassage(ctx, reference);
            const refusal = framingObservationRefusal(passage?.issuer ?? null, {
                ...args.request,
                messageId: args.messageId,
            });
            const pin = passage?.issuer.pin;
            if (
                !passage ||
                refusal ||
                pin?.kind !== "documentary_v1" ||
                (passage.issuer.adoptionGeneration ??
                    passage.issuer.expectedGeneration) !==
                    args.mission.generation ||
                !passage.excerpt.trim()
            )
                throw executionError(
                    refusal === "framing_observation_stale"
                        ? refusal
                        : "framing_public_lookup_invalid",
                    [
                        {
                            path: `${path}[${index}]`,
                            expected:
                                "Use a displayed passage adopted for the current analyst message and instruction.",
                        },
                    ],
                );
            const capture = await resolveDocumentaryPinCapture(ctx, pin.target);
            const document = capture && storedCaptureDocument(capture);
            if (
                capture?.runId !== args.current.runId ||
                capture?.status !== "committed" ||
                capture._id !== passage.value.captureId ||
                capture.sourceId !== passage.value.sourceId ||
                capture.contentHash !== passage.value.contentHash ||
                !document ||
                (stableStringify(modelSourceDocumentMetadata(document)) !==
                    stableStringify(passage.value.document) &&
                    (!capture.document ||
                        stableStringify(
                            modelSourceDocumentMetadata(capture.document),
                        ) !== stableStringify(passage.value.document)))
            )
                throw executionError("framing_public_lookup_invalid", [
                    {
                        path: `${path}[${index}]`,
                        expected:
                            "Use an adopted passage from an available capture of this dossier.",
                    },
                ]);
            if (
                args.citationPolicy?.requireContextRead &&
                passage.issuer.input.kind !== "read_in_context"
            )
                throw executionError("framing_public_context_required", [
                    {
                        path: `${path}[${index}]`,
                        expected:
                            "Read the document with read_in_context and cite the displayed passage reference returned by that reading.",
                    },
                ]);
            associations.push(documentaryAssociation(reference, passage));
        } catch (error) {
            if (
                !supportsUnresolvedEventContract(args.mission.definitionVersion)
            )
                throw error;
            const feedback = executionFailureIssues(error);
            if (!feedback) throw error;
            code ??= executionFailureCode(error);
            issues.push(
                ...feedback.map((issue) => ({
                    ...issue,
                    expected: `${issue.expected} Received ${JSON.stringify(reference)}.`,
                })),
            );
        }
    }
    if (code) throw executionError(code, issues);
    return associations;
}

async function publicBasisReadings(ctx: QueryCtx, basis: ReadingAssociation) {
    if ("readIds" in basis) {
        const requests = await Promise.all(
            basis.readIds.map((id) => ctx.db.get(id)),
        );
        const results = requests.map(observedPublicRead);
        return {
            requests,
            references: results.map((result) =>
                result?.reference
                    ? {
                          ...result.reference,
                          ...(result.replayCorpusHash
                              ? { replayCorpusHash: result.replayCorpusHash }
                              : {}),
                      }
                    : undefined,
            ),
            valid: results.every(Boolean),
        };
    }
    const request = await ctx.db.get(basis.lookupRequestId);
    const result = observedPublicContext(request);
    return {
        requests: [request],
        references: basis.referenceIndexes.map(
            (index) => result?.references[index],
        ),
        valid: !!result,
    };
}

/** Rehydrates exact adopted passages without reacquisition or current-turn authority for historical associations. */
export async function framingPublicReferences(
    ctx: QueryCtx,
    basis: PublicBasis,
) {
    if ("references" in basis) {
        const passages = await Promise.all(
            basis.references.map(async (reference) => {
                const passage = await displayedDocumentaryPassage(
                    ctx,
                    reference,
                );
                return passage
                    ? documentaryAssociation(reference, passage)
                    : null;
            }),
        );
        return passages.filter((passage) => passage !== null);
    }
    const readings = await publicBasisReadings(ctx, basis);
    return readings.references.flatMap((reference) =>
        reference ? [reference] : [],
    );
}

async function requireFreshReadings(
    ctx: QueryCtx,
    args: FramingWriteAuthority,
    basis: ReadingAssociation,
) {
    const { request, messageId } = args;
    const directed = "readIds" in basis;
    const readings = await publicBasisReadings(ctx, basis);
    const authorityRefusal = readings.requests
        .map((reading) =>
            framingObservationRefusal(reading, { ...request, messageId }),
        )
        .find((refusal) => refusal !== undefined);
    if (
        !readings.valid ||
        authorityRefusal ||
        readings.requests.some(
            (reading) =>
                !reading ||
                reading.input.kind !==
                    (directed
                        ? "read_public_context"
                        : "verify_public_context"),
        )
    )
        throw executionError(
            authorityRefusal === "framing_observation_stale"
                ? authorityRefusal
                : "framing_public_lookup_invalid",
            [
                {
                    path: directed
                        ? "eventBasis.readIds"
                        : "eventBasis.lookupRequestId",
                    expected: directed
                        ? "The readIds of adopted read_public_context passages for this active message and instruction authority."
                        : "The requestId of the adopted verify_public_context result for this active message and instruction authority.",
                },
            ],
        );
    const identities = directed ? basis.readIds : basis.referenceIndexes;
    if (
        !identities.length ||
        new Set<string | number>(identities).size !== identities.length ||
        readings.references.some((reference) => !reference?.excerpt.trim()) ||
        (!directed &&
            basis.referenceIndexes.some(
                (index) => !Number.isSafeInteger(index),
            ))
    )
        throw executionError("framing_event_basis_invalid", [
            {
                path: directed
                    ? "eventBasis.readIds"
                    : "eventBasis.referenceIndexes",
                expected:
                    "Select distinct adopted readings with nonblank passages; the reading association must not be empty.",
            },
        ]);
    return readings;
}

/** Fresh associations require the causing message and instruction authority; an unchanged authoritative association can survive a later edit. */
export async function validateFramingPublicBasis(
    ctx: QueryCtx,
    args: FramingWriteAuthority & { basis: PublicBasis; scope: string },
) {
    const { basis, current, scope, mission } = args;
    const inherited =
        current.content.scope === scope &&
        stableStringify(current.eventBasis) === stableStringify(basis);
    if (inherited) return basis;
    if ("references" in basis) {
        const invalidLabel = !basis.label.trim();
        const labelIssue = {
            path: "eventBasis.label",
            expected: "Supply a nonblank event label.",
        };
        if (
            invalidLabel &&
            !supportsUnresolvedEventContract(mission.definitionVersion)
        )
            throw executionError("framing_event_basis_invalid", [labelIssue]);
        let associations: Awaited<
            ReturnType<typeof requireFreshDocumentaryReferences>
        >;
        try {
            associations = await requireFreshDocumentaryReferences(
                ctx,
                args,
                basis.references,
                "eventBasis.references",
            );
        } catch (error) {
            const issues = executionFailureIssues(error);
            if (!invalidLabel || !issues) throw error;
            throw executionError("framing_event_basis_invalid", [
                labelIssue,
                ...issues,
            ]);
        }
        if (invalidLabel)
            throw executionError("framing_event_basis_invalid", [labelIssue]);
        if (
            !associations.some(({ publishedAt, eventAt }) =>
                [publishedAt, eventAt].some(
                    (value) => value !== undefined && Number.isFinite(value),
                ),
            )
        )
            throw executionError("framing_public_reference_undated", [
                {
                    path: "eventBasis.references",
                    expected:
                        "Include an applicable dated passage, or preserve an open event basis.",
                },
            ]);
        return basis;
    }
    if (args.citationPolicy)
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis.references",
                expected:
                    "Use references returned for adopted documentary passages in this turn.",
            },
        ]);
    const directed = "readIds" in basis;
    if (directed && !supportsDirectedFraming(mission.definitionVersion))
        throw framingBasisRefusal(
            `eventBasis`,
            "Supply the observed lookup request and passage indexes.",
        );
    if (!directed && supportsDirectedFraming(mission.definitionVersion))
        throw framingBasisRefusal(
            `eventBasis.readIds`,
            "Supply adopted reading IDs for this event.",
        );
    const readings = await requireFreshReadings(ctx, args, basis);
    if (!basis.label.trim())
        throw framingBasisRefusal(
            `eventBasis.label`,
            "Supply a nonblank event label.",
        );
    const dated = readings.references.some(
        (reference) =>
            reference &&
            [reference.eventAt, reference.publishedAt].some((date) =>
                typeof date === "number"
                    ? Number.isFinite(date)
                    : typeof date === "string" &&
                      Number.isFinite(Date.parse(date)),
            ),
    );
    if (!dated) {
        if (directed)
            throw executionError("framing_public_reference_undated", [
                {
                    path: "eventBasis.readIds",
                    expected:
                        "Include an applicable dated reading, or leave the event open unless the analyst identified it in the active message.",
                },
            ]);
        const result = observedPublicContext(readings.requests[0] ?? null);
        const datedIndexes =
            result?.references.flatMap((reference, index) =>
                reference.excerpt.trim() &&
                (reference.eventAt !== undefined ||
                    reference.publishedAt !== undefined)
                    ? [index]
                    : [],
            ) ?? [];
        throw executionError("framing_public_reference_undated", [
            {
                path: "eventBasis.referenceIndexes",
                expected: datedIndexes.length
                    ? `Keep lookupRequestId ${basis.lookupRequestId}. Include an applicable dated reference from indexes [${datedIndexes.join(", ")}].`
                    : `Lookup ${basis.lookupRequestId} has no dated reading. Leave the event open unless the analyst identified it in the active message.`,
            },
        ]);
    }
    return basis;
}

/** Safe company-level inquiry while no narrower analyst activity has been established. */
export function companyProvisionalProgram(company: string) {
    return {
        scope: `Investigate the resilience of ${company} in its core operating workflows while the event is being clarified.`,
        questions: [
            {
                id: "resilience-baseline",
                shortLabel: "Operating resilience",
                text: "Which dependencies and alternatives determine how the company can sustain operations and retain value through a disruption?",
                rationale:
                    "Identify where the company controls the workflow and where customer, supplier or operating constraints could make a disruption material.",
            },
        ],
    };
}

/** The exact text of the analyst message that authorizes this framing proposal. */
async function requireActiveAnalystMessage(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    messageId: Id<"agentMessageDeliveries"> | undefined,
) {
    const instructions = messageId
        ? await conversationInstructions(ctx, mission)
        : undefined;
    const original = instructions?.messages.find(
        (message) => message.messageId === messageId,
    )?.text;
    if (!original)
        throw executionError("framing_event_basis_invalid", [
            {
                path: "messageId",
                expected:
                    "Use the active analyst message that authorizes this framing proposal.",
            },
        ]);
    return original;
}

const ACTIVITY_EXCERPT_COPY =
    "Copy a nonblank activity excerpt exactly from the active analyst message, or preserve the unchanged authorized scope and its activity excerpt.";
const SCOPE_INCLUDES_EXCERPT_COPY =
    "Include eventBasis.activityExcerpt verbatim in content.scope. Correct the scope wording rather than changing unrelated conditional hypotheses.";
const MISSING_INITIAL_EXCERPT_COPY =
    "Supply eventBasis.activityExcerpt with a nonblank verbatim excerpt of the active analyst request. Changing content.scope alone does not supply this missing field.";
const CHANGED_SCOPE_COPY =
    "Preserve the authorized scope, or supply an exact analyst activityExcerpt also included in the changed scope.";
const NO_SAVED_ANCHOR_COPY =
    "Supply a nonblank verbatim activityExcerpt from the active analyst request; the saved scope has no anchor to carry forward.";

function framingBasisRefusal(
    path: string,
    expected: string,
): ReturnType<typeof executionError> {
    return executionError("framing_event_basis_invalid", [{ path, expected }]);
}

type OpenRevisionBasis = Extract<
    NonNullable<Doc<"framingRevisions">["eventBasis"]>,
    { kind: "open" | "unresolved_event" }
>;

/**
 * Validates the activity anchor shared by provisional and attributed framing.
 * `carryForward` requires an established open program to supply its saved
 * anchor when the write omits one; the historical provisional path leaves it
 * absent instead of requiring a stored anchor.
 */
function requireActivityAnchor(input: {
    activityExcerpt: string | undefined;
    content: Infer<typeof framingContentValidator>;
    current: Doc<"framingRevisions">;
    original: string;
    previous: OpenRevisionBasis | undefined;
    carryForward: true;
}): string;
function requireActivityAnchor(input: {
    activityExcerpt: string | undefined;
    content: Infer<typeof framingContentValidator>;
    current: Doc<"framingRevisions">;
    original: string;
    previous: OpenRevisionBasis | undefined;
    carryForward: false;
}): string | undefined;
function requireActivityAnchor({
    activityExcerpt,
    content,
    current,
    original,
    previous,
    carryForward,
}: {
    activityExcerpt: string | undefined;
    content: Infer<typeof framingContentValidator>;
    current: Doc<"framingRevisions">;
    original: string;
    previous: OpenRevisionBasis | undefined;
    carryForward: boolean;
}): string | undefined {
    const scope = content.scope;
    const unchangedScope = current.content.scope === scope;
    let resolved = activityExcerpt;
    if (resolved === undefined) {
        if (framingWriteState(current.content) === "initial") {
            if (!scope.trim())
                throw framingBasisRefusal(
                    "content.scope",
                    "Supply a nonblank scope.",
                );
            throw framingBasisRefusal(
                "eventBasis.activityExcerpt",
                MISSING_INITIAL_EXCERPT_COPY,
            );
        }
        if (!unchangedScope)
            throw framingBasisRefusal("content.scope", CHANGED_SCOPE_COPY);
        if (!carryForward) return undefined;
        if (!previous?.activityExcerpt?.trim())
            throw framingBasisRefusal(
                "eventBasis.activityExcerpt",
                NO_SAVED_ANCHOR_COPY,
            );
        resolved = previous.activityExcerpt;
    } else {
        const inherited =
            unchangedScope && resolved === previous?.activityExcerpt;
        if (!resolved.trim() || (!inherited && !original.includes(resolved)))
            throw framingBasisRefusal(
                "eventBasis.activityExcerpt",
                ACTIVITY_EXCERPT_COPY,
            );
    }
    if (!scope.includes(resolved))
        throw framingBasisRefusal("content.scope", SCOPE_INCLUDES_EXCERPT_COPY);
    return resolved;
}

/** Validates the activity anchor and each question's conditional association, then renders each condition once. */
export async function prepareProvisionalFraming(
    ctx: QueryCtx,
    args: FramingWriteAuthority & {
        basis: Infer<typeof supportedProvisionalOpenEvent>;
        content: Infer<typeof framingContentValidator>;
    },
) {
    const { basis, content, current, mission, messageId } = args;
    const original = await requireActiveAnalystMessage(ctx, mission, messageId);
    const previous =
        current.eventBasis?.kind === "open" &&
        !isCandidateOpenEvent(current.eventBasis)
            ? current.eventBasis
            : undefined;
    const scope = content.scope;
    requireActivityAnchor({
        activityExcerpt: basis.activityExcerpt,
        content,
        current,
        original,
        previous,
        carryForward: false,
    });
    const conditions = basis.conditions ?? [];
    if (
        new Set(conditions.map((condition) => condition.questionId)).size !==
        conditions.length
    )
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis.conditions",
                expected:
                    "Associate at most one condition with each questionId.",
            },
        ]);
    if (
        new Set(content.questions.map((question) => question.id)).size !==
        content.questions.length
    )
        throw executionError("framing_event_basis_invalid", [
            {
                path: "content.questions",
                expected: "Use a distinct id for each question.",
            },
        ]);
    const questions = content.questions.map((question) => {
        const old = previous?.conditions?.find(
            (item) => item.questionId === question.id,
        );
        const incoming = conditions.find(
            (item) => item.questionId === question.id,
        );
        const oldPrefix = old ? `If ${old.hypothesis}, ` : undefined;
        const text =
            oldPrefix &&
            old?.hypothesis !== incoming?.hypothesis &&
            question.text.startsWith(oldPrefix)
                ? question.text.slice(oldPrefix.length)
                : question.text;
        return { ...question, text };
    });
    for (const [index, condition] of conditions.entries()) {
        const question = questions.find(
            (item) => item.id === condition.questionId,
        );
        if (!question)
            throw executionError("framing_event_basis_invalid", [
                {
                    path: `eventBasis.conditions[${index}].questionId`,
                    expected: "Refer to an id present in content.questions.",
                },
            ]);
        if (!condition.hypothesis.trim())
            throw executionError("framing_event_basis_invalid", [
                {
                    path: `eventBasis.conditions[${index}].hypothesis`,
                    expected:
                        "Supply a nonblank hypothesis or remove this condition.",
                },
            ]);
        const prefix = `If ${condition.hypothesis}, `;
        const canonicalText = question.text.startsWith(prefix)
            ? question.text
            : `${prefix}${question.text}`;
        const oldCondition = previous?.conditions?.find(
            (item) => item.questionId === question.id,
        );
        const oldQuestion = current.content.questions.find(
            (item) => item.id === question.id,
        );
        const inherited =
            current.content.scope === scope &&
            oldQuestion?.text === canonicalText &&
            oldCondition?.hypothesis === condition.hypothesis &&
            stableStringify(oldCondition.basis) ===
                stableStringify(condition.basis);
        if (!inherited) {
            if (condition.basis.kind === "analyst") {
                if (
                    !condition.basis.excerpt.trim() ||
                    !original.includes(condition.basis.excerpt)
                )
                    throw executionError("framing_event_basis_invalid", [
                        {
                            path: `eventBasis.conditions[${index}].basis.excerpt`,
                            expected:
                                "Use a nonblank exact excerpt from the active analyst message; do not attribute an invented hypothesis to the analyst.",
                        },
                    ]);
            } else if (validate(adoptedDocumentaryBasis, condition.basis)) {
                await requireFreshDocumentaryReferences(
                    ctx,
                    args,
                    condition.basis.references,
                    `eventBasis.conditions[${index}].basis.references`,
                );
            } else if ("readIds" in condition.basis) {
                if (args.citationPolicy)
                    throw executionError("framing_event_basis_invalid", [
                        {
                            path: `eventBasis.conditions[${index}].basis.references`,
                            expected:
                                "Use references returned for adopted documentary passages in this turn.",
                        },
                    ]);
                await requireFreshReadings(ctx, args, condition.basis);
            } else {
                throw framingBasisRefusal(
                    `eventBasis.conditions[${index}].basis`,
                    "Supply an analyst excerpt or adopted public passages for this condition.",
                );
            }
        }
        question.text = canonicalText;
    }
    return { content: { ...content, scope, questions }, basis };
}

/** Validates the v14 question partition, carries or checks the activity anchor, and unfolds grouped conditions. */
export async function prepareAttributedFraming(
    ctx: QueryCtx,
    args: FramingWriteAuthority & {
        basis: Infer<typeof attributedOpenEventInput>;
        content: Infer<typeof framingContentValidator>;
    },
) {
    const { basis, content, current, mission, messageId } = args;
    const original = await requireActiveAnalystMessage(ctx, mission, messageId);
    const previous =
        current.eventBasis?.kind === "open" &&
        !isCandidateOpenEvent(current.eventBasis)
            ? current.eventBasis
            : undefined;
    const scope = content.scope;
    const activityExcerpt = requireActivityAnchor({
        activityExcerpt: basis.activityExcerpt,
        content,
        current,
        original,
        previous,
        carryForward: true,
    });
    const unchangedScope = current.content.scope === scope;
    const questionIds = content.questions.map((question) => question.id);
    if (new Set(questionIds).size !== questionIds.length)
        throw executionError("framing_event_basis_invalid", [
            {
                path: "content.questions",
                expected: "Use a distinct id for each question.",
            },
        ]);
    const commonQuestionIds = basis.commonQuestionIds;
    const conditions = basis.conditions;
    if (commonQuestionIds === undefined)
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis.commonQuestionIds",
                expected:
                    "Classify every question in content.questions as common or conditional. commonQuestionIds is required on an open write; use [] when every question is conditional.",
            },
        ]);
    if (conditions === undefined)
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis.conditions",
                expected:
                    "Classify every question in content.questions as common or conditional. conditions is required on an open write; use [] when every question is common.",
            },
        ]);
    // An ID appears exactly once across commonQuestionIds and one condition group.
    const assigned = new Set<string>();
    const classify = (id: string, path: string) => {
        if (!questionIds.includes(id))
            throw executionError("framing_event_basis_invalid", [
                {
                    path,
                    expected: "Refer to an id present in content.questions.",
                },
            ]);
        if (assigned.has(id))
            throw executionError("framing_event_basis_invalid", [
                {
                    path,
                    expected:
                        "Assign each question exactly once across commonQuestionIds and one condition group.",
                },
            ]);
        assigned.add(id);
    };
    for (const [index, questionId] of commonQuestionIds.entries())
        classify(questionId, `eventBasis.commonQuestionIds[${index}]`);
    for (const [groupIndex, condition] of conditions.entries()) {
        if (!condition.questionIds.length)
            throw executionError("framing_event_basis_invalid", [
                {
                    path: `eventBasis.conditions[${groupIndex}].questionIds`,
                    expected:
                        "Associate at least one question with this condition, or remove the condition.",
                },
            ]);
        for (const [index, questionId] of condition.questionIds.entries())
            classify(
                questionId,
                `eventBasis.conditions[${groupIndex}].questionIds[${index}]`,
            );
        if (!condition.hypothesis.trim())
            throw executionError("framing_event_basis_invalid", [
                {
                    path: `eventBasis.conditions[${groupIndex}].hypothesis`,
                    expected:
                        "Supply a nonblank hypothesis or remove this condition.",
                },
            ]);
    }
    const unclassified = questionIds.filter((id) => !assigned.has(id));
    if (unclassified.length)
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis.conditions",
                expected: `Classify every question in content.questions as common or conditional. Unclassified: ${unclassified.join(", ")}.`,
            },
        ]);
    for (const [groupIndex, condition] of conditions.entries()) {
        const needsFresh = condition.questionIds.some((questionId) => {
            const stored = previous?.conditions?.find(
                (item) => item.questionId === questionId,
            );
            const oldQuestion = current.content.questions.find(
                (item) => item.id === questionId,
            );
            const newQuestion = content.questions.find(
                (item) => item.id === questionId,
            );
            return (
                !unchangedScope ||
                oldQuestion?.text !== newQuestion?.text ||
                stored?.hypothesis !== condition.hypothesis ||
                stableStringify(stored?.basis) !==
                    stableStringify(condition.basis)
            );
        });
        if (!needsFresh) continue;
        await requireFreshDocumentaryReferences(
            ctx,
            args,
            condition.basis.references,
            `eventBasis.conditions[${groupIndex}].basis.references`,
        );
    }
    return {
        content,
        basis: {
            kind: "open" as const,
            activityExcerpt,
            conditions: conditions.flatMap(
                ({ questionIds: members, hypothesis, basis: conditionBasis }) =>
                    members.map((questionId) => ({
                        questionId,
                        hypothesis,
                        basis: conditionBasis,
                    })),
            ),
        } satisfies Extract<
            NonNullable<Doc<"framingRevisions">["eventBasis"]>,
            { kind: "open" }
        >,
    };
}

export async function prepareUncertainFraming(
    ctx: QueryCtx,
    args: FramingWriteAuthority & {
        basis: Infer<typeof uncertainOpenInput>;
        content: Infer<typeof framingContentValidator>;
    },
) {
    const { basis, content, current, mission, messageId } = args;
    const original = await requireActiveAnalystMessage(ctx, mission, messageId);
    const previous = isCandidateOpenEvent(current.eventBasis)
        ? current.eventBasis
        : undefined;
    const activityExcerpt = requireActivityAnchor({
        activityExcerpt: basis.activityExcerpt,
        content,
        current,
        original,
        previous,
        carryForward: true,
    });
    const phrase = basis.eventPhrase;
    if (
        !phrase.trim() ||
        (phrase !== previous?.eventPhrase && !original.includes(phrase))
    )
        throw framingBasisRefusal(
            "eventBasis.eventPhrase",
            "Quote the unresolved event phrase verbatim from the active analyst message.",
        );
    const unassigned = new Set(content.questions.map((q) => q.id));
    function assign(id: string, path: string) {
        if (!unassigned.delete(id))
            throw framingBasisRefusal(
                path,
                "Assign a known question id exactly once.",
            );
    }
    for (const [i, id] of basis.commonQuestionIds.entries())
        assign(id, `eventBasis.commonQuestionIds[${i}]`);
    const ids = new Set<string>();
    const candidates = [];
    for (const [i, candidate] of basis.candidates.entries()) {
        const path = `eventBasis.candidates[${i}]`;
        if (!candidate.id.trim() || ids.has(candidate.id))
            throw framingBasisRefusal(
                `${path}.id`,
                "Use a distinct nonblank candidate id.",
            );
        ids.add(candidate.id);
        if (
            !candidate.label.trim() ||
            candidate.label.toLowerCase().includes(phrase.toLowerCase())
        )
            throw framingBasisRefusal(
                `${path}.label`,
                "Name the specific event without repeating the ambiguous phrase.",
            );
        for (const [j, id] of candidate.questionIds.entries())
            assign(id, `${path}.questionIds[${j}]`);
        const stored = {
            id: candidate.id,
            label: candidate.label,
            questionIds: candidate.questionIds,
            references: candidate.basis.references,
        };
        const old = previous?.candidates.find((c) => c.id === candidate.id);
        if (
            !old ||
            current.content.scope !== content.scope ||
            previous?.eventPhrase !== phrase ||
            stableStringify(old) !== stableStringify(stored) ||
            candidate.questionIds.some(
                (id) =>
                    current.content.questions.find((q) => q.id === id)?.text !==
                    content.questions.find((q) => q.id === id)?.text,
            )
        )
            await requireFreshDocumentaryReferences(
                ctx,
                args,
                stored.references,
                `${path}.basis.references`,
            );
        candidates.push(stored);
    }
    if (unassigned.size)
        throw framingBasisRefusal(
            "eventBasis.commonQuestionIds",
            "Assign every question to the common questions or one candidate.",
        );
    const names = [phrase, ...candidates.map((c) => c.label)].map((value) =>
        value.toLowerCase(),
    );
    for (const [i, q] of content.questions.entries())
        if (names.some((name) => q.rationale.toLowerCase().includes(name)))
            throw framingBasisRefusal(
                `content.questions[${i}].rationale`,
                "Explain the economic stake without restating the event.",
            );
    return {
        kind: "open" as const,
        activityExcerpt,
        eventPhrase: phrase,
        candidates,
    };
}

/** Resolve independent v20 repairs before adopting any part of the program. */
export async function prepareUnresolvedFraming(
    ctx: QueryCtx,
    args: FramingWriteAuthority & {
        basis: Infer<typeof unresolvedEventInput>;
        content: Infer<typeof framingContentValidator>;
    },
) {
    const { basis, content, current } = args;
    const original = await requireActiveAnalystMessage(
        ctx,
        args.mission,
        args.messageId,
    );
    const previous = isCandidateOpenEvent(current.eventBasis)
        ? current.eventBasis
        : undefined;
    const issues: { path: string; expected: string }[] = [];
    let code = "framing_event_basis_invalid";
    function collect(error: unknown) {
        const feedback = executionFailureIssues(error);
        if (!feedback) throw error;
        if (!issues.length) code = executionFailureCode(error) ?? code;
        issues.push(...feedback);
    }
    let activityExcerpt = "";
    try {
        activityExcerpt = requireActivityAnchor({
            activityExcerpt: basis.activityExcerpt,
            content,
            current,
            original,
            previous,
            carryForward: true,
        });
    } catch (error) {
        collect(error);
        for (const issue of issues)
            if (issue.path === "eventBasis.activityExcerpt")
                issue.expected +=
                    " Use the excerpt without surrounding quotation marks.";
    }
    const phrase = basis.eventPhrase;
    if (
        !phrase.trim() ||
        (phrase !== previous?.eventPhrase && !original.includes(phrase))
    )
        issues.push({
            path: "eventBasis.eventPhrase",
            expected: `Copy the analyst's verbatim event phrase without surrounding quotation marks. Received ${JSON.stringify(phrase)}.`,
        });
    const ids = new Set<string>();
    const candidates = [];
    for (const [i, candidate] of basis.candidates.entries()) {
        const path = `eventBasis.candidates[${i}]`;
        if (!candidate.id.trim() || ids.has(candidate.id))
            issues.push({
                path: `${path}.id`,
                expected: `Use a unique nonblank ID. Received ${JSON.stringify(candidate.id)}.`,
            });
        ids.add(candidate.id);
        if (
            !candidate.label.trim() ||
            (phrase.trim() &&
                candidate.label.toLowerCase().includes(phrase.toLowerCase()))
        )
            issues.push({
                path: `${path}.label`,
                expected: `Name a specific workflow event. Received ${JSON.stringify(candidate.label)}.`,
            });
        const stored = {
            id: candidate.id,
            label: candidate.label,
            references: candidate.basis.references,
        };
        const old = previous?.candidates.find((c) => c.id === candidate.id);
        const changed = content.questions.some(
            (q) =>
                q.candidateIds?.includes(candidate.id) &&
                !current.content.questions.some(
                    (prior) =>
                        prior.id === q.id &&
                        prior.text === q.text &&
                        questionCandidateIds(previous, prior).includes(
                            candidate.id,
                        ),
                ),
        );
        if (
            !old ||
            current.content.scope !== content.scope ||
            previous?.eventPhrase !== phrase ||
            old.label !== stored.label ||
            stableStringify(old.references) !==
                stableStringify(stored.references) ||
            changed
        ) {
            try {
                await requireFreshDocumentaryReferences(
                    ctx,
                    args,
                    stored.references,
                    `${path}.basis.references`,
                );
            } catch (error) {
                collect(error);
            }
        }
        candidates.push(stored);
    }
    const names = [phrase, ...candidates.map((c) => c.label)].filter((name) =>
        name.trim(),
    );
    for (const [i, q] of content.questions.entries()) {
        const path = `content.questions[${i}]`;
        if (
            q.candidateIds &&
            (!q.candidateIds.length ||
                q.candidateIds.some(
                    (id, j, all) => !ids.has(id) || all.indexOf(id) !== j,
                ))
        )
            issues.push({
                path: `${path}.candidateIds`,
                expected: `Omit for a common question or supply distinct IDs from ${JSON.stringify([...ids])}. Received ${JSON.stringify(q.candidateIds)}.`,
            });
        const match = names.find((name) =>
            q.rationale.toLowerCase().includes(name.toLowerCase()),
        );
        if (match)
            issues.push({
                path: `${path}.rationale`,
                expected: `Describe the economic stake without restating ${JSON.stringify(match)}.`,
            });
    }
    if (issues.length) throw executionError(code, issues);
    return {
        kind: basis.kind,
        activityExcerpt,
        eventPhrase: phrase,
        candidates,
    };
}

/** Historical question evidence uses the retained association, without current-turn authorization or I/O. */
export async function framingConditionalReferences(
    ctx: QueryCtx,
    basis: NonNullable<Doc<"framingRevisions">["eventBasis"]>,
) {
    if (!isUnresolvedEvent(basis)) return [];
    const conditions = isCandidateOpenEvent(basis)
        ? []
        : (basis.conditions ?? []);
    const readIds = [
        ...new Set(
            conditions.flatMap((condition) =>
                condition.basis.kind === "public" &&
                "readIds" in condition.basis
                    ? condition.basis.readIds
                    : [],
            ),
        ),
    ];
    const readings = await publicBasisReadings(ctx, { readIds });
    const retained = readIds.flatMap((readId, index) => {
        const reference = readings.references[index];
        return reference ? [{ readId, ...reference }] : [];
    });
    const references = [
        ...new Set(
            isCandidateOpenEvent(basis)
                ? basis.candidates.flatMap((candidate) => candidate.references)
                : conditions.flatMap((condition) =>
                      validate(adoptedDocumentaryBasis, condition.basis)
                          ? condition.basis.references
                          : [],
                  ),
        ),
    ];
    const displayed = await Promise.all(
        references.map(async (reference) => {
            const passage = await displayedDocumentaryPassage(ctx, reference);
            return passage ? documentaryAssociation(reference, passage) : null;
        }),
    );
    return [...retained, ...displayed.filter((passage) => passage !== null)];
}

async function citedCapture(ctx: QueryCtx, passage: DisplayedPassage) {
    const { captureId, sourceId, contentHash } = passage.value;
    const capture = await ctx.db.get(captureId);
    return capture &&
        capture.runId === passage.issuer.runId &&
        capture.sourceId === sourceId &&
        capture.status === "committed" &&
        capture.contentHash === contentHash
        ? capture
        : null;
}

export async function readFramingCitation(
    ctx: QueryCtx,
    run: Doc<"researchRuns">,
    revisionId: Id<"framingRevisions">,
    reference: string,
) {
    if (run.currentFramingRevisionId !== revisionId) return null;
    const revision = await ctx.db.get(revisionId);
    const original = revision?.eventChoice
        ? await ctx.db.get(revision.eventChoice.alternativesRevisionId)
        : revision;
    const basis = original?.eventBasis;
    if (
        original?.runId !== run._id ||
        revision?.runId !== run._id ||
        !isCandidateOpenEvent(basis) ||
        !basis.candidates.some((c) => c.references.includes(reference))
    )
        return null;
    const passage = await displayedDocumentaryPassage(ctx, reference);
    if (!passage || passage.issuer.runId !== run._id) return null;
    const capture = await citedCapture(ctx, passage);
    if (!capture) return null;
    const index = await findCaptureIndex(ctx.db, capture, capture._id);
    let before = "",
        after = "";
    if (index && index.contentHash === capture.contentHash) {
        const { startOffset, endOffset } = passage.range;
        const rows = ctx.db.query("sourceSearchPassages");
        const at = (offset: number) =>
            rows
                .withIndex("by_scope_capture_offset", (q) =>
                    q
                        .eq("scopeKey", index.scopeKey)
                        .eq("captureId", capture._id)
                        .lt("startOffset", offset),
                )
                .order("desc")
                .first();
        const [preceding, overlapping, following] = await Promise.all([
            at(startOffset),
            at(endOffset),
            rows
                .withIndex("by_scope_capture_offset", (q) =>
                    q
                        .eq("scopeKey", index.scopeKey)
                        .eq("captureId", capture._id)
                        .gte("startOffset", endOffset),
                )
                .first(),
        ]);
        if (preceding?.contentHash === capture.contentHash)
            before = preceding.quotation.slice(
                0,
                startOffset - preceding.startOffset,
            );
        if (
            overlapping?.contentHash === capture.contentHash &&
            overlapping.endOffset > endOffset
        )
            after = overlapping.quotation.slice(
                endOffset - overlapping.startOffset,
            );
        if (!after && following?.contentHash === capture.contentHash)
            after = following.quotation;
    }
    return {
        title: passage.value.document.title,
        completeness: passage.value.representationCompleteness,
        excerpt: passage.excerpt,
        before,
        after,
        documentsAvailable: hasSourcesLibrary(
            run,
            run.sourcePreparationId
                ? await ctx.db.get(run.sourcePreparationId)
                : null,
        ),
    };
}

/** Analyst projection of the passages cited by this dossier's current open revision. */
export async function analystFramingUncertainty(
    ctx: QueryCtx,
    revision: Doc<"framingRevisions"> | null,
    runId: Id<"researchRuns">,
) {
    const original = revision?.eventChoice
        ? await ctx.db.get(revision.eventChoice.alternativesRevisionId)
        : revision;
    const basis = original?.eventBasis;
    if (
        original?.runId !== runId ||
        revision?.runId !== runId ||
        !isCandidateOpenEvent(basis)
    )
        return undefined;
    const passages = new Map(
        await Promise.all(
            [...new Set(basis.candidates.flatMap((c) => c.references))].map(
                async (reference) => {
                    const passage = await displayedDocumentaryPassage(
                        ctx,
                        reference,
                    );
                    if (!passage || passage.issuer.runId !== runId)
                        return [reference, null] as const;
                    const { publisher, publishedAt, excerpt } =
                        documentaryAssociation(reference, passage);
                    return [
                        reference,
                        {
                            ...(passage.value.canonicalUrl.startsWith(
                                "https://",
                            )
                                ? { originalUrl: passage.value.canonicalUrl }
                                : {}),
                            ...((await citedCapture(ctx, passage))
                                ? { readerReference: reference }
                                : {}),
                            publisher,
                            publishedAt: publishedAt ?? null,
                            excerpt,
                        },
                    ] as const;
                },
            ),
        ),
    );
    return {
        eventPhrase: basis.eventPhrase,
        sentence: uncertaintySentence(basis, "analyst"),
        candidates: basis.candidates.map((candidate) => ({
            id: candidate.id,
            questions: (original?.content.questions ?? [])
                .filter((q) =>
                    questionCandidateIds(basis, q).includes(candidate.id),
                )
                .map((q) => ({
                    id: q.id,
                    ...(basis.kind === "unresolved_event"
                        ? { scopeLabel: candidateQuestionLabel(basis, q) }
                        : {}),
                    text:
                        revision?.content.questions.find(
                            (current) => current.id === q.id,
                        )?.text ?? q.text,
                })),
            label: candidate.label,
            passages: candidate.references.flatMap((reference) => {
                const passage = passages.get(reference);
                return passage ? [passage] : [];
            }),
        })),
    };
}

/** A direct edit retains only evidence associations whose scope and question text are unchanged. */
export function framingBasisAfterEdit(
    previous: Doc<"framingRevisions">,
    content: Infer<typeof framingContentValidator>,
): Doc<"framingRevisions">["eventBasis"] {
    if (previous.content.scope !== content.scope) return undefined;
    const basis = previous.eventBasis;
    if (basis?.kind !== "open") return basis;
    const unchanged = ({ questionId }: { questionId: string }) => {
        const oldQuestion = previous.content.questions.find(
            (question) => question.id === questionId,
        );
        const newQuestion = content.questions.find(
            (question) => question.id === questionId,
        );
        return (
            oldQuestion && newQuestion && oldQuestion.text === newQuestion.text
        );
    };
    if (isCandidateOpenEvent(basis))
        return {
            ...basis,
            candidates: basis.candidates.map((candidate) => ({
                ...candidate,
                questionIds: candidate.questionIds.filter((questionId) =>
                    unchanged({ questionId }),
                ),
            })),
        };
    if (!basis.conditions) return basis;
    if (validate(provisionalOpenEvent, basis))
        return { ...basis, conditions: basis.conditions?.filter(unchanged) };
    return { ...basis, conditions: basis.conditions.filter(unchanged) };
}
