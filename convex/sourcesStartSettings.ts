import { v } from "convex/values";

export const sourcesEnvelopeValidator = v.object({
    version: v.literal(1),
    maxNeeds: v.number(),
    initialSearches: v.number(),
    complementSearches: v.number(),
    acquisitions: v.number(),
    controls: v.number(),
});
