import type { MutationCtx, QueryCtx } from "./_generated/server";
import { publicContextAllowanceValidator } from "./domain/workbenchContracts";
import {
    DEFAULT_PUBLIC_CONTEXT_BUDGET,
    DEFAULT_SOURCES_ENVELOPE,
    DEFAULT_SOURCES_PREPARATION_WINDOW_MINUTES,
    DEFAULT_WEB_PAGE_READER,
    SOURCES_ENVELOPE_MAX_ACQUISITIONS,
    SOURCES_ENVELOPE_MAX_COUNT,
} from "./resourcePolicy";
import { sourcesEnvelopeValidator } from "./sourcesStartSettings";
import { type Infer, v } from "convex/values";

/** The fallback reader used after the publisher's own page, and the Firecrawl access mode it requests. */
export const webPageReaderSettingsValidator = v.object({
    fallback: v.union(v.literal("exa"), v.literal("firecrawl")),
    firecrawlAccess: v.union(v.literal("basic"), v.literal("automatic")),
});
export type WebPageReaderSettings = Infer<
    typeof webPageReaderSettingsValidator
>;

export const effectiveSettingsValidator = v.object({
    publicContextBudget: publicContextAllowanceValidator,
    sourcesEnvelope: sourcesEnvelopeValidator,
    sourcesPreparationWindowMinutes: v.number(),
    webPageReader: webPageReaderSettingsValidator,
});
export type EffectiveDeploymentSettings = Infer<
    typeof effectiveSettingsValidator
>;

export const deploymentSettingsPatchValidator = v.object({
    publicContextBudget: v.optional(publicContextAllowanceValidator),
    sourcesEnvelope: v.optional(sourcesEnvelopeValidator),
    sourcesPreparationWindowMinutes: v.optional(v.number()),
    webPageReader: v.optional(webPageReaderSettingsValidator),
});
export type DeploymentSettingsPatch = Infer<
    typeof deploymentSettingsPatchValidator
>;

export const deploymentSettingsDefaults: EffectiveDeploymentSettings = {
    publicContextBudget: { ...DEFAULT_PUBLIC_CONTEXT_BUDGET },
    sourcesEnvelope: { ...DEFAULT_SOURCES_ENVELOPE },
    sourcesPreparationWindowMinutes: DEFAULT_SOURCES_PREPARATION_WINDOW_MINUTES,
    webPageReader: { ...DEFAULT_WEB_PAGE_READER },
};

function validCount(value: number): boolean {
    return (
        Number.isSafeInteger(value) &&
        value >= 1 &&
        value <= SOURCES_ENVELOPE_MAX_COUNT
    );
}

/** The same bounds the deleted deployment-variable parsers enforced, now applied at the admin write boundary. */
export function invalidDeploymentSettingsReason(
    settings: DeploymentSettingsPatch,
): string | undefined {
    if (
        settings.publicContextBudget &&
        !validCount(settings.publicContextBudget.searches)
    )
        return "public context searches must be an integer between 1 and 160";
    if (
        settings.publicContextBudget &&
        !validCount(settings.publicContextBudget.readings)
    )
        return "public context readings must be an integer between 1 and 160";
    if (settings.sourcesEnvelope) {
        const envelope = settings.sourcesEnvelope;
        const counts = [
            envelope.maxNeeds,
            envelope.initialSearches,
            envelope.complementSearches,
            envelope.acquisitions,
            envelope.controls,
        ];
        if (counts.some((count) => !validCount(count)))
            return "every Source preparation envelope count including acquisitions must be an integer between 1 and 160";
        if (envelope.acquisitions > SOURCES_ENVELOPE_MAX_ACQUISITIONS)
            return "Source preparation envelope acquisitions must be at most 60";
    }
    if (settings.sourcesPreparationWindowMinutes !== undefined) {
        const window = settings.sourcesPreparationWindowMinutes;
        if (
            !Number.isSafeInteger(window) ||
            window < 1 ||
            !Number.isSafeInteger(window * 60_000)
        )
            return "the Source preparation window must be a positive integer number of minutes";
    }
    return undefined;
}

export async function readDeploymentSettingsRow(ctx: QueryCtx | MutationCtx) {
    return ctx.db
        .query("deploymentSettings")
        .withIndex("by_key", (builder) => builder.eq("key", "global"))
        .unique();
}

/**
 * The one effective-settings reader for budgets frozen at dossier creation or
 * research start: the administrator value when present, otherwise the code
 * default owned by the resource policy. Kept free of admin/auth imports so
 * execution hot-path modules can read it.
 */
export async function readEffectiveDeploymentSettings(
    ctx: QueryCtx | MutationCtx,
): Promise<EffectiveDeploymentSettings & { revision: number }> {
    const row = await readDeploymentSettingsRow(ctx);
    return {
        publicContextBudget:
            row?.publicContextBudget ??
            deploymentSettingsDefaults.publicContextBudget,
        sourcesEnvelope:
            row?.sourcesEnvelope ?? deploymentSettingsDefaults.sourcesEnvelope,
        sourcesPreparationWindowMinutes:
            row?.sourcesPreparationWindowMinutes ??
            deploymentSettingsDefaults.sourcesPreparationWindowMinutes,
        webPageReader:
            row?.webPageReader ?? deploymentSettingsDefaults.webPageReader,
        revision: row?.revision ?? 0,
    };
}
