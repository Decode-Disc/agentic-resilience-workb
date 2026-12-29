import { MANUAL_SOURCE_METADATA_TIMEOUT_MS } from "@convex/resourcePolicy";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { expect, onTestFinished, vi } from "vitest";

export const secSubmissions =
    "https://data.sec.gov/submissions/CIK0001818201.json";
export const secFiling =
    "https://www.sec.gov/Archives/edgar/data/1818201/000095017025000001/filing.htm";

export function simulatePublisher(
    responseFor: (
        url: string,
        init?: RequestInit,
    ) => Response | Promise<Response>,
) {
    vi.mocked(requestPinnedPublicSource).mockImplementation(
        async (url, _address, options) => {
            options?.observeDispatch?.("unknown");
            const response = await responseFor(url, {
                headers: options?.headers,
                signal: options?.signal,
            });
            options?.observeDispatch?.("response_received");
            return response;
        },
    );
}

/** Expires the direct-read timeout while the publisher stays silent, before or after its headers. */
export function simulateSilentPublisher({
    afterHeaders = false,
    onTimeout,
}: {
    afterHeaders?: boolean;
    onTimeout?: () => void;
} = {}) {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const expiry = new AbortController();
    const clock = vi
        .spyOn(AbortSignal, "timeout")
        .mockImplementation((delay) =>
            delay === MANUAL_SOURCE_METADATA_TIMEOUT_MS
                ? expiry.signal
                : timeout(delay),
        );
    onTestFinished(() => clock.mockRestore());
    vi.mocked(requestPinnedPublicSource).mockImplementation(
        async (_url, _address, options) => {
            options?.observeDispatch?.("unknown");
            if (afterHeaders) options?.observeDispatch?.("response_received");
            onTimeout?.();
            expiry.abort(new DOMException("Timed out", "TimeoutError"));
            throw options?.signal?.reason;
        },
    );
}

/** Installs the same offline SEC response for the legacy and pinned transports. */
export function simulateSecRequests(fetch: typeof globalThis.fetch) {
    vi.stubGlobal("fetch", fetch);
    simulatePublisher(fetch);
}

export function simulateSec(filingStatus = 200) {
    simulatePublisher((url) => {
        if (url === secSubmissions)
            return Response.json({
                cik: "1818201",
                name: "Fixture issuer",
                tickers: ["FIX"],
                exchanges: ["NYSE"],
                filings: {
                    recent: {
                        accessionNumber: [
                            "0000950170-25-000002",
                            "0000950170-25-000001",
                        ],
                        form: ["8-K", "8-K"],
                        filingDate: ["2025-05-01", "2025-04-15"],
                        primaryDocument: ["filing.htm", "filing.htm"],
                        items: ["2.02,9.01", "1.01,7.01,9.01"],
                    },
                },
            });
        expect(url).toBe(secFiling);
        return new Response(
            "<html><body><p>Date of Report (Date of earliest event reported): April 9, 2025</p><p>On April 9, 2025, the issuer was notified that its export license was required.</p></body></html>",
            {
                status: filingStatus,
                headers: {
                    "content-type": "text/html",
                    ...(filingStatus === 302 ? { location: secFiling } : {}),
                },
            },
        );
    });
}
