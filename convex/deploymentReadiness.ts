import { v } from "convex/values";
import { internalQuery, type QueryCtx, query } from "./_generated/server";
import { requireAdmin } from "./administrationAuthority";
import { readEffectiveDeploymentSettings } from "./deploymentSettingsEffective";
import { isExaConfigured } from "./integrations/exaConfiguration";
import { isFirecrawlConfigured } from "./integrations/firecrawlConfiguration";
import { isOpenRouterConfigured } from "./integrations/openRouterConfiguration";
import {
    missingPreviewVariables,
    previewServiceConfigured,
} from "./integrations/previewConfiguration";
import { secIdentityConfigured } from "./integrations/sec";
import { findAdmittedVisitor } from "./runWorkspace";

const analystCapabilityValidator = v.union(
    v.literal("workbench_agent"),
    v.literal("public_context_search"),
    v.literal("sources_mission"),
    v.literal("documentary_qualification"),
    v.literal("source_previews"),
);

/** The optional fallback page reader is administrator-only: Exa keeps reading pages without it. */
const capabilityValidator = v.union(
    ...analystCapabilityValidator.members,
    v.literal("firecrawl_reader"),
);

const causeValidator = v.union(
    v.literal("paid_work_off"),
    v.literal("missing_model_key"),
    v.literal("missing_search_key"),
    v.literal("missing_sec_identity"),
    v.literal("missing_preview_service"),
    v.literal("missing_reader_key"),
);

const readinessEntryValidator = v.object({
    capability: capabilityValidator,
    status: v.union(
        v.literal("ready"),
        v.literal("blocked"),
        v.literal("skipped"),
    ),
    cause: v.union(causeValidator, v.null()),
    variables: v.array(v.string()),
    missingVariables: v.array(v.string()),
});

type Capability =
    | "workbench_agent"
    | "public_context_search"
    | "sources_mission"
    | "documentary_qualification"
    | "source_previews"
    | "firecrawl_reader";
type Cause =
    | "paid_work_off"
    | "missing_model_key"
    | "missing_search_key"
    | "missing_sec_identity"
    | "missing_preview_service"
    | "missing_reader_key";

const MODEL_VARIABLE = "OPENROUTER_API_KEY";
const SEARCH_VARIABLE = "EXA_API_KEY";
const SEC_VARIABLE = "SEC_USER_AGENT";
const FIRECRAWL_VARIABLE = "FIRECRAWL_API_KEY";

/**
 * Capability readiness derived from the refusal sites that gate each capability:
 * the Workbench agent refuses on a missing model key
 * (`convex/execution/invokeAgentModel.ts`); public-context verification refuses
 * only on a missing search key (`convex/workbenchPublicContextActions.ts:443-448`)
 * — SEC is used only for the `sec_filing` reading entry
 * (`convex/domain/documentReadingPlan.ts`), so it does not gate public search;
 * Sources discovery and documentary control refuse on missing search and model
 * keys (`convex/sources/discoverForNeed.ts`, `convex/sources/examineContributions.ts`),
 * and documentary qualification refuses only on a missing model key
 * (`convex/sources/examineContributions.ts:65-66`); SEC filing reads refuse on a
 * missing SEC identity (`convex/integrations/sec.ts`). Paid work comes from the
 * `paidWorkControls` row (an absent row means enabled). The preview service is
 * gated only by its own coordinates
 * (`convex/integrations/previewConfiguration.ts`). The Firecrawl reader is listed
 * only when selected; without its key it is skipped and Exa reads instead
 * (`convex/documentReading.ts`), so it never blocks another capability.
 */
async function evaluateReadiness(ctx: QueryCtx) {
    const paidWork = await ctx.db
        .query("paidWorkControls")
        .withIndex("by_key", (builder) => builder.eq("key", "global"))
        .unique();
    const paidWorkEnabled = paidWork?.enabled ?? true;
    const modelConfigured = isOpenRouterConfigured();
    const searchConfigured = isExaConfigured();
    const secConfigured = secIdentityConfigured();
    const previewConfigured = previewServiceConfigured();

    const entry = (
        capability: Capability,
        variables: Array<string>,
        missingVariables: Array<string>,
        cause: Cause | null,
    ) => ({
        capability,
        status: cause === null ? ("ready" as const) : ("blocked" as const),
        cause,
        variables,
        missingVariables,
    });

    const paidCause: Cause | null = paidWorkEnabled ? null : "paid_work_off";
    const modelCause: Cause | null = modelConfigured
        ? null
        : "missing_model_key";
    const searchCause: Cause | null = searchConfigured
        ? null
        : "missing_search_key";
    const secCause: Cause | null = secConfigured
        ? null
        : "missing_sec_identity";

    const missingModel = modelConfigured ? [] : [MODEL_VARIABLE];
    const missingSearch = searchConfigured ? [] : [SEARCH_VARIABLE];
    const missingSec = secConfigured ? [] : [SEC_VARIABLE];
    const missingPreview = missingPreviewVariables();

    const { webPageReader } = await readEffectiveDeploymentSettings(ctx);
    const firecrawlConfigured = isFirecrawlConfigured();
    const firecrawlReader = {
        ...entry(
            "firecrawl_reader",
            [FIRECRAWL_VARIABLE],
            firecrawlConfigured ? [] : [FIRECRAWL_VARIABLE],
            paidCause,
        ),
        ...(paidCause === null && !firecrawlConfigured
            ? {
                  status: "skipped" as const,
                  cause: "missing_reader_key" as const,
              }
            : {}),
    };

    return [
        entry(
            "workbench_agent",
            [MODEL_VARIABLE],
            missingModel,
            paidCause ?? modelCause,
        ),
        entry(
            "public_context_search",
            [SEARCH_VARIABLE],
            missingSearch,
            paidCause ?? searchCause,
        ),
        entry(
            "sources_mission",
            [MODEL_VARIABLE, SEARCH_VARIABLE, SEC_VARIABLE],
            [...missingModel, ...missingSearch, ...missingSec],
            paidCause ?? modelCause ?? searchCause ?? secCause,
        ),
        entry(
            "documentary_qualification",
            [MODEL_VARIABLE],
            missingModel,
            paidCause ?? modelCause,
        ),
        entry(
            "source_previews",
            ["PREVIEW_SERVICE_URL", "PREVIEW_SERVICE_SECRET"],
            missingPreview,
            previewConfigured ? null : "missing_preview_service",
        ),
        ...(webPageReader.fallback === "firecrawl" ? [firecrawlReader] : []),
    ];
}

const readinessValidator = v.array(readinessEntryValidator);

/** Full configuration state for administrators, including variable names as secondary detail. */
export const admin = query({
    args: {},
    returns: readinessValidator,
    handler: async (ctx) => {
        await requireAdmin(ctx);
        return evaluateReadiness(ctx);
    },
});

/** Analyst-safe configuration state: statuses only, no causes or variable names. Visitors who are not admitted get no state. */
export const analyst = query({
    args: {},
    returns: v.array(
        v.object({
            capability: analystCapabilityValidator,
            status: v.union(v.literal("ready"), v.literal("blocked")),
        }),
    ),
    handler: async (ctx) => {
        if (!(await findAdmittedVisitor(ctx))) return [];
        const readiness = await evaluateReadiness(ctx);
        return readiness.flatMap(({ capability, status }) =>
            capability === "firecrawl_reader" || status === "skipped"
                ? []
                : [{ capability, status }],
        );
    },
});

/** Full configuration state for the local-development terminal summary. */
export const internal = internalQuery({
    args: {},
    returns: readinessValidator,
    handler: async (ctx) => evaluateReadiness(ctx),
});
