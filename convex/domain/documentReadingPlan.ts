import type { Doc } from "@convex/_generated/dataModel";
import {
    canonicalFramingUrl,
    secArchiveFiling,
} from "@convex/domain/framingUrls";
import { resolveDirectFilingUrl } from "@convex/domain/secUrls";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";

import { MAX_EXA_TEXT_CHARACTERS } from "@convex/resourcePolicy";

export type ReadingEntry = "sec_filing" | "exa_search_result" | "analyst_page";

export type ReadingTarget = {
    url: string;
    entry: ReadingEntry;
    sec?: { cik: string; accession: string; primaryDocument?: string };
    frozen?: { kind: "replay" | "simulation"; materialHash: string };
};

export type ReadingStep =
    | "index_lookup"
    | "index_download_on_miss"
    | "sec_filing_read"
    | WebPageReadingStep
    | typeof publicationDateStep;

/**
 * A request for the publication date of a page already read. It belongs to no
 * reading plan: its answer is never the document.
 */
export const publicationDateStep = "reading_publication_date";
export const publicationDateOperation = "read_publication_date";

/** The fallback readers run in this order; the publisher's own page always comes first. */
export type WebPageReadingStep =
    | "reading_direct"
    | "reading_firecrawl"
    | "reading_exa_fallback";
export type ReadingTransportStep = Exclude<
    ReadingStep,
    "index_lookup" | "index_download_on_miss"
>;

export type SourcesReadingScope = {
    preparationKey: string;
    sourceId: string;
    captureId: string;
};
type FramingReadingScope = { requestId: string };
type IndexReadingScope =
    | FramingReadingScope
    | Pick<SourcesReadingScope, "captureId">;
type ReadingLedgerIdentity = {
    service: "sec" | "exa" | "url_metadata" | "firecrawl";
    operation: string;
    stepKey: string;
    operationKey: string;
};

const origins = {
    sec_filing: "sec",
    exa_search_result: "exa",
    analyst_page: "analyst_url",
} as const;

export function originForReadingEntry(entry: ReadingEntry) {
    return origins[entry];
}

export function framingReadingEntry(
    reference: { confirmedSec?: ReadingTarget["sec"] },
    selectedSearchResult: boolean,
): ReadingEntry {
    return reference.confirmedSec
        ? "sec_filing"
        : selectedSearchResult
          ? "exa_search_result"
          : "analyst_page";
}

export function readingEntryForOrigin(origin: (typeof origins)[ReadingEntry]) {
    return origin === origins.sec_filing
        ? "sec_filing"
        : origin === origins.exa_search_result
          ? "exa_search_result"
          : "analyst_page";
}

/** Shared by execution and provider admission. Frozen material never needs a provider. */
export function readingPlan(
    target: Pick<ReadingTarget, "entry" | "frozen">,
): readonly ReadingStep[] {
    if (target.frozen) return [];
    switch (target.entry) {
        case "sec_filing":
            return [
                "index_lookup",
                "index_download_on_miss",
                "sec_filing_read",
            ];
        case "exa_search_result":
        case "analyst_page":
            return [
                "reading_direct",
                "reading_firecrawl",
                "reading_exa_fallback",
            ];
    }
}

const exaReadOptions = {
    text: { maxCharacters: MAX_EXA_TEXT_CHARACTERS },
};
/** Only a freshly fetched copy can know more than the reading already made. */
const exaDateOptions = { ...exaReadOptions, maxAgeHours: 0 };

export function isWebPageReadingStep(
    step: string | undefined,
): step is WebPageReadingStep {
    return (
        step === "reading_direct" ||
        step === "reading_firecrawl" ||
        step === "reading_exa_fallback"
    );
}

/** Canonical input stored in provider receipt hashes. */
export function readingStepInput(
    step: typeof publicationDateStep,
    target: { url: string },
): { urls: string[]; options: typeof exaDateOptions };
export function readingStepInput(
    step: ReadingTransportStep,
    target: Pick<ReadingTarget, "url" | "sec">,
):
    | string
    | { urls: string[]; options: typeof exaReadOptions }
    | { urls: string[]; options: typeof exaDateOptions }
    | { cik: string; accession: string; url: string }
    | undefined;
