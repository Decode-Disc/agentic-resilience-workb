import { guideToolParameters } from "@convex/execution/toolParameterGuidance";
import { zid, zodToConvex } from "convex-helpers/server/zod4";
import { z } from "zod";

const references = z
    .array(z.string())
    .describe("Exact displayed passage references supporting this event.");
const publicBasis = z.strictObject({ kind: z.literal("public"), references });
const identified = [
    z.strictObject({ kind: z.literal("none") }),
    z.strictObject({
        kind: z.literal("analyst"),
        excerpt: z
            .string()
            .describe(
                "Verbatim words identifying the event, without surrounding quotation marks.",
            ),
    }),
    publicBasis.extend({ label: z.string() }),
] as const;
const unresolved = z.strictObject({
    kind: z.literal("unresolved_event"),
    activityExcerpt: z
        .string()
        .describe(
            "Activity copied word for word from the analyst request, without surrounding quotation marks. The same words must appear unchanged in content.scope.",
        ),
    eventPhrase: z
        .string()
        .describe(
            "Verbatim ambiguous event phrase without surrounding quotation marks.",
        ),
    candidates: z.array(
        z.strictObject({
            id: z.string(),
            label: z.string(),
            basis: publicBasis,
        }),
    ),
});
const basisDescription =
    "Record the evidence identifying the event, or preserve unresolved interpretations.";
const initial = z.strictObject({
    expectedRevision: z.number(),
    messageId: zid("agentMessageDeliveries").describe(
        "Identifier of the active analyst message that authorizes this revision.",
    ),
    content: z.strictObject({
        scope: z
            .string()
            .describe(
                "The economic activity and boundaries of the investigation. Under unresolved_event, include the words of eventBasis.activityExcerpt unchanged, and stay neutral across candidates rather than anchoring scope to one candidate.",
            ),
        questions: z.array(
            z.strictObject({
                id: z.string(),
                text: z
                    .string()
                    .describe(
                        "Open investigative question. In a question you propose, name the company, ask for the fact and, in the same text, ask what it changes for control, dependencies difficult to reproduce, substitution or value capture; research receives this text without the rationale. A question that a figure or a comparison of disclosures would fully answer is incomplete. Permit contrary documentary findings without presupposing displacement, mitigation, or an unresolved outcome.",
                    ),
                shortLabel: z.string(),
                rationale: z.string(),
                candidateIds: z
                    .array(z.string())
                    .optional()
                    .describe(
                        "Omit only for a question that applies unchanged under every candidate. Whenever a question references a candidate event or candidate-specific mechanism, list the distinct applicable candidate IDs.",
                    ),
            }),
        ),
    }),
    eventBasis: z.union([...identified, unresolved]).describe(basisDescription),
    setAsideResults: z
        .array(
            z.strictObject({
                references: z.array(z.string()),
                reason: z.string(),
            }),
        )
        .optional(),
});
// Guidance registers on shared member schemas, so the established variants below inherit it.
guideToolParameters(initial, {
    "content.questions[].id":
        "Unique identifier of the question. Keep an existing question's identifier when revising it.",
    "content.questions[].shortLabel":
        "Brief label naming the question in the analyst's program view.",
    "content.questions[].rationale":
        "What each possible answer would change for control, dependencies difficult to reproduce, substitution or value capture in the studied activity. Keep company and event claims out of it.",
    "eventBasis|2.label":
        "Short name of the event the cited references identify.",
    "eventBasis|3.candidates[].id":
        "Unique identifier of this candidate interpretation, referenced by questions' candidateIds.",
    "eventBasis|3.candidates[].label":
        "Short name of this candidate event, shown to the analyst.",
    setAsideResults:
        "Unread search results dated newer than the documents you cite that you decided not to read before saving. Undated results need no entry: the application lists the unopened ones. Group references that share one reason.",
    "setAsideResults[].references":
        "References of the search results, copied from the search output.",
    "setAsideResults[].reason":
        "Why these results do not change the event or the program. The analyst can read this reason.",
});
const established = initial.extend({
    eventBasis: z
        .union([
            ...identified,
            unresolved.partial({ activityExcerpt: true }),
            unresolved.pick({ kind: true }),
        ])
        .optional()
        .describe(basisDescription),
});
function projection(schema: z.ZodObject) {
    return { inputZodSchema: schema, inputValidator: zodToConvex(schema) };
}
export const framingModelInputs = {
    initial: {
        single: projection(
            initial.omit({ expectedRevision: true, messageId: true }),
        ),
        multiple: projection(initial.omit({ expectedRevision: true })),
    },
    established: {
        single: projection(
            established.omit({ expectedRevision: true, messageId: true }),
        ),
        multiple: projection(established.omit({ expectedRevision: true })),
    },
};
