import { executionError } from "@convex/execution/errors";

/** Typed outcome every SEC caller reports when the deployment declares no SEC client identity. */
export const SEC_NOT_CONFIGURED = "sec_not_configured";

/**
 * SEC requires every client to identify itself, and answers an undeclared or unacceptable identity with a definitive 403.
 * No SEC request is made without `SEC_USER_AGENT`; the environment is read per call because Convex can replace it between Node invocations.
 */
export function readSecUserAgent(): string | undefined {
    return (
        (typeof process === "undefined"
            ? undefined
            : process.env?.SEC_USER_AGENT?.trim()) || undefined
    );
}

/** For callers that report failures by throwing: the configured identity, or the typed missing-configuration error. */
export function requireSecUserAgent(): string {
    const userAgent = readSecUserAgent();
    if (!userAgent) throw executionError(SEC_NOT_CONFIGURED);
    return userAgent;
}