export function readingStepInput(
    step: ReadingTransportStep,
    target: Pick<ReadingTarget, "url" | "sec">,
) {
    const { url, sec } = target;
    switch (step) {
        case "reading_direct":
        case "reading_firecrawl":
            return url;
        case "reading_exa_fallback":
            return { urls: [url], options: exaReadOptions };
        case publicationDateStep:
            return { urls: [url], options: exaDateOptions };
        case "sec_filing_read":
            return (
                sec && {
                    cik: sec.cik,
                    accession: sec.accession,
                    url,
                }
            );
    }
}

export const readingTransports = {
    sec_filing_read: {
        service: "sec",
        operation: "retrieve_filing_html",
        framingStep: "sec_filing",
    },
    reading_direct: {
        service: "url_metadata",
        operation: "retrieve_public_document",
        framingStep: "reading_direct",
    },
    reading_firecrawl: {
        service: "firecrawl",
        operation: "scrape_page",
        framingStep: "reading_firecrawl",
    },
    reading_exa_fallback: {
        service: "exa",
        operation: "get_contents",
        framingStep: "reading_exa_fallback",
    },
    reading_publication_date: {
        service: "exa",
        operation: publicationDateOperation,
        framingStep: publicationDateStep,
    },
} as const satisfies Record<
    ReadingTransportStep,
    {
        service: string;
        operation: string;
        framingStep: string;
    }
>;

export const readingTransportSteps = Object.keys(
    readingTransports,
) as ReadingTransportStep[];

/** Operations that read a source document, as opposed to finding, indexing or assessing it. */
export function isSourceReadingOperation(operation: string) {
    return readingTransportSteps.some(
        (step) => readingTransports[step].operation === operation,
    );
}

export const filingIndexOperation = "refresh_filing_index";

export function filingIndexInputHash(cik: string, url: string) {
    return sha256Hex(stableStringify({ cik, url }));
}

function filingIndexOperationKey(scope: string, url: string) {
    return `${scope}:${filingIndexOperation}:${url}`;
}

export function filingIndexRequestIdentity(
    scope: string,
    cik: string,
    url: string,
) {
    return {
        operationKey: filingIndexOperationKey(scope, url),
        inputHash: filingIndexInputHash(cik, url),
    };
}

/** The ledger key formats are retained across worker versions and explicit recovery. */
export function readingStepIdentity(
    scope: FramingReadingScope,
    step: ReadingTransportStep,
    url?: string,
): ReadingLedgerIdentity;
export function readingStepIdentity(
    scope: SourcesReadingScope,
    step: ReadingTransportStep,
    url: string,
): ReadingLedgerIdentity;
export function readingStepIdentity(
    scope: IndexReadingScope,
    step: "index_download_on_miss",
    url: string,
): ReadingLedgerIdentity;
export function readingStepIdentity(
    scope: IndexReadingScope | SourcesReadingScope,
    step: ReadingTransportStep | "index_download_on_miss",
    url?: string,
): ReadingLedgerIdentity {
    const framing = "requestId" in scope;
    if (step === "index_download_on_miss") {
        if (url === undefined) throw new Error("Missing filing index URL");
        const keyScope = framing
            ? `workbench:${scope.requestId}`
            : `sources:capture:${scope.captureId}`;
        return {
            service: "sec",
            operation: filingIndexOperation,
            stepKey: framing
                ? "filing_index_framing_miss"
                : "filing_index_sources_miss",
            operationKey: filingIndexOperationKey(keyScope, url),
        } as const;
    }
    const transport = readingTransports[step];
    if (framing)
        return {
            service: transport.service,
            // Its own operation: it is not one of the lookup's counted readings.
            operation:
                step === publicationDateStep
                    ? publicationDateOperation
                    : "framing_context_read",
            stepKey: transport.framingStep,
            operationKey: `workbench:${scope.requestId}:${transport.framingStep}`,
        } as const;
    if (!("preparationKey" in scope) || url === undefined)
        throw new Error("Missing Sources reading identity");
    return {
        service: transport.service,
        operation: transport.operation,
        stepKey:
            isWebPageReadingStep(step) || step === publicationDateStep
                ? step
                : "source_preparation",
        operationKey: `${scope.preparationKey}:step:source_preparation:source:${scope.sourceId}:capture:${scope.captureId}:${transport.operation}:${url}`,
    } as const;
}

