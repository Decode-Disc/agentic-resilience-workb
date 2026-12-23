import { isTransientProviderHttpStatus } from "@convex/domain/sourcePreparationAuthority";

const TRANSIENT_NETWORK_CODES = new Set([
    "ECONNRESET",
    "ETIMEDOUT",
    "ECONNREFUSED",
    "EAI_AGAIN",
    "ENOTFOUND",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_SOCKET",
]);

/** Whether a typed `http_<status>` error code names a transient status. */
export function isTransientHttpErrorCode(errorCode: string) {
    const status = /^http_(\d{3})$/.exec(errorCode)?.[1];
    return (
        status !== undefined && isTransientProviderHttpStatus(Number(status))
    );
}

/**
 * Whether a failed retrieval is worth another attempt: a transient status, a network fault, a timeout or an
 * abort. `errorCode` is the caller's own typed code for this failure; a status carried by the error decides alone.
 */
export function isTransientFetchError(error: unknown, errorCode?: string) {
    if (error && typeof error === "object") {
        const errorObj = error as Record<string, unknown>;
        const causeObj =
            errorObj.cause && typeof errorObj.cause === "object"
                ? (errorObj.cause as Record<string, unknown>)
                : undefined;
        const status = [
            errorObj.status,
            errorObj.statusCode,
            causeObj?.status,
            causeObj?.statusCode,
        ].find((value) => typeof value === "number");
        if (typeof status === "number")
            return isTransientProviderHttpStatus(status);
        const code =
            typeof errorObj.code === "string" ? errorObj.code : causeObj?.code;
        if (typeof code === "string" && TRANSIENT_NETWORK_CODES.has(code))
            return true;
    }
    if (!(error instanceof Error)) return false;
    return (
        error.name === "AbortError" ||
        error.name === "TimeoutError" ||
        errorCode === "timeout" ||
        errorCode === "network_error" ||
        (errorCode !== undefined && isTransientHttpErrorCode(errorCode))
    );
}
