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
            "Verbatim activity appearing in the analyst request and scope, without surrounding quotation marks.",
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
                "The economic activity and boundaries of the investigation.",
            ),
        questions: z.array(
            z.strictObject({
                id: z.string(),
                text: z.string(),
                shortLabel: z.string(),
                rationale: z.string(),
                candidateIds: z
                    .array(z.string())
                    .optional()
                    .describe(
                        "Omit for a common question. Otherwise list the distinct candidate IDs under which the question applies.",
                    ),
            }),
        ),
    }),
    eventBasis: z.union([...identified, unresolved]).describe(basisDescription),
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
