import type { api } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { AGENT_IDENTITIES } from "@convex/domain/agentIdentities";
import {
    formatSpendingResetUtc,
    type SpendingLimit,
} from "@convex/domain/spendingLimit";
import {
    SOURCES_ENVELOPE_MAX_ACQUISITIONS,
    SOURCES_ENVELOPE_MAX_COUNT,
} from "@convex/resourcePolicy";
import type { FunctionReturnType } from "convex/server";
import type { BadgeTone } from "@/components/ui/badge";

type ModelConfiguration = FunctionReturnType<
    typeof api.modelConfiguration.list
>;
type CatalogModel = Pick<
    ModelConfiguration["models"][number],
    "_id" | "label" | "status" | "enabled" | "compatible"
>;
type AgentInfo = Pick<
    ModelConfiguration["agents"][number],
    "agent" | "label" | "implemented"
>;
type RunOverview = Pick<
    FunctionReturnType<typeof api.adminOperations.listRunsPage>["page"][number],
    "runId" | "companyLegalName" | "executionStatus" | "withdrawnAt"
>;
type ProviderCall = Pick<
    FunctionReturnType<typeof api.adminOperations.get>["providerCalls"][number],
    "status" | "reportedCost" | "billing"
> & { usage?: unknown };

export type AdminAttentionFacts = {
    paidWorkEnabled: boolean;
    models: readonly CatalogModel[];
    assignments: readonly Pick<
        Doc<"agentModelSettings">,
        "agent" | "catalogId"
    >[];
    agents: readonly AgentInfo[];
    restorableCount: number;
    /** The most recently updated research dossiers; failures older than this page are not reported. */
    recentRuns: readonly RunOverview[];
    /** Deployment readiness per capability; omitted while it is still loading or unavailable. */
    readiness?: readonly Pick<
        ReadinessEntry,
        "capability" | "status" | "cause"
    >[];
};

export type AdminAttentionAction =
    | { kind: "enable_paid_work" }
    | { kind: "refresh_model"; catalogId: Id<"modelCatalog"> }
    | { kind: "open_models" }
    | { kind: "open_dossier"; runId: Id<"researchRuns"> }
    | { kind: "open_reservations" }
    | { kind: "review_configuration" };

export type AdminAttentionItem = {
    key: string;
    kind: "paid_work" | "model" | "dossier" | "reservations" | "configuration";
    title: string;
    detail: string;
    action: AdminAttentionAction;
};

type ReadinessEntry = FunctionReturnType<
    typeof api.deploymentReadiness.admin
>[number];

const CAPABILITY_LABELS: Record<ReadinessEntry["capability"], string> = {
    workbench_agent: "Research partner",
    public_context_search: "Public context search",
    sources_mission: "Source preparation",
    documentary_qualification: "Documentary qualification",
    source_previews: "Document previews",
    firecrawl_reader: "Firecrawl page reader",
};

const CAUSE_COPY: Record<
    NonNullable<ReadinessEntry["cause"]>,
    { cause: string; nextAction: string }
> = {
    paid_work_off: {
        cause: "Paid work is turned off.",
        nextAction: "Turn paid work on in the Paid work card above.",
    },
    missing_model_key: {
        cause: "The model provider key is missing.",
        nextAction:
            "Add the model provider key to the deployment variables, then reload.",
    },
    missing_search_key: {
        cause: "The search provider key is missing.",
        nextAction:
            "Add the search provider key to the deployment variables, then reload.",
    },
    missing_sec_identity: {
        cause: "No SEC client identity is declared.",
        nextAction:
            "Declare the SEC client identity in the deployment variables, then reload.",
    },
    missing_preview_service: {
        cause: "The preview service is not configured.",
        nextAction:
            "Configure the preview service coordinates in the deployment variables, then reload.",
    },
    missing_reader_key: {
        cause: "The Firecrawl key is missing, so Firecrawl is skipped and Exa is used instead.",
        nextAction:
            "Add the Firecrawl key to the deployment variables, then reload.",
    },
};

