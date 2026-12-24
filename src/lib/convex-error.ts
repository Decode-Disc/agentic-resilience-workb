import { ConvexError } from "convex/values";

/** The code a Convex function attached to its refusal, or undefined for any other failure. */
export function convexErrorCode(error: unknown) {
    return error instanceof ConvexError &&
        typeof error.data === "object" &&
        error.data &&
        "code" in error.data
        ? error.data.code
        : undefined;
}
