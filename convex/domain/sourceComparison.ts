import { SOURCE_COMPARISON_MAX_FINDINGS } from "@convex/resourcePolicy";
import { z } from "zod";
import type { SourceQualification } from "./sourceQualification";
import {
    sourceFindingRequiresComparison,
    sourceFindingUsage,
} from "./sourceSelectionPolicy";

/** New secondary-source factual premises are checked alongside arguments and forecasts. */
export function sourceFindingNeedsComparison(
    finding: SourceQualification["findings"][number],
    limitations: SourceQualification["limitations"] = [],
    qualificationVersion?: string,
): finding is SourceQualification["findings"][number] & {
    kind:
        | "attributed_argument"
        | "forecast"
        | "asserted_fact"
        | "reported_outcome";
} {
    return (
        (qualificationVersion === "source-qualification-v3" ||
        qualificationVersion === "source-qualification-v4"
            ? finding.kind === "attributed_argument" ||
              finding.kind === "forecast"
            : sourceFindingRequiresComparison(finding)) &&
        (qualificationVersion === "source-qualification-v3" ||
            sourceFindingUsage(finding, "documentary", undefined, limitations)
                .usage !== "blocked")
    );
}

export const SOURCE_COMPARISON_VERSION = "targeted-source-comparison-v1";

const SOURCE_COMPARISON_DISPOSITIONS = [
    "no_conflict_observed",
    "possible_conflict",
    "inconclusive",
] as const;

export const sourceComparisonDispositionSchema = z.enum(
    SOURCE_COMPARISON_DISPOSITIONS,
);
export const sourceComparisonOutcomesSchema = z
    .array(
        z
            .object({
                findingIndex: z.number().int().nonnegative(),
                disposition: sourceComparisonDispositionSchema,
            })
            .strict(),
    )
    .max(SOURCE_COMPARISON_MAX_FINDINGS);
export type SourceComparisonDisposition = z.infer<
    typeof sourceComparisonDispositionSchema
>;