/** Readable configuration state for one capability; variable names stay secondary detail in the card. */
export function deploymentCapabilityCopy(
    entry: Pick<ReadinessEntry, "capability" | "status" | "cause">,
): {
    label: string;
    statusLabel: string;
    tone: BadgeTone;
    cause: string;
    nextAction: string | null;
} {
    const label = CAPABILITY_LABELS[entry.capability];
    if (entry.status === "ready" || entry.cause === null)
        return {
            label,
            statusLabel: "Ready",
            tone: "success",
            cause: "Ready for analysts.",
            nextAction: null,
        };
    const copy = CAUSE_COPY[entry.cause];
    return {
        label,
        statusLabel: entry.status === "skipped" ? "Skipped" : "Blocked",
        tone: "review",
        cause: copy.cause,
        nextAction: copy.nextAction,
    };
}

/** Effective deployment budgets with their code defaults, as the admin query returns them. */
export type DeploymentBudgets = FunctionReturnType<
    typeof api.deploymentSettings.get
>;

export type BudgetFieldKey =
    | "searches"
    | "readings"
    | "maxNeeds"
    | "initialSearches"
    | "complementSearches"
    | "acquisitions"
    | "controls"
    | "windowMinutes";

const BUDGET_FIELDS: Array<{
    key: BudgetFieldKey;
    label: string;
    group: string;
    read: (settings: DeploymentBudgets) => number;
    readDefault: (defaults: DeploymentBudgets["defaults"]) => number;
}> = [
    {
        key: "searches",
        label: "Public searches per dossier",
        group: "Public context budget",
        read: (s) => s.publicContextBudget.searches,
        readDefault: (d) => d.publicContextBudget.searches,
    },
    {
        key: "readings",
        label: "Public readings per dossier",
        group: "Public context budget",
        read: (s) => s.publicContextBudget.readings,
        readDefault: (d) => d.publicContextBudget.readings,
    },
    {
        key: "maxNeeds",
        label: "Maximum documentary needs",
        group: "Source preparation envelope",
        read: (s) => s.sourcesEnvelope.maxNeeds,
        readDefault: (d) => d.sourcesEnvelope.maxNeeds,
    },
    {
        key: "initialSearches",
        label: "Initial searches",
        group: "Source preparation envelope",
        read: (s) => s.sourcesEnvelope.initialSearches,
        readDefault: (d) => d.sourcesEnvelope.initialSearches,
    },
    {
        key: "complementSearches",
        label: "Follow-up searches",
        group: "Source preparation envelope",
        read: (s) => s.sourcesEnvelope.complementSearches,
        readDefault: (d) => d.sourcesEnvelope.complementSearches,
    },
    {
        key: "acquisitions",
        label: "Acquisitions",
        group: "Source preparation envelope",
        read: (s) => s.sourcesEnvelope.acquisitions,
        readDefault: (d) => d.sourcesEnvelope.acquisitions,
    },
    {
        key: "controls",
        label: "Controls",
        group: "Source preparation envelope",
        read: (s) => s.sourcesEnvelope.controls,
        readDefault: (d) => d.sourcesEnvelope.controls,
    },
    {
        key: "windowMinutes",
        label: "Preparation window (minutes)",
        group: "Source preparation",
        read: (s) => s.sourcesPreparationWindowMinutes,
        readDefault: (d) => d.sourcesPreparationWindowMinutes,
    },
];

/** One readable budget row: effective value, default, and whether it differs. */
export function deploymentBudgetRows(settings: DeploymentBudgets): Array<{
    key: BudgetFieldKey;
    label: string;
    group: string;
    value: number;
    defaultValue: number;
    differsFromDefault: boolean;
}> {
    return BUDGET_FIELDS.map((field) => {
        const value = field.read(settings);
        const defaultValue = field.readDefault(settings.defaults);
        return {
            key: field.key,
            label: field.label,
            group: field.group,
            value,
            defaultValue,
            differsFromDefault: value !== defaultValue,
        };
    });
}

/** Editable budget values as dialog text, keyed by field. */
export function deploymentBudgetValues(
    settings: DeploymentBudgets,
): Record<BudgetFieldKey, string> {
    return Object.fromEntries(
        BUDGET_FIELDS.map((field) => [field.key, String(field.read(settings))]),
    ) as Record<BudgetFieldKey, string>;
}

