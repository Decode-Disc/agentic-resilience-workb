import type { Id } from "./_generated/dataModel";
import {
    MAX_HISTORICAL_SOURCE_CANDIDATES,
    SOURCE_CANDIDATE_LIMIT,
} from "./resourcePolicy";

/** A prepared dossier keeps the historical candidate limit; initial discovery uses the constant limit. */
export function sourceDossierCandidateLimit(
    preparationId?: Id<"sourceSelectionProposalRebuilds">,
): number {
    return preparationId
        ? MAX_HISTORICAL_SOURCE_CANDIDATES
        : SOURCE_CANDIDATE_LIMIT;
}
