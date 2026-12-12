"use node";

import { lookup } from "node:dns/promises";
import { addAbortListener } from "node:events";
import { validatePublicSourceUrl } from "@convex/domain/publicSourceUrl";
import type { ObserveProviderDispatch } from "@convex/domain/sourcePreparationAuthority";
import { executionError } from "@convex/execution/errors";
import type { SecFetchInit } from "@convex/integrations/sec";
import {
    DEFAULT_SEC_TIMEOUT_MS,
    MAX_APPROVED_SOURCE_BYTES,
} from "@convex/resourcePolicy";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { ConvexError } from "convex/values";

export type SecRequestGuard = {
    checkAuthority: () => Promise<unknown>;
    reserveGrant: () => Promise<{ retryAfter?: number }>;
    signal: AbortSignal;
    deadlineAt: number;
    observeDispatch?: ObserveProviderDispatch;
    observeResponse?: (response: Response) => void;
};

/**
 * SEC requires every client to identify itself and answers an undeclared or unacceptable identity with a definitive 403, so no SEC request is sent without `SEC_USER_AGENT`.
 * Read per request because Convex can replace the environment between Node invocations.
 */
function secUserAgent(): string {
    const userAgent = process.env.SEC_USER_AGENT?.trim();
    if (!userAgent) throw executionError("sec_not_configured");
    return userAgent;
}

export class SecGrantRefused extends ConvexError<{ code: "sec_rate_limit" }> {
    constructor(readonly retryAfter: number) {
        super({ code: "sec_rate_limit" });
    }
}

const secDocumentMediaTypes = [
    "text/html",
    "application/xhtml+xml",
    "text/plain",
    "text/xml",
    "application/xml",
];
const secMediaTypes = {
    json: ["application/json"],
    document: secDocumentMediaTypes,
    filing_document: secDocumentMediaTypes,
};

/** Checks authority, then the SEC identity, before DNS and grant admission, then sends one bounded, pinned GET. */
export async function requestPinnedSec(
    url: string,
    accept: keyof typeof secMediaTypes,
    guard: SecRequestGuard,
    extraSignal?: AbortSignal,
): Promise<Response> {
    const initialRemaining = guard.deadlineAt - Date.now();
    if (initialRemaining <= 0) throw executionError("execution_deadline");
    const signal = AbortSignal.any([
        guard.signal,
        AbortSignal.timeout(initialRemaining),
        ...(extraSignal ? [extraSignal] : []),
    ]);
    await guard.checkAuthority();
    signal.throwIfAborted();
    const userAgent = secUserAgent();
    let abort: ReturnType<typeof addAbortListener> | undefined;
    const destination = await Promise.race([
        validatePublicSourceUrl(url, async (hostname) =>
            (await lookup(hostname, { all: true, verbatim: true })).map(
                ({ address }) => address,
            ),
        ),
        new Promise<never>((_, reject) => {
            abort = addAbortListener(signal, () => reject(signal.reason));
        }),
    ]).finally(() => abort?.[Symbol.dispose]());
    const address = destination.addresses[0];
    if (!address) throw executionError("source_url_not_public");
    await guard.checkAuthority();
    signal.throwIfAborted();
    const { retryAfter } = await guard.reserveGrant();
    if (retryAfter) throw new SecGrantRefused(retryAfter);
    await guard.checkAuthority();
    signal.throwIfAborted();

    const remaining = guard.deadlineAt - Date.now();
    if (remaining <= 0) throw executionError("execution_deadline");
    const response = await requestPinnedPublicSource(
        destination.canonicalUrl,
        address,
        {
            signal,
            timeoutMs: remaining,
            observeDispatch: guard.observeDispatch,
            maxBytes: MAX_APPROVED_SOURCE_BYTES,
            headers: {
                ...(accept === "json" ? { Accept: "application/json" } : {}),
                ...(accept === "filing_document"
                    ? { Accept: secMediaTypes.filing_document.join(",") }
                    : {}),
                "User-Agent": userAgent,
            },
        },
    );
    guard.observeResponse?.(response);
    if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        throw executionError("sec_filing_identity_changed");
    }
    if (response.ok) {
        const mediaType = response.headers
            .get("content-type")
            ?.split(";")[0]
            ?.trim()
            .toLowerCase();
        if (!secMediaTypes[accept].includes(mediaType ?? "")) {
            await response.body?.cancel();
            throw executionError("source_read_unavailable");
        }
    }
    return response;
}

/** Gives each attempt a fresh deadline and reacquires a grant after local throttling. */
export function pinnedSecFetch(
    caller: Omit<SecRequestGuard, "deadlineAt" | "signal"> & {
        deadlineAt?: number;
        signal?: AbortSignal;
    },
): typeof globalThis.fetch {
    return async (input, init?: SecFetchInit) => {
        init?.observeDispatch?.("not_dispatched");
        const accept =
            new Headers(init?.headers).get("accept") === "application/json"
                ? "json"
                : "filing_document";
        const deadlineAt = Math.min(
            Date.now() + DEFAULT_SEC_TIMEOUT_MS,
            caller.deadlineAt ?? Infinity,
        );
        const remaining = deadlineAt - Date.now();
        if (remaining <= 0) throw executionError("execution_deadline");
        const signal = AbortSignal.any([
            AbortSignal.timeout(remaining),
            ...(caller.signal ? [caller.signal] : []),
            ...(init?.signal ? [init.signal] : []),
        ]);
        const guard: SecRequestGuard = {
            ...caller,
            signal,
            deadlineAt,
            observeDispatch: (outcome) => {
                caller.observeDispatch?.(outcome);
                init?.observeDispatch?.(outcome);
            },
            observeResponse: (response) => {
                caller.observeResponse?.(response);
                init?.observeResponse?.(response);
            },
        };
        while (true) {
            try {
                return await requestPinnedSec(
                    input instanceof Request ? input.url : String(input),
                    accept,
                    guard,
                );
            } catch (error) {
                if (!(error instanceof SecGrantRefused)) throw error;
                signal.throwIfAborted();
                if (Date.now() + error.retryAfter >= deadlineAt) throw error;
                let timer: ReturnType<typeof setTimeout> | undefined;
                let abort: ReturnType<typeof addAbortListener> | undefined;
                try {
                    await new Promise<void>((resolve, reject) => {
                        timer = setTimeout(resolve, error.retryAfter);
                        abort = addAbortListener(signal, () =>
                            reject(signal.reason),
                        );
                    });
                } finally {
                    clearTimeout(timer);
                    abort?.[Symbol.dispose]();
                }
            }
        }
    };
}