/** Compact per-group summaries for the budgets dialog accordion headers, from the dialog values. */
export function deploymentBudgetGroupSummaries(
    values: Record<BudgetFieldKey, string>,
): Record<string, string> {
    return {
        "Public context budget": `${values.searches} searches · ${values.readings} readings`,
        "Source preparation envelope": `${values.maxNeeds} needs · ${values.initialSearches}+${values.complementSearches} searches · ${values.acquisitions} acquisitions · ${values.controls} controls`,
        "Source preparation": `${values.windowMinutes} min`,
    };
}

const COUNT_HINT = `a whole number from 1 to ${SOURCES_ENVELOPE_MAX_COUNT}`;

/** Inline field errors mirroring the server bounds; empty when every value is valid. */
export function deploymentBudgetFieldErrors(
    values: Record<BudgetFieldKey, string>,
): Partial<Record<BudgetFieldKey, string>> {
    const errors: Partial<Record<BudgetFieldKey, string>> = {};
    for (const field of BUDGET_FIELDS) {
        const raw = values[field.key].trim();
        const value = Number(raw);
        const isCount = field.key !== "windowMinutes";
        const valid = isCount
            ? Number.isSafeInteger(value) &&
              value >= 1 &&
              value <= SOURCES_ENVELOPE_MAX_COUNT &&
              (field.key !== "acquisitions" ||
                  value <= SOURCES_ENVELOPE_MAX_ACQUISITIONS)
            : Number.isSafeInteger(value) &&
              value >= 1 &&
              Number.isSafeInteger(value * 60_000);
        if (!raw || !valid)
            errors[field.key] =
                field.key === "acquisitions"
                    ? `Acquisitions must be a whole number from 1 to ${SOURCES_ENVELOPE_MAX_ACQUISITIONS}.`
                    : field.key === "windowMinutes"
                      ? "The preparation window must be a positive whole number of minutes."
                      : `${field.label} must be ${COUNT_HINT}.`;
    }
    return errors;
}

/** The full mutation patch for validated dialog values. */
function deploymentBudgetPatch(values: Record<BudgetFieldKey, string>) {
    const n = (key: BudgetFieldKey) => Number(values[key]);
    return {
        publicContextBudget: {
            searches: n("searches"),
            readings: n("readings"),
        },
        sourcesEnvelope: {
            version: 1 as const,
            maxNeeds: n("maxNeeds"),
            initialSearches: n("initialSearches"),
            complementSearches: n("complementSearches"),
            acquisitions: n("acquisitions"),
            controls: n("controls"),
        },
        sourcesPreparationWindowMinutes: n("windowMinutes"),
    };
}

/**
 * Only the budget groups whose values differ from the currently effective
 * values. Untouched groups stay absent from the stored row, so they keep
 * following the code default instead of being pinned to today's value.
 */
export function deploymentBudgetChangedPatch(
    settings: DeploymentBudgets,
    values: Record<BudgetFieldKey, string>,
) {
    const patch = deploymentBudgetPatch(values);
    const changed: Partial<ReturnType<typeof deploymentBudgetPatch>> = {};
    if (
        patch.publicContextBudget.searches !==
            settings.publicContextBudget.searches ||
        patch.publicContextBudget.readings !==
            settings.publicContextBudget.readings
    )
        changed.publicContextBudget = patch.publicContextBudget;
    const envelope = patch.sourcesEnvelope;
    const currentEnvelope = settings.sourcesEnvelope;
    if (
        envelope.maxNeeds !== currentEnvelope.maxNeeds ||
        envelope.initialSearches !== currentEnvelope.initialSearches ||
        envelope.complementSearches !== currentEnvelope.complementSearches ||
        envelope.acquisitions !== currentEnvelope.acquisitions ||
        envelope.controls !== currentEnvelope.controls
    )
        changed.sourcesEnvelope = envelope;
    if (
        patch.sourcesPreparationWindowMinutes !==
        settings.sourcesPreparationWindowMinutes
    )
        changed.sourcesPreparationWindowMinutes =
            patch.sourcesPreparationWindowMinutes;
    return changed;
}

export type WebPageReader = DeploymentBudgets["webPageReader"];

export const PAGE_READER_LABELS: Record<WebPageReader["fallback"], string> = {
    exa: "Exa",
    firecrawl: "Firecrawl",
};

