import { canonicalFramingUrl } from "@convex/domain/framingUrls";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { secSubmissionsUrl } from "@convex/integrations/sec";
import { resolveDirectFilingUrl } from "@convex/integrations/secEvidence";
import {
    MAX_EXA_TEXT_CHARACTERS,
    MAX_OPERATION_RESULT_BYTES,
    SOURCES_MAX_EVIDENCE_REFERENCES,
} from "@convex/resourcePolicy";

export type ReadingEntry = "sec_filing" | "exa_candidate" | "analyst_page";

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
    | "exa_contents"
    | "exa_contents_batch"
    | AnalystReadingStep;

export type AnalystReadingStep = "reading_direct" | "reading_exa_fallback";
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
    service: "sec" | "exa" | "url_metadata";
    operation: string;
    stepKey: string;
    operationKey: string;
};

const origins = {
    sec_filing: "sec",
    exa_candidate: "exa",
    analyst_page: "analyst_url",
} as const;

export function originForReadingEntry(entry: ReadingEntry) {
    return origins[entry];
}

export function framingReadingEntry(
    reference: { confirmedSec?: ReadingTarget["sec"] },
    selectedCandidate: boolean,
): ReadingEntry {
    return reference.confirmedSec
        ? "sec_filing"
        : selectedCandidate
          ? "exa_candidate"
          : "analyst_page";
}

export function readingEntryForOrigin(origin: (typeof origins)[ReadingEntry]) {
    return origin === origins.sec_filing
        ? "sec_filing"
        : origin === origins.exa_candidate
          ? "exa_candidate"
          : "analyst_page";
}

/** Shared by execution and provider admission. Frozen material never needs a provider. */
export function readingPlan(
    target: Pick<ReadingTarget, "entry" | "frozen"> | { entry: "exa_batch" },
): readonly ReadingStep[] {
    if ("frozen" in target && target.frozen) return [];
    switch (target.entry) {
        case "sec_filing":
            return [
                "index_lookup",
                "index_download_on_miss",
                "sec_filing_read",
            ];
        case "exa_candidate":
            return ["exa_contents"];
        case "exa_batch":
            return ["exa_contents_batch"];
        case "analyst_page":
            return ["reading_direct", "reading_exa_fallback"];
    }
}

const exaReadOptions = {
    text: { maxCharacters: MAX_EXA_TEXT_CHARACTERS },
};

// Leave room for JSON escaping and reference metadata in the shared result.
export const framingContextExcerptCharacters = Math.floor(
    MAX_OPERATION_RESULT_BYTES / (8 * SOURCES_MAX_EVIDENCE_REFERENCES),
);

export function isAnalystReadingStep(
    step: string | undefined,
): step is AnalystReadingStep {
    return step === "reading_direct" || step === "reading_exa_fallback";
}

type SingleReadingStep = Exclude<ReadingTransportStep, "exa_contents_batch">;

/** Canonical input stored in provider receipt hashes. */
export function readingStepInput(
    step: "exa_contents_batch",
    target: { urls: string[] },
): { urls: string[]; options: typeof exaReadOptions };
export function readingStepInput(
    step: SingleReadingStep | "sec_submissions",
    target: Pick<ReadingTarget, "url" | "sec">,
):
    | string
    | { urls: string[]; options: typeof exaReadOptions }
    | { cik: string; accession: string; url: string }
    | undefined;
export function readingStepInput(
    step: ReadingTransportStep | "sec_submissions",
    target: Pick<ReadingTarget, "url" | "sec"> | { urls: string[] },
) {
    if ("urls" in target)
        return {
            urls: target.urls,
            options: {
                text: { maxCharacters: framingContextExcerptCharacters },
            },
        };
    const { url, sec } = target;
    switch (step) {
        case "reading_direct":
            return url;
        case "exa_contents":
        case "reading_exa_fallback":
            return { urls: [url], options: exaReadOptions };
        case "sec_filing_read":
        case "sec_submissions":
            return (
                sec && {
                    cik: sec.cik,
                    accession: sec.accession,
                    url:
                        step === "sec_submissions"
                            ? secSubmissionsUrl(sec.cik)
                            : url,
                }
            );
    }
}

const exaContentsTransport = {
    service: "exa",
    operation: "get_contents",
    framingStep: "framing_context_read",
} as const;

export const readingTransports = {
    sec_filing_read: {
        service: "sec",
        operation: "retrieve_filing_html",
        framingStep: "sec_filing",
    },
    exa_contents: exaContentsTransport,
    // Query verifications used this ledger identity before batch reads had their own plan step.
    exa_contents_batch: exaContentsTransport,
    reading_direct: {
        service: "url_metadata",
        operation: "retrieve_public_document",
        framingStep: "reading_direct",
    },
    reading_exa_fallback: {
        service: "exa",
        operation: "get_contents",
        framingStep: "reading_exa_fallback",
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
            operation: "framing_context_read",
            stepKey: transport.framingStep,
            operationKey: `workbench:${scope.requestId}:${transport.framingStep}`,
        } as const;
    if (!("preparationKey" in scope) || url === undefined)
        throw new Error("Missing Sources reading identity");
    return {
        service: transport.service,
        operation: transport.operation,
        stepKey: isAnalystReadingStep(step) ? step : "source_preparation",
        operationKey: `${scope.preparationKey}:step:source_preparation:source:${scope.sourceId}:capture:${scope.captureId}:${transport.operation}:${url}`,
    } as const;
}

/** Identity used only to settle publisher reads admitted before reading_direct. */
export function legacyFramingDirectReadingIdentity({
    requestId,
}: FramingReadingScope): ReadingLedgerIdentity {
    return {
        service: "url_metadata",
        operation: "framing_context_read",
        stepKey: "framing_context_read",
        operationKey: `workbench:${requestId}:framing_context_read`,
    };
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
    return isAnalystReadingStep(step)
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

export function sourcesReadingUrl(
    target: ReadingTarget,
    capture: { resolvedUrl?: string },
) {
    return target.entry === "sec_filing"
        ? (capture.resolvedUrl ?? secReadingUrl(target))
        : target.entry === "analyst_page"
          ? target.url
          : canonicalFramingUrl(target.url);
}

/** Older captures may only have retained the resolved filing URL in their receipt. */
export function retainedSecReadingUrl(operationKey: string) {
    const marker = `:${readingTransports.sec_filing_read.operation}:`;
    const boundary = operationKey.lastIndexOf(marker);
    return boundary === -1
        ? undefined
        : operationKey.slice(boundary + marker.length);
}

/** A publisher that refuses, serves an unsupported type or times out leaves the page readable through Exa. */
export function qualifiesForExaFallback(
    dispatchOutcome: string | undefined,
    errorCode: string | undefined,
) {
    if (errorCode === "publisher_unresponsive")
        return (
            dispatchOutcome === "unknown" ||
            dispatchOutcome === "response_received"
        );
    return (
        dispatchOutcome === "response_received" &&
        (errorCode === "publisher_refused" ||
            errorCode === "unsupported_representation")
    );
}
