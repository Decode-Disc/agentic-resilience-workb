import { v } from "convex/values";

/**
 * Framing basis primitives shared by historical and current Workbench contracts.
 *
 * Stored `framingRevisions` from every shipped version validate against these
 * exact shapes, and pinned conversations still submit the directed and legacy
 * unions. `framingContracts.ts` composes the live v14 unions from the same
 * primitives. This is a leaf module: nothing here may import `framingContracts`,
 * `schema`, or the generated API.
 */

export const noEvent = v.object({ kind: v.literal("none") });
const openEvent = v.object({ kind: v.literal("open") });
export const analystEvent = v.object({
    kind: v.literal("analyst"),
    excerpt: v.string(),
});
/** v4/v5 public lookups: a request identity plus reference indexes. */
export const publicEvent = v.object({
    kind: v.literal("public"),
    label: v.string(),
    lookupRequestId: v.id("agentOperationRequests"),
    referenceIndexes: v.array(v.number()),
});
/** v5-v9 directed readings: adopted `read_public_context` request identities. */
export const publicReadEvent = v.object({
    kind: v.literal("public"),
    label: v.string(),
    readIds: v.array(v.id("agentOperationRequests")),
});
export const openFramingActivity = openEvent.extend({
    activityExcerpt: v.optional(v.string()),
});
/** v9 per-question conditions with an analyst excerpt or directed readings. */
export const provisionalOpenEvent = openFramingActivity.extend({
    conditions: v.optional(
        v.array(
            v.object({
                questionId: v.string(),
                hypothesis: v.string(),
                basis: v.union(
                    analystEvent,
                    v.object({
                        kind: v.literal("public"),
                        readIds: v.array(v.id("agentOperationRequests")),
                    }),
                ),
            }),
        ),
    ),
});
export const legacyFramingEventBasisInput = v.union(
    noEvent,
    openEvent,
    analystEvent,
    publicEvent,
);
export const directedFramingEventBasisInput = v.union(
    noEvent,
    provisionalOpenEvent,
    analystEvent,
    publicReadEvent,
);

/** Initial writes cannot inherit an activity anchor from an empty scope. */
export const initialDirectedFramingEventBasisInput = v.union(
    noEvent,
    provisionalOpenEvent.extend({ activityExcerpt: v.string() }),
    analystEvent,
    publicReadEvent,
);