export const FIRECRAWL_ACCESS_LABELS: Record<
    WebPageReader["firecrawlAccess"],
    string
> = {
    basic: "Basic",
    automatic: "Automatic",
};

export const PAGE_READER_FALLBACK_HELP =
    "Pages are read on the publisher's site first; this reader is tried next. With Firecrawl selected, Exa remains the last resort.";

export const FIRECRAWL_ACCESS_HELP =
    "Automatic may use stronger access for sites that block readers and can cost more credits.";

export const FIRECRAWL_ACCESS_UNUSED_HELP =
    "Not used while Exa is selected. The stored choice is kept.";

export const FIRECRAWL_KEY_HELP =
    "If the Firecrawl key is not configured, Firecrawl is skipped and Exa is used until it is.";

/** One readable row per reader setting; access has no effect, and no change mark, while Exa is selected. */
export function deploymentPageReaderRows(settings: DeploymentBudgets) {
    const { webPageReader: current, defaults } = settings;
    const usesFirecrawl = current.fallback === "firecrawl";
    return [
        {
            key: "fallback",
            label: "Fallback page reader",
            value: PAGE_READER_LABELS[current.fallback],
            help: PAGE_READER_FALLBACK_HELP,
            differsFromDefault:
                current.fallback !== defaults.webPageReader.fallback,
        },
        {
            key: "firecrawlAccess",
            label: "Firecrawl access",
            value: usesFirecrawl
                ? FIRECRAWL_ACCESS_LABELS[current.firecrawlAccess]
                : "Not applicable with Exa",
            help: FIRECRAWL_ACCESS_HELP,
            differsFromDefault: usesFirecrawl
                ? current.firecrawlAccess !==
                  defaults.webPageReader.firecrawlAccess
                : null,
        },
    ];
}

/** Inline hint shown while the dialog values match the effective budgets. */
export const BUDGETS_UNCHANGED_COPY = "No changes yet.";

/** Readable consequence text; changes apply to new dossiers only. */
export const BUDGETS_FROZEN_COPY =
    "Changes apply to new dossiers only. Dossiers already created keep the budgets they started with.";

/** Inline copy for a stale-revision conflict; shown in the dialog, never as a toast. */
const BUDGETS_CONFLICT_COPY =
    "These budgets changed since you opened this dialog. Reload the page to see the current values, then try again.";

const BUDGETS_FAILURE_COPY =
    "We couldn't save these budgets. Review the values and try again.";

function isVersionConflict(error: unknown) {
    return error instanceof Error && error.message.includes("version_conflict");
}

/** Inline copy for a failed budget save, without raw server detail. */
export function deploymentBudgetFailureCopy(error: unknown): string {
    return isVersionConflict(error)
        ? BUDGETS_CONFLICT_COPY
        : BUDGETS_FAILURE_COPY;
}

/** Inline copy for a failed page reading save, without raw server detail. */
export function deploymentPageReaderFailureCopy(error: unknown): string {
    return isVersionConflict(error)
        ? "These settings changed since you opened this dialog. Reload the page to see the current values, then try again."
        : "We couldn't save these settings. Try again.";
}

/** One readable state per catalogue model, with what it means for analysts; shared by the overview and the model rows. */
export function adminModelStatus(model: CatalogModel): {
    label: string;
    tone: BadgeTone;
    explanation: string;
} {
    if (model.status === "preparing")
        return {
            label: "Checking",
            tone: "accent",
            explanation:
                "The model is being checked with OpenRouter. It becomes usable when the check finishes.",
        };
    if (model.status === "failed")
        return {
            label: "Check failed",
            tone: "destructive",
            explanation:
                "OpenRouter rejected this model or its limits. Edit it and save to check it again; nothing can use it until then.",
        };
    if (!model.compatible)
        return {
            label: "Needs update",
            tone: "review",
            explanation:
                "The agent tools changed after this model was checked. Updating re-measures it for the new tools, offline, with no model call or cost. Nothing can use it until it is updated.",
        };
    if (!model.enabled)
        return {
            label: "Turned off",
            tone: "dashed",
            explanation:
                "Checked and usable, but turned off: no agent or analyst can use it until it is available again.",
        };
    return {
        label: "Ready",
        tone: "success",
        explanation:
            "Checked and usable by the agents and analysts it is offered to.",
    };
}

