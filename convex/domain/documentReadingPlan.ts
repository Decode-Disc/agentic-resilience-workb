import { MAX_EXA_TEXT_CHARACTERS } from "@convex/resourcePolicy";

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
    | AnalystReadingStep;

export type AnalystReadingStep = "reading_direct" | "reading_exa_fallback";

export function hasAnalystSourceProvenance(source: {
    origin: string;
    category: string;
}) {
    return (
        source.origin === "analyst_url" ||
        source.category === "analyst_supplied"
    );
}

export function readingEntryForOrigin(origin: "sec" | "exa" | "analyst_url") {
    return origin === "sec"
        ? "sec_filing"
        : origin === "exa"
          ? "exa_candidate"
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
        case "exa_candidate":
            return ["exa_contents"];
        case "analyst_page":
            return ["reading_direct", "reading_exa_fallback"];
    }
}

export const exaReadOptions = {
    text: { maxCharacters: MAX_EXA_TEXT_CHARACTERS },
};

export function isAnalystReadingStep(
    step: string | undefined,
): step is AnalystReadingStep {
    return step === "reading_direct" || step === "reading_exa_fallback";
}

export function analystReadingInput(step: AnalystReadingStep, url: string) {
    return step === "reading_direct"
        ? url
        : { urls: [url], options: exaReadOptions };
}

export function analystReadingProvider(step: AnalystReadingStep) {
    return step === "reading_direct"
        ? ({
              service: "url_metadata",
              operation: "retrieve_public_document",
          } as const)
        : ({ service: "exa", operation: "get_contents" } as const);
}

export function qualifiesForExaFallback(
    dispatchOutcome: string | undefined,
    errorCode: string | undefined,
) {
    return (
        dispatchOutcome === "response_received" &&
        (errorCode === "publisher_refused" ||
            errorCode === "unsupported_representation")
    );
}
