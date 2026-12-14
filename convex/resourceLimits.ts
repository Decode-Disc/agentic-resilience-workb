import type { Id } from "./_generated/dataModel";
import { env } from "./_generated/server";
import { executionError } from "./execution/errors";
import {
    MAX_HISTORICAL_SOURCE_CANDIDATES,
    SOURCE_CANDIDATE_LIMIT,
} from "./resourcePolicy";
import { SOURCES_START_SETTINGS } from "./sourcesStartSettings";

/** A prepared dossier keeps the historical candidate limit; initial discovery uses the constant limit. */
export function sourceDossierCandidateLimit(
    preparationId?: Id<"sourceSelectionProposalRebuilds">,
): number {
    return preparationId
        ? MAX_HISTORICAL_SOURCE_CANDIDATES
        : SOURCE_CANDIDATE_LIMIT;
}

/**
 * Sources paid-work window per preparation and per Continue.
 * Unit: minutes (returned in milliseconds). Source: deployment setting
 * `SOURCES_PREPARATION_WINDOW_MINUTES`. Exhaustion: triggers the recoverable
 * time-limit decision when remaining capacity admits continuation, or settles
 * with limits otherwise.
 */
export function sourcePreparationWindowMs(): number {
    const windowMs = SOURCES_START_SETTINGS.SOURCES_PREPARATION_WINDOW_MINUTES(
        env.SOURCES_PREPARATION_WINDOW_MINUTES,
    );
    if (windowMs === undefined)
        throw executionError("sources_configuration_unavailable");
    return windowMs;
}
