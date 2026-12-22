import type { Id } from "./_generated/dataModel";
import {
    internalMutation,
    internalQuery,
    mutation,
    query,
    type MutationCtx,
} from "./_generated/server";
import { requireAdmin } from "./administrationAuthority";
import {
    deploymentSettingsDefaults,
    deploymentSettingsPatchValidator,
    effectiveSettingsValidator,
    invalidDeploymentSettingsReason,
    readDeploymentSettingsRow,
    readEffectiveDeploymentSettings,
    type DeploymentSettingsPatch,
} from "./deploymentSettingsEffective";
import { executionError } from "./execution/errors";
import {
    MAX_AUDIT_REASON_CHARS,
    MIN_AUDIT_REASON_CHARS,
} from "./resourcePolicy";
import { v } from "convex/values";

/** Settings fields a patch actually carries, in schema order. Absent fields stay absent on the row so they keep resolving to the code default. */
function changedSettingFields(settings: DeploymentSettingsPatch): string[] {
    const fields: string[] = [];
    if (settings.publicContextBudget !== undefined)
        fields.push("publicContextBudget");
    if (settings.sourcesEnvelope !== undefined) fields.push("sourcesEnvelope");
    if (settings.sourcesPreparationWindowMinutes !== undefined)
        fields.push("sourcesPreparationWindowMinutes");
    if (settings.webPageReader !== undefined) fields.push("webPageReader");
    return fields;
}

async function writeSettings(
    ctx: MutationCtx,
    args: {
        settings: DeploymentSettingsPatch;
        updatedByVisitorId?: Id<"visitors">;
        reason?: string;
    },
) {
    if (changedSettingFields(args.settings).length === 0)
        throw new Error(
            "Deployment settings changes must include at least one setting",
        );
    const invalid = invalidDeploymentSettingsReason(args.settings);
    if (invalid) throw new Error(`Invalid deployment settings: ${invalid}`);
    const row = await readDeploymentSettingsRow(ctx);
    const revision = (row?.revision ?? 0) + 1;
    const value = {
        key: "global" as const,
        ...(args.settings.publicContextBudget
            ? { publicContextBudget: args.settings.publicContextBudget }
            : {}),
        ...(args.settings.sourcesEnvelope
            ? { sourcesEnvelope: args.settings.sourcesEnvelope }
            : {}),
        ...(args.settings.sourcesPreparationWindowMinutes !== undefined
            ? {
                  sourcesPreparationWindowMinutes:
                      args.settings.sourcesPreparationWindowMinutes,
              }
            : {}),
        ...(args.settings.webPageReader
            ? { webPageReader: args.settings.webPageReader }
            : {}),
        revision,
        ...(args.updatedByVisitorId
            ? { updatedByVisitorId: args.updatedByVisitorId }
            : {}),
        ...(args.reason ? { reason: args.reason } : {}),
        updatedAt: Date.now(),
    };
    if (row) await ctx.db.patch(row._id, value);
    else await ctx.db.insert("deploymentSettings", value);
    const effective = await readEffectiveDeploymentSettings(ctx);
    return {
        revision: effective.revision,
        publicContextBudget: effective.publicContextBudget,
        sourcesEnvelope: effective.sourcesEnvelope,
        sourcesPreparationWindowMinutes:
            effective.sourcesPreparationWindowMinutes,
        webPageReader: effective.webPageReader,
    };
}

const effectiveViewValidator = v.object({
    ...effectiveSettingsValidator.fields,
    revision: v.number(),
});

export const get = query({
    args: {},
    returns: v.object({
        ...effectiveSettingsValidator.fields,
        defaults: effectiveSettingsValidator,
        revision: v.number(),
        updatedByVisitorId: v.optional(v.id("visitors")),
        reason: v.optional(v.string()),
        updatedAt: v.optional(v.number()),
    }),
    handler: async (ctx) => {
        await requireAdmin(ctx);
        const row = await readDeploymentSettingsRow(ctx);
        const effective = await readEffectiveDeploymentSettings(ctx);
        return {
            publicContextBudget: effective.publicContextBudget,
            sourcesEnvelope: effective.sourcesEnvelope,
            sourcesPreparationWindowMinutes:
                effective.sourcesPreparationWindowMinutes,
            webPageReader: effective.webPageReader,
            defaults: deploymentSettingsDefaults,
            revision: effective.revision,
            updatedByVisitorId: row?.updatedByVisitorId,
            reason: row?.reason,
            updatedAt: row?.updatedAt,
        };
    },
});

export const update = mutation({
    args: {
        expectedRevision: v.number(),
        settings: deploymentSettingsPatchValidator,
        reason: v.string(),
    },
    returns: effectiveViewValidator,
    handler: async (ctx, args) => {
        const admin = await requireAdmin(ctx);
        const reason = args.reason.trim();
        if (
            reason.length < MIN_AUDIT_REASON_CHARS ||
            reason.length > MAX_AUDIT_REASON_CHARS
        )
            throw new Error(
                `Deployment settings changes require a reason of ${MIN_AUDIT_REASON_CHARS} to ${MAX_AUDIT_REASON_CHARS} characters`,
            );
        const current = await readEffectiveDeploymentSettings(ctx);
        if (
            !Number.isSafeInteger(args.expectedRevision) ||
            args.expectedRevision < 0 ||
            args.expectedRevision !== current.revision
        )
            throw executionError("version_conflict");
        const written = await writeSettings(ctx, {
            settings: args.settings,
            updatedByVisitorId: admin._id,
            reason,
        });
        await ctx.db.insert("auditEvents", {
            actor: { type: "visitor", visitorId: admin._id },
            action: "deployment_settings_changed",
            targetType: "deployment_settings",
            targetId: "global",
            reason: `${reason} (changed: ${changedSettingFields(args.settings).join(", ")})`,
            occurredAt: Date.now(),
        });
        return written;
    },
});

/** Read-only settings view for Node actions that choose a reader at the next page read. */
export const effectiveForExecution = internalQuery({
    args: {},
    returns: effectiveSettingsValidator,
    handler: async (ctx) => {
        const effective = await readEffectiveDeploymentSettings(ctx);
        return {
            publicContextBudget: effective.publicContextBudget,
            sourcesEnvelope: effective.sourcesEnvelope,
            sourcesPreparationWindowMinutes:
                effective.sourcesPreparationWindowMinutes,
            webPageReader: effective.webPageReader,
        };
    },
});

/** Test and E2E fixture boundary: writes the same validated singleton without an administrator identity. */
export const setForTest = internalMutation({
    args: {
        settings: deploymentSettingsPatchValidator,
        reason: v.optional(v.string()),
    },
    returns: effectiveViewValidator,
    handler: async (ctx, args) =>
        writeSettings(ctx, { settings: args.settings, reason: args.reason }),
});
