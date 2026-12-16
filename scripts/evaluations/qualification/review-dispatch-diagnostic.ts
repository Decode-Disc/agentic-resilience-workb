import {
    type AnalysisFailure,
    analysisProviderErrorCode,
} from "../../../convex/qualificationCampaignPolicy.ts";
import type { AnalysisCallPurpose } from "./journal.ts";
import { sha256 } from "./protocol.ts";

export type ReviewDispatchPhase =
    | "request_dispatch"
    | "response_headers"
    | "stream_read"
    | "response_decode"
    | "response_persist"
    | "provider_stream";

export type ReviewDispatchDiagnostic = {
    attempt: number;
    purpose: AnalysisCallPurpose;
    phase: ReviewDispatchPhase;
    httpStatus?: number;
    retryAfterMs?: number;
    incompleteStream?: boolean;
    nonStreamingBodyExceeded?: boolean;
    unexpectedResponseType?: boolean;
    contentType?: string;
    requestId?: string;
    bytesRead: number;
    chunksRead: number;
    stopReason?: "error" | "aborted";
    providerMessage?: string;
    transportError?: {
        name: string;
        code?: string;
        causeCode?: string;
        message: string;
        causeHash: string;
    };
    sseSummary?: {
        lastEventType?: string;
        responseId?: string;
        responseStatus?: string;
        completedUsageSeen: boolean;
        providerError?: {
            type?: string;
            code?: string;
            message?: string;
        };
    };
};

function failureMetadata(d: ReviewDispatchDiagnostic) {
    const code = analysisProviderErrorCode.safeParse(
        d.sseSummary?.providerError?.code,
    );
    return {
        ...(d.requestId ? { requestId: sha256(d.requestId) } : {}),
        ...(code.success ? { errorCode: code.data } : {}),
    };
}

/** Only fixed protocol values, counters and digests may leave the transient classifier. */
export function retainedDiagnostic(d: ReviewDispatchDiagnostic) {
    const {
        attempt,
        purpose,
        phase,
        httpStatus,
        bytesRead,
        chunksRead,
        stopReason,
        sseSummary,
        transportError,
    } = d;
    const { requestId, errorCode } = failureMetadata(d);
    const mediaType = d.contentType?.split(";")[0]?.trim().toLowerCase();
    const status = sseSummary?.responseStatus;
    const event = sseSummary?.lastEventType;
    const errorType = analysisProviderErrorCode.safeParse(
        sseSummary?.providerError?.type,
    );
    return {
        attempt,
        purpose,
        phase,
        httpStatus,
        bytesRead,
        chunksRead,
        stopReason,
        requestId,
        contentType:
            mediaType &&
            ["text/event-stream", "application/json", "text/plain"].includes(
                mediaType,
            )
                ? mediaType
                : undefined,
        ...(transportError
            ? {
                  transportError: {
                      name: [
                          "Error",
                          "TypeError",
                          "AbortError",
                          "TimeoutError",
                      ].includes(transportError.name)
                          ? transportError.name
                          : "Error",
                      causeHash: transportError.causeHash,
                      message: "[redacted]",
                  },
              }
            : {}),
        ...(sseSummary
            ? {
                  sseSummary: {
                      completedUsageSeen: sseSummary.completedUsageSeen,
                      responseId: sseSummary.responseId
                          ? sha256(sseSummary.responseId)
                          : undefined,
                      responseStatus:
                          status &&
                          [
                              "completed",
                              "failed",
                              "in_progress",
                              "incomplete",
                          ].includes(status)
                              ? status
                              : undefined,
                      lastEventType:
                          event &&
                          [
                              "DONE",
                              "error",
                              "response.failed",
                              "response.done",
                              "response.completed",
                              "response.incomplete",
                              "response.created",
                              "response.output_text.delta",
                          ].includes(event)
                              ? event
                              : undefined,
                      ...(sseSummary.providerError
                          ? {
                                providerError: {
                                    type: errorType.success
                                        ? errorType.data
                                        : undefined,
                                    code: errorCode,
                                },
                            }
                          : {}),
                  },
              }
            : {}),
    };
}

/** Unknown dispatch and local failures after response acceptance must retain the crash lock. */
export function classifyProviderReviewError(
    d: ReviewDispatchDiagnostic,
    consecutiveRetryCount: number,
    aborted: boolean,
): AnalysisFailure | undefined {
    if (
        (d.phase === "response_persist" || d.phase === "response_decode") &&
        d.transportError
    )
        return;
    const status = d.httpStatus;
    const providerError = d.sseSummary?.providerError;
    const isEventStream =
        d.contentType?.split(";")[0]?.trim().toLowerCase() ===
        "text/event-stream";
    const structured = providerError
        ? [providerError.code, providerError.type]
        : [];
    const detail =
        (isEventStream && providerError) || structured.some(Boolean)
            ? ""
            : [
                  providerError?.message,
                  d.providerMessage,
                  d.transportError?.code,
                  d.transportError?.causeCode,
                  d.transportError?.message,
              ]
                  .filter(Boolean)
                  .join(" ");
    const retryCodes =
        isEventStream && providerError?.code !== undefined
            ? [providerError.code]
            : structured;
    let code: AnalysisFailure["code"];
    let disposition: AnalysisFailure["disposition"] = "terminal";
    if (aborted) code = "mandate_expired";
    else if (
        structured.some((value) =>
            [
                "insufficient_quota",
                "invalid_request_error",
                "context_length_exceeded",
                "content_filter",
            ].includes(value ?? ""),
        ) ||
        /insufficient_quota|invalid_request|context_length|content_filter/i.test(
            detail,
        ) ||
        (status && [400, 401, 403, 404, 422].includes(status))
    )
        code = "request_rejected";
    else if (d.nonStreamingBodyExceeded || d.unexpectedResponseType)
        code = "request_rejected";
    else if (
        status === 429 ||
        retryCodes.includes("rate_limit_exceeded") ||
        /rate_limit/i.test(detail)
    ) {
        code = "rate_limited";
        disposition = "transient";
    } else if (
        retryCodes.some((value) =>
            [
                "server_error",
                "stream_reset",
                "network_error",
                "overloaded",
                "overloaded_error",
            ].includes(value ?? ""),
        ) ||
        (d.incompleteStream && !providerError) ||
        (status === 200 &&
            isEventStream &&
            (/stream ended (?:before a terminal response event|without a stop reason)/i.test(
                detail,
            ) ||
                (providerError?.code === undefined &&
                    (providerError?.type === undefined ||
                        providerError.type === "error") &&
                    /an error occurred while processing your request.*you can retry your request/is.test(
                        providerError?.message ?? detail,
                    )))) ||
        (status && [408, 409, 500, 502, 503, 504].includes(status)) ||
        /server_error|stream_reset|overloaded|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket|unexpected eof|premature close|timed? ?out|terminated/i.test(
            detail,
        )
    ) {
        code = "provider_unavailable";
        disposition = "transient";
    } else if ((status && status >= 400) || d.sseSummary?.providerError)
        code = "request_rejected";
    else return;
    return {
        code,
        disposition,
        consecutiveRetryCount,
        ...(status ? { httpStatus: status } : {}),
        ...(d.retryAfterMs === undefined
            ? {}
            : { retryAfterMs: d.retryAfterMs }),
        ...failureMetadata(d),
        ...(d.stopReason ? { stopReason: d.stopReason } : {}),
    };
}