export function readingLedgerMatches(
    receipt: {
        operationKey: string;
        operation: string;
        service: string;
        stepKey?: string;
    },
    identity: ReadingLedgerIdentity,
) {
    return (
        receipt.operationKey === identity.operationKey &&
        receipt.operation === identity.operation &&
        receipt.service === identity.service &&
        receipt.stepKey === identity.stepKey
    );
}

export function sourcesReadingInputHash(
    step: ReadingTransportStep,
    url: string,
    captureInputHash: string,
) {
    return isWebPageReadingStep(step) || step === publicationDateStep
        ? sha256Hex(
              stableStringify({
                  acquisitionInputHash: captureInputHash,
                  input: readingStepInput(step, { url }),
              }),
          )
        : captureInputHash;
}

export function secReadingUrl(target: ReadingTarget) {
    const sec = target.sec;
    if (!sec) return undefined;
    return (
        resolveDirectFilingUrl(target.url) ??
        (sec.primaryDocument
            ? `https://www.sec.gov/Archives/edgar/data/${sec.cik.replace(/^0+/u, "")}/${sec.accession.replaceAll("-", "")}/${sec.primaryDocument}`
            : undefined)
    );
}

/** The one URL a public web page is read at, however it arrived or was stored. */
export function webPageReadingUrl(url: string) {
    return canonicalFramingUrl(url) ?? url;
}

export function sourcesReadingUrl(
    target: ReadingTarget,
    capture: { resolvedUrl?: string },
) {
    return target.entry === "sec_filing"
        ? (capture.resolvedUrl ?? secReadingUrl(target))
        : webPageReadingUrl(target.url);
}

/** Older captures may only have retained the resolved filing URL in their receipt. */
export function retainedSecReadingUrl(operationKey: string) {
    const marker = `:${readingTransports.sec_filing_read.operation}:`;
    const boundary = operationKey.lastIndexOf(marker);
    return boundary === -1
        ? undefined
        : operationKey.slice(boundary + marker.length);
}

/**
 * Publisher-side failures that leave the same page readable through Exa.
 * URL-policy, deadline, cancellation and authority failures never qualify.
 */
const exaFallbackErrorCodes = new Set([
    "publisher_refused",
    "publisher_unresponsive",
    "unsupported_representation",
    "source_redirect_unavailable",
    "source_read_unavailable",
]);

export function qualifiesForExaFallback(
    dispatchOutcome: string | undefined,
    errorCode: string | undefined,
) {
    return (
        (dispatchOutcome === "unknown" ||
            dispatchOutcome === "response_received") &&
        errorCode !== undefined &&
        exaFallbackErrorCodes.has(errorCode)
    );
}

export function confirmedFramingFiling(canonicalUrl: string, cik: string) {
    const filing = secArchiveFiling(canonicalUrl);
    return filing?.cik === cik.replace(/^0+/u, "") ? filing : undefined;
}

/** Classifies a URL before it becomes a stored source. */
export function readingEntry(
    url: string,
    cik: string,
    provenance: "exa_search_result" | "analyst",
): ReadingEntry {
    if (confirmedFramingFiling(url, cik)) return "sec_filing";
    return provenance === "analyst" ? "analyst_page" : "exa_search_result";
}

/** Resolves identity for an existing row without changing its retrieval channel. */
export function storedReadingTarget(
    source: Pick<
        Doc<"sources">,
        "canonicalUrl" | "origin" | "secAccessionNumber" | "secPrimaryDocument"
    >,
    cik: string,
): ReadingTarget {
    const url = source.canonicalUrl;
    const entry = readingEntryForOrigin(source.origin);
    if (entry !== "sec_filing") return { url, entry };
    const recovered = confirmedFramingFiling(url, cik);
    const accession = source.secAccessionNumber ?? recovered?.accession;
    const primaryDocument =
        source.secPrimaryDocument ??
        (recovered ? new URL(url).pathname.split("/").pop() : undefined);
    return {
        url,
        entry,
        ...(accession && primaryDocument
            ? { sec: { cik, accession, primaryDocument } }
            : {}),
    };
}
