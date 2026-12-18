import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import { executionError } from "@convex/execution/errors";
import type { ExecutionErrorCode } from "@convex/execution/refusalCodes";
import { CONVEX_MAX_DOCUMENT_BYTES } from "@convex/resourcePolicy";
import type { WithoutSystemFields } from "convex/server";
import { getDocumentSize, type Value } from "convex/values";

export type AiTaskResultInsert = WithoutSystemFields<Doc<"aiTaskResults">>;

/**
 * Verifies that an `aiTaskResults` document fits within Convex's 1 MiB document ceiling
 * before persisting or committing paid upstream work that depends on storing it.
 */
export function assertAiTaskResultFitsDocumentLimit(
    record: AiTaskResultInsert | Record<string, Value>,
    errorCode: ExecutionErrorCode = "ai_task_result_capacity",
): void {
    if (
        getDocumentSize(record as Record<string, Value>) >
        CONVEX_MAX_DOCUMENT_BYTES
    )
        throw executionError(errorCode);
}

/** Single persistence boundary for `aiTaskResults`, enforcing Convex's document byte limit. */
export async function insertAiTaskResult(
    ctx: Pick<MutationCtx, "db">,
    record: AiTaskResultInsert,
    errorCode: ExecutionErrorCode = "ai_task_result_capacity",
): Promise<Id<"aiTaskResults">> {
    assertAiTaskResultFitsDocumentLimit(record, errorCode);
    return ctx.db.insert("aiTaskResults", record);
}

/** Updates an `aiTaskResults` document's `output` after verifying the resulting document fits within 1 MiB. */
export async function patchAiTaskResultOutput(
    ctx: Pick<MutationCtx, "db">,
    id: Id<"aiTaskResults">,
    output: AiTaskResultInsert["output"],
    errorCode: ExecutionErrorCode = "ai_task_result_capacity",
): Promise<void> {
    const existing = await ctx.db.get(id);
    if (!existing) throw executionError("ai_task_result_unavailable");
    assertAiTaskResultFitsDocumentLimit({ ...existing, output }, errorCode);
    await ctx.db.patch(id, { output });
}