function agentDisplayName(agent: AgentInfo) {
    return agent.agent in AGENT_IDENTITIES
        ? AGENT_IDENTITIES[agent.agent as keyof typeof AGENT_IDENTITIES].name
        : agent.label;
}

function joinNames(names: readonly string[]) {
    return names.length <= 1
        ? (names[0] ?? "")
        : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function modelItem(
    model: CatalogModel,
    users: readonly string[],
): AdminAttentionItem | null {
    const who = `${joinNames(users)} cannot respond until this is resolved.`;
    const base = { key: `model:${model._id}`, kind: "model" as const };
    if (model.status === "preparing") return null;
    if (model.status === "failed")
        return {
            ...base,
            title: `${model.label} failed its check`,
            detail: `${who} Review its settings and save them again.`,
            action: { kind: "open_models" },
        };
    if (!model.compatible)
        return {
            ...base,
            title: `${model.label} needs an update`,
            detail: `The Workbench changed since this model was checked. ${who} Updating takes a moment and makes no model call.`,
            action: { kind: "refresh_model", catalogId: model._id },
        };
    if (!model.enabled)
        return {
            ...base,
            title: `${model.label} is turned off`,
            detail: `${who} Turn it on or assign another model.`,
            action: { kind: "open_models" },
        };
    return null;
}

const BLOCKED_CAUSE_PHRASES: Record<
    NonNullable<ReadinessEntry["cause"]>,
    string
> = {
    paid_work_off: "paid work is off",
    missing_model_key: "the model provider key is missing",
    missing_search_key: "the search provider key is missing",
    missing_sec_identity: "the SEC identity is missing",
    missing_preview_service: "the preview service is not configured",
    missing_reader_key: "the Firecrawl key is missing",
};

/** One plain sentence combining the distinct causes behind blocked capabilities. */
function blockedCapabilitiesCause(
    entries: readonly Pick<ReadinessEntry, "cause">[],
): string {
    const phrases = [
        ...new Set(
            entries
                .map((entry) => entry.cause)
                .filter((cause) => cause !== null)
                .map((cause) => BLOCKED_CAUSE_PHRASES[cause]),
        ),
    ];
    if (phrases.length === 0) return "Some capabilities cannot run.";
    const joined =
        phrases.length === 1
            ? (phrases[0] ?? "")
            : `${phrases.slice(0, -1).join(", ")} and ${phrases.at(-1)}`;
    return `${joined.charAt(0).toUpperCase()}${joined.slice(1)}.`;
}

/** What blocks analysts right now, limited to the conditions the administration brief accepted. */
export function adminAttention(
    facts: AdminAttentionFacts,
): AdminAttentionItem[] {
    const items: AdminAttentionItem[] = [];
    if (!facts.paidWorkEnabled)
        items.push({
            key: "paid-work",
            kind: "paid_work",
            title: "Paid work is stopped",
            detail: "No new research, source preparation or Research partner reply can start. Existing results stay readable.",
            action: { kind: "enable_paid_work" },
        });
    const blockedEntries = (facts.readiness ?? []).filter(
        (entry) => entry.status === "blocked",
    );
    if (blockedEntries.length > 0) {
        const count = blockedEntries.length;
        items.push({
            key: "configuration",
            kind: "configuration",
            title: `${count} ${count === 1 ? "capability is" : "capabilities are"} blocked`,
            detail: `${blockedCapabilitiesCause(blockedEntries)} Review the configuration state card to see exactly what to fix.`,
            action: { kind: "review_configuration" },
        });
    }
    for (const model of facts.models) {
        const users = facts.agents
            .filter(
                (agent) =>
                    agent.implemented &&
                    facts.assignments.some(
                        (assignment) =>
                            assignment.agent === agent.agent &&
                            assignment.catalogId === model._id,
                    ),
            )
            .map(agentDisplayName);
        const item = users.length ? modelItem(model, users) : null;
        if (item) items.push(item);
    }
    for (const run of facts.recentRuns) {
        if (run.executionStatus !== "failed" || run.withdrawnAt !== undefined)
            continue;
        items.push({
            key: `dossier:${run.runId}`,
            kind: "dossier",
            title: `${run.companyLegalName ?? "A dossier"} stopped with a failure`,
            detail: "Its analyst cannot continue it. Inspect what happened before deciding whether to withdraw it.",
            action: { kind: "open_dossier", runId: run.runId },
        });
    }
    if (facts.restorableCount > 0)
        items.push({
            key: "reservations",
            kind: "reservations",
            title: `${facts.restorableCount} unused ${facts.restorableCount === 1 ? "reservation" : "reservations"} can be restored`,
            detail: "These dossiers never started. Restoring returns the analysis to its analyst, with a recorded reason.",
            action: { kind: "open_reservations" },
        });
    return items;
}

/** One reading of an attempt's cost, shared by the billing line, the activity table and the spend totals. */
export type ProviderCostState =
    | { kind: "confirmed"; amount: number }
    | { kind: "conflict" }
    | { kind: "unavailable" }
    | { kind: "checking" }
    | { kind: "credits"; credits: number }
    | { kind: "none" };

/** Firecrawl reports credits, which are never converted to or added with dollars. */
function firecrawlCredits(usage: unknown): number | undefined {
    const credits = (
        usage as { firecrawl?: { creditsUsed?: unknown } } | null | undefined
    )?.firecrawl?.creditsUsed;
    return typeof credits === "number" ? credits : undefined;
}

export function formatProviderCredits(credits: number) {
    return `${credits.toLocaleString("en")} ${credits === 1 ? "credit" : "credits"}`;
}

export function providerCostState(
    call: Partial<Pick<ProviderCall, "reportedCost" | "billing" | "usage">>,
): ProviderCostState {
    if (call.billing?.state === "conflict") return { kind: "conflict" };
    if (call.reportedCost !== undefined)
        return { kind: "confirmed", amount: call.reportedCost };
    if (call.billing?.state === "unavailable") return { kind: "unavailable" };
    if (call.billing) return { kind: "checking" };
    const credits = firecrawlCredits(call.usage);
    if (credits !== undefined) return { kind: "credits", credits };
    return { kind: "none" };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Spend over the recent provider attempts the operations view already loads; not a deployment total. */
export function adminRecentSpend(
    calls: readonly (ProviderCall & { createdAt?: number })[],
    now = Date.now(),
) {
    let confirmedCost = 0;
    let unconfirmed = 0;
    let failed = 0;
    let lastDay = 0;
    for (const call of calls) {
        const cost = providerCostState(call);
        if (cost.kind === "confirmed") confirmedCost += cost.amount;
        else if (cost.kind !== "none" && cost.kind !== "credits")
            unconfirmed += 1;
        if (call.status === "failed") failed += 1;
        if (call.createdAt !== undefined && now - call.createdAt < DAY_MS)
            lastDay += 1;
    }
    return {
        attempts: calls.length,
        confirmedCost: Math.round(confirmedCost * 1e6) / 1e6,
        unconfirmed,
        failed,
        lastDay,
    };
}

/** Provider costs are fractions of a cent; keep enough precision to stay truthful. */
export function formatAdminCost(value: number) {
    return value.toLocaleString("en", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
    });
}

/** Dollars per million tokens, at the nine decimals the server keeps. */
export function formatModelPrice(value: number) {
    return value.toLocaleString("en-US", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
        maximumFractionDigits: 9,
    });
}

const SPENDING_LIMIT_NAMES: Record<SpendingLimit["limit"], string> = {
    workspace: "Workspace budget",
    guardrail: "Guardrail budget",
    key: "API key limit",
};

/** What an administrator can see about a recorded spending-limit refusal, omitting missing figures. */
export function providerSpendingLimitLabel(limit: SpendingLimit): string {
    const amounts =
        limit.limitUsd !== undefined && limit.spentUsd !== undefined
            ? `: ${formatAdminCost(limit.spentUsd)} spent of ${formatAdminCost(limit.limitUsd)}`
            : "";
    const resets =
        limit.resetsAt !== undefined
            ? ` Resets ${formatSpendingResetUtc(limit.resetsAt)}.`
            : "";
    return `${SPENDING_LIMIT_NAMES[limit.limit]} reached${amounts}.${resets}`;
}
