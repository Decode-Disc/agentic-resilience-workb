import type { Id } from "@convex/_generated/dataModel";
import { MAX_CONVEX_DOCUMENT_ID_CHARS } from "@convex/resourcePolicy";

/** Identity for rendering a stored outcome in isolation; tests that dispatch a real request use its own identity. */
export const renderedRequestId =
    "renderedrequest" as Id<"agentOperationRequests">;

/** The longest identity the platform can issue, which leaves a rendered result the least room. */
export const longestRequestId = "k".repeat(
    MAX_CONVEX_DOCUMENT_ID_CHARS,
) as Id<"agentOperationRequests">;
