import type { DataModel, Doc, Id } from "@convex/_generated/dataModel";
import type { GenericDatabaseReader } from "convex/server";
import { v } from "convex/values";
import { sha256Hex } from "./hashing";
import type { ResearchPlanQuery } from "./researchPlan";
import { sourceCoverageRoleValidator } from "./sourceCoverageRole";
import { sourcePreparationError } from "./sourcePreparationAuthority";
import {
    type SourceCoverageRole,
    sourceFamilyValidator,
} from "./sourceSelectionPolicy";

export const coverageRoleValidator = sourceCoverageRoleValidator;

/** Stored object key order cannot create another logical search or retry allowance. */
export function supplementalSearchInputHash(
    query: Omit<ResearchPlanQuery, "dimensionKeys" | "discoveryIntent"> & {
        dimensionKeys: string[];
        discoveryIntent?: string;
    },
) {
    return sha256Hex(
        JSON.stringify([
            query.query,
            query.category,
            query.discoveryIntent ?? null,
            query.includeDomains ?? [],
            query.dimensionKeys,
        ]),
    );
}

/** Retains historical first-attempt keys while identifying a separately reserved retry receipt. */
export function supplementalSearchOperationKey(
    supplementId: string,
    queryIndex: number,
    attempt = 1,
) {
    return `supplement:${supplementId}:query:${queryIndex}${attempt > 1 ? `:attempt:${attempt}` : ""}`;
}

/** Reads historical supplement attempts for review, including receipts created before input hashing. */
export async function readSupplementalSearchAttempts(
    db: GenericDatabaseReader<DataModel>,
    runId: Id<"researchRuns">,
    supplement: Doc<"sourceSelectionProposalRebuilds">,
    queryIndex: number,
) {
    const query = supplement.supplementQueries?.[queryIndex];
    if (supplement.runId !== runId || !query)
        throw sourcePreparationError("supplement_invalid");
    const calls = await db
        .query("providerCalls")
        .withIndex("by_run_operation_input_and_attempt", (q) =>
            q
                .eq("runId", runId)
                .eq("operation", "source_supplement_search")
                .eq("inputHash", supplementalSearchInputHash(query)),
        )
        .take(3);
    const legacy = await db
        .query("providerCalls")
        .withIndex("by_operation_key", (q) =>
            q.eq(
                "operationKey",
                supplementalSearchOperationKey(supplement._id, queryIndex),
            ),
        )
        .first();
    if (legacy && !legacy.inputHash) {
        if (
            legacy.runId !== runId ||
            legacy.operation !== "source_supplement_search"
        )
            throw sourcePreparationError("supplement_invalid");
        calls.push(legacy);
    }
    return calls;
}
export const discoveryFamilyValidator = sourceFamilyValidator;
export const recoveryTargetValidator = v.union(
    v.object({ kind: v.literal("failed_discovery") }),
    v.object({ kind: v.literal("coverage"), role: coverageRoleValidator }),
);
export const recoveryReasonValidator = v.union(
    v.literal("no_new_candidates"),
    v.literal("capacity_reached"),
    v.literal("cooldown"),
    v.literal("in_progress"),
    v.literal("unavailable"),
    v.literal("request_rejected"),
);
export type RecoveryTarget =
    | { kind: "failed_discovery" }
    | { kind: "coverage"; role: SourceCoverageRole };

export class DiscoveryRequestError extends Error {
    constructor(
        readonly code: string,
        readonly retryable: boolean,
        readonly retryAfterAt?: number,
    ) {
        super(code);
        this.name = "DiscoveryRequestError";
    }
}
