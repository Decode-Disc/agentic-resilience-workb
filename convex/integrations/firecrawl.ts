"use node";

import type { ObserveProviderDispatch } from "@convex/domain/sourcePreparationAuthority";
import { MAX_APPROVED_SOURCE_BYTES } from "@convex/resourcePolicy";
import { FirecrawlClient, SdkError } from "firecrawl";

/** Identity of the Firecrawl reader's own representation; independent of the publisher and Exa versions. */
export const FIRECRAWL_RETRIEVAL_VERSION = "firecrawl-scrape-v1";

/** The page Firecrawl returned, with what it reported about the request. */
export type FirecrawlScrapedPage = {
    rawHtml: string;
    finalUrl?: string;
    statusCode?: number;
    contentType?: string;
    creditsUsed?: number;
    proxyUsed?: string;
    /** Firecrawl reported that the page it returned is not the whole document. */
    partial: boolean;
    /** A notice Firecrawl attached; it does not by itself mean the content is incomplete. */
    warning?: string;
};

export class FirecrawlPageError extends Error {
    constructor(
        message: string,
        readonly errorCode: string,
        readonly httpStatus?: number,
        readonly retryAfterAt?: number,
        /** What Firecrawl reported charging for the refused page. */
        readonly creditsUsed?: number,
        readonly proxyUsed?: string,
    ) {
        super(message);
        this.name = "FirecrawlPageError";
    }
}

export type FirecrawlScrapeClient = {
    scrapePage(
        url: string,
        options: {
            proxy: "basic" | "auto";
            timeoutMs: number;
            signal: AbortSignal;
            observeDispatch: ObserveProviderDispatch;
        },
    ): Promise<FirecrawlScrapedPage>;
};

const HTML_TYPES = ["text/html", "application/xhtml+xml"];

function mediaType(contentType: string | undefined) {
    return (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

function failedStatus(status: number) {
    return status >= 400;
}

/**
 * The official Firecrawl SDK, with no transport of our own.
 *
 * `maxRetries: 1` is one attempt, and `autoResume: false` disables the SDK's
 * resumption, so the provider-call ledger alone decides when to call again.
 * The SDK accepts no cancellation signal: when ours ends first, the late
 * result is ignored and the attempt stays an unknown outcome.
 */
export function createFirecrawlScrapeClient(
    apiKey: string,
): FirecrawlScrapeClient {
    const client = new FirecrawlClient({ apiKey, maxRetries: 1 });
    return {
        async scrapePage(url, { proxy, timeoutMs, signal, observeDispatch }) {
            observeDispatch("unknown");
            const request = client.scrape(url, {
                formats: ["rawHtml"],
                // The reading time is recorded, so an older indexed copy is not evidence.
                maxAge: 0,
                storeInCache: false,
                proxy,
                timeout: timeoutMs,
                autoResume: false,
            });
            let onAbort: (() => void) | undefined;
            const aborted = new Promise<never>((_, reject) => {
                onAbort = () => reject(signal.reason);
                if (signal.aborted) onAbort();
                else signal.addEventListener("abort", onAbort, { once: true });
            });
            let document: Awaited<typeof request>;
            try {
                document = await Promise.race([request, aborted]);
            } catch (error) {
                if (signal.aborted)
                    throw new FirecrawlPageError(
                        "Firecrawl did not answer before the reading's time ended",
                        "publisher_unresponsive",
                    );
                if (error instanceof SdkError) {
                    const status = error.status;
                    throw new FirecrawlPageError(
                        error.message,
                        status ? `http_${status}` : "firecrawl_unavailable",
                        status,
                    );
                }
                throw error;
            } finally {
                if (onAbort) signal.removeEventListener("abort", onAbort);
            }
            observeDispatch("response_received");
            const metadata = document.metadata ?? {};
            const statusCode = metadata.statusCode;
            const { creditsUsed, proxyUsed } = metadata;
            if (statusCode !== undefined && failedStatus(statusCode))
                throw new FirecrawlPageError(
                    `Firecrawl reported page status ${statusCode}`,
                    "publisher_refused",
                    statusCode,
                    undefined,
                    creditsUsed,
                    proxyUsed,
                );
            const contentType = mediaType(metadata.contentType);
            if (
                !document.rawHtml ||
                (contentType && !HTML_TYPES.includes(contentType))
            )
                throw new FirecrawlPageError(
                    "Firecrawl did not return an HTML page",
                    "unsupported_representation",
                    undefined,
                    undefined,
                    creditsUsed,
                    proxyUsed,
                );
            const rawBytes = Buffer.byteLength(document.rawHtml, "utf8");
            if (rawBytes > MAX_APPROVED_SOURCE_BYTES)
                throw new FirecrawlPageError(
                    `Raw Firecrawl page byte length ${rawBytes} exceeds limit of ${MAX_APPROVED_SOURCE_BYTES} bytes`,
                    "response_too_large",
                    undefined,
                    undefined,
                    creditsUsed,
                    proxyUsed,
                );
            return {
                rawHtml: document.rawHtml,
                finalUrl: metadata.url,
                statusCode,
                contentType: contentType || undefined,
                creditsUsed,
                proxyUsed,
                // Firecrawl sets `partial` when requested content timed out; a warning
                // can also concern extraction or formatting.
                partial: metadata.partial === true,
                warning: document.warning?.trim() || undefined,
            };
        },
    };
}
