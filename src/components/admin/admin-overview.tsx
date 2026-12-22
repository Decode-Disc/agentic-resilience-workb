import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { CLIENT_PAGE_SIZE } from "@convex/resourcePolicy";
import {
    AiBrain01Icon,
    Analytics01Icon,
    ArrowRight01Icon,
    ArrowTurnBackwardIcon,
    CheckmarkCircle02Icon,
    FolderOpenIcon,
    PlayIcon,
    RefreshIcon,
    Settings02Icon,
} from "@hugeicons/core-free-icons";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { AdminModelStatusBadge } from "@/components/admin/admin-model-status-badge";
import { AdminReasonDialog } from "@/components/admin/admin-reason-dialog";
import { AdminMarkBadge } from "@/components/admin/admin-status-badge";
import Icon from "@/components/icon";
import { LoadErrorBoundary } from "@/components/load-error-boundary";
import {
    Accordion,
    AccordionContent,
    AccordionItem,
    AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Card,
    CardAction,
    CardContent,
    CardDescription,
    CardFooter,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import {
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
    Empty,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
    Item,
    ItemActions,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemSeparator,
    ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useMediaQuery } from "@/hooks/use-responsive";
import {
    type AdminAttentionItem,
    adminAttention,
    adminRecentSpend,
    BUDGETS_FROZEN_COPY,
    BUDGETS_UNCHANGED_COPY,
    type BudgetFieldKey,
    type DeploymentBudgets,
    deploymentBudgetChangedPatch,
    deploymentBudgetFailureCopy,
    deploymentBudgetFieldErrors,
    deploymentBudgetGroupSummaries,
    deploymentBudgetRows,
    deploymentBudgetValues,
    deploymentCapabilityCopy,
    deploymentPageReaderFailureCopy,
    deploymentPageReaderRows,
    FIRECRAWL_ACCESS_HELP,
    FIRECRAWL_ACCESS_LABELS,
    FIRECRAWL_ACCESS_UNUSED_HELP,
    FIRECRAWL_KEY_HELP,
    formatAdminCost,
    PAGE_READER_FALLBACK_HELP,
    PAGE_READER_LABELS,
    type WebPageReader,
} from "@/lib/presentation/admin";
import {
    MODEL_REFRESH_FAILURE_COPY,
    useRefreshModelProfiles,
} from "@/lib/workspace/use-refresh-model-profiles";

type Operations = FunctionReturnType<typeof api.adminOperations.get>;
type ReadinessEntries = FunctionReturnType<
    typeof api.deploymentReadiness.admin
>;

/** The administration home: what blocks analysts first, then the deployment's standing state. */
export function AdminOverview({
    operations,
    onOpenModels,
    onOpenDossier,
    onOpenReservations,
    onOpenActivity,
}: {
    operations: Operations;
    onOpenModels: () => void;
    onOpenDossier: (runId: Id<"researchRuns">) => void;
    onOpenReservations: () => void;
    onOpenActivity: () => void;
}) {
    const config = useQuery(api.modelConfiguration.list, {});
    const profileRefresh = useRefreshModelProfiles();
    const recentRuns = usePaginatedQuery(
        api.adminOperations.listRunsPage,
        { purpose: "research" },
        { initialNumItems: CLIENT_PAGE_SIZE.adminDossiers },
    );
    const restorable = usePaginatedQuery(
        api.adminOperations.listRestorableRunsPage,
        {},
        { initialNumItems: CLIENT_PAGE_SIZE.adminReservations },
    );
    const [paidWorkTarget, setPaidWorkTarget] = useState<boolean | null>(null);
    const [readiness, setReadiness] = useState<ReadinessEntries | undefined>(
        undefined,
    );
    const [readinessFailed, setReadinessFailed] = useState(false);
    const [configurationExpandSignal, setConfigurationExpandSignal] =
        useState(0);
    const loading =
        !config ||
        (!readiness && !readinessFailed) ||
        recentRuns.status === "LoadingFirstPage" ||
        restorable.status === "LoadingFirstPage";
    const items = loading
        ? []
        : adminAttention({
              paidWorkEnabled: operations.paidWork.enabled,
              models: config.models,
              assignments: config.assignments,
              agents: config.agents,
              restorableCount: restorable.results.length,
              recentRuns: recentRuns.results,
              readiness: readinessFailed ? undefined : readiness,
          });
    return (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_23rem]">
            <div className="flex min-w-0 flex-col gap-4">
                <section aria-labelledby="admin-attention-title">
                    <Card>
                        <CardHeader>
                            <CardTitle>
                                <h2
                                    id="admin-attention-title"
                                    className="text-section">
                                    Needs attention
                                    {items.length ? ` · ${items.length}` : ""}
                                </h2>
                            </CardTitle>
                            <CardDescription>
                                Conditions that stop analysts from working.
                                Failed dossiers are checked among the{" "}
                                {CLIENT_PAGE_SIZE.adminDossiers} most recently
                                updated.
                            </CardDescription>
                        </CardHeader>
                        <CardContent>
                            {profileRefresh.failed.size > 0 && (
                                <div className="mb-3 space-y-2">
                                    <p
                                        role="alert"
                                        className="text-sm text-destructive">
                                        {MODEL_REFRESH_FAILURE_COPY}
                                    </p>
                                    {config?.models
                                        .filter(
                                            (model) =>
                                                model.compatible &&
                                                profileRefresh.failed.has(
                                                    model._id,
                                                ),
                                        )
                                        .map((model) => (
                                            <Button
                                                key={model._id}
                                                size="sm"
                                                variant="outline"
                                                onClick={async () => {
                                                    if (
                                                        await profileRefresh.refresh(
                                                            model,
                                                        )
                                                    )
                                                        toast.success(
                                                            `${model.label} is ready for analysts again.`,
                                                        );
                                                }}>
                                                Retry {model.label}
                                            </Button>
                                        ))}
                                </div>
                            )}
                            {profileRefresh.refreshing.size > 0 && (
                                <p
                                    role="status"
                                    aria-label="Updating model profiles"
                                    className="mb-3 text-sm text-muted-foreground">
                                    Updating{" "}
                                    {config?.models
                                        .filter((model) =>
                                            profileRefresh.refreshing.has(
                                                model._id,
                                            ),
                                        )
                                        .map((model) => model.label)
                                        .join(", ")}
                                    …
                                </p>
                            )}
                            {loading ? (
                                <div
                                    role="status"
                                    aria-label="Checking what needs attention"
                                    className="space-y-3">
                                    <Skeleton className="h-14 w-full" />
                                    <Skeleton className="h-14 w-full" />
                                </div>
                            ) : items.length === 0 ? (
                                <Empty className="py-8">
                                    <EmptyHeader>
                                        <EmptyMedia variant="icon">
                                            <Icon
                                                iconNode={CheckmarkCircle02Icon}
                                            />
                                        </EmptyMedia>
                                        <EmptyTitle>
                                            Nothing needs attention
                                        </EmptyTitle>
                                        <EmptyDescription>
                                            Paid work is on, the models agents
                                            use are ready and no recent dossier
                                            has failed.
                                        </EmptyDescription>
                                    </EmptyHeader>
                                </Empty>
                            ) : (
                                <AttentionList
                                    profileRefresh={profileRefresh}
                                    items={items}
                                    models={config?.models ?? []}
                                    onEnablePaidWork={() =>
                                        setPaidWorkTarget(true)
                                    }
                                    onReviewConfiguration={() =>
                                        setConfigurationExpandSignal(
                                            (n) => n + 1,
                                        )
                                    }
                                    onOpenModels={onOpenModels}
                                    onOpenDossier={onOpenDossier}
                                    onOpenReservations={onOpenReservations}
                                />
                            )}
                        </CardContent>
                    </Card>
                </section>
                <LoadErrorBoundary
                    variant="compact"
                    title="Configuration state unavailable"
                    description="Capability readiness could not be checked. Paid work and the models above remain available."
                    onError={() => setReadinessFailed(true)}>
                    <ConfigurationStateCardWithQuery
                        expandSignal={configurationExpandSignal}
                        onEntries={(entries) => {
                            setReadinessFailed(false);
                            setReadiness(entries);
                        }}
                    />
                </LoadErrorBoundary>
                <LoadErrorBoundary
                    variant="compact"
                    title="Budgets unavailable"
                    description="Deployment budgets could not be loaded. Paid work and the models above remain available.">
                    <BudgetsCardWithQuery />
                </LoadErrorBoundary>
                <LoadErrorBoundary
                    variant="compact"
                    title="Page reading unavailable"
                    description="Page reading settings could not be loaded. Paid work and the models above remain available.">
                    <PageReaderCardWithQuery />
                </LoadErrorBoundary>
            </div>
            <aside
                aria-label="Deployment status"
                className="flex flex-col gap-4">
                <PaidWorkCard
                    enabled={operations.paidWork.enabled}
                    onChange={setPaidWorkTarget}
                />
                <AgentModelsCard config={config} onOpenModels={onOpenModels} />
                <RecentSpendCard
                    providerCalls={operations.providerCalls}
                    onOpenActivity={onOpenActivity}
                />
            </aside>
            <PaidWorkDialog
                target={paidWorkTarget}
                onClose={() => setPaidWorkTarget(null)}
            />
        </div>
    );
}

// The mark carries severity alongside the wording: failures and stopped work first, then blocked agents, then housekeeping.
const ATTENTION_MARKS: Record<AdminAttentionItem["kind"], string> = {
    paid_work: "bg-destructive",
    dossier: "bg-destructive",
    model: "bg-(--review)",
    reservations: "bg-(--brand-purple)",
    configuration: "bg-(--review)",
};

function AttentionList({
    profileRefresh,
    items,
    models,
    onEnablePaidWork,
    onReviewConfiguration,
    onOpenModels,
    onOpenDossier,
    onOpenReservations,
}: {
    profileRefresh: ReturnType<typeof useRefreshModelProfiles>;
    items: AdminAttentionItem[];
    models: FunctionReturnType<typeof api.modelConfiguration.list>["models"];
    onEnablePaidWork: () => void;
    onReviewConfiguration: () => void;
    onOpenModels: () => void;
    onOpenDossier: (runId: Id<"researchRuns">) => void;
    onOpenReservations: () => void;
}) {
    const { refresh, refreshing } = profileRefresh;
    const actionFor = (item: AdminAttentionItem) => {
        const action = item.action;
        switch (action.kind) {
            case "enable_paid_work":
                return (
                    <Button size="sm" onClick={onEnablePaidWork}>
                        <Icon iconNode={PlayIcon} />
                        Turn paid work on
                    </Button>
                );
            case "refresh_model": {
                const model = models.find((m) => m._id === action.catalogId);
                return (
                    <Button
                        size="sm"
                        disabled={!model || refreshing.has(action.catalogId)}
                        onClick={async () => {
                            if (!model) return;
                            if (await refresh(model))
                                toast.success(
                                    `${model.label} is ready for analysts again.`,
                                );
                        }}>
                        <Icon iconNode={RefreshIcon} />
                        {refreshing.has(action.catalogId)
                            ? "Updating…"
                            : "Update model"}
                    </Button>
                );
            }
            case "open_models":
                return (
                    <Button size="sm" variant="outline" onClick={onOpenModels}>
                        <Icon iconNode={AiBrain01Icon} />
                        Review models
                    </Button>
                );
            case "open_dossier":
                return (
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onOpenDossier(action.runId)}>
                        <Icon iconNode={FolderOpenIcon} />
                        Open dossier
                    </Button>
                );
            case "open_reservations":
                return (
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={onOpenReservations}>
                        <Icon iconNode={ArrowTurnBackwardIcon} />
                        Review reservations
                    </Button>
                );
            case "review_configuration":
                return (
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={onReviewConfiguration}>
                        <Icon iconNode={Settings02Icon} />
                        Review configuration
                    </Button>
                );
        }
    };
    return (
        <div className="space-y-3">
            <ItemGroup>
                {items.map((item, index) => (
                    <Fragment key={item.key}>
                        {index > 0 ? <ItemSeparator /> : null}
                        <Item size="sm" className="flex-wrap px-0">
                            <span
                                aria-hidden="true"
                                className={`mt-1.5 size-2.5 shrink-0 self-start rounded-full ${ATTENTION_MARKS[item.kind]}`}
                            />
                            <ItemContent className="min-w-56">
                                <ItemTitle>{item.title}</ItemTitle>
                                <ItemDescription className="line-clamp-none">
                                    {item.detail}
                                </ItemDescription>
                            </ItemContent>
                            <ItemActions>{actionFor(item)}</ItemActions>
                        </Item>
                    </Fragment>
                ))}
            </ItemGroup>
        </div>
    );
}

function PaidWorkCard({
    enabled,
    onChange,
}: {
    enabled: boolean;
    onChange: (enabled: boolean) => void;
}) {
    return (
        <Card size="sm">
            <CardHeader>
                <CardTitle>
                    <h3>Paid work</h3>
                </CardTitle>
                <CardDescription id="paid-work-consequence">
                    {enabled
                        ? "On. New research, preparation and Research partner replies can call providers."
                        : "Stopped. No new provider attempt can start; existing results stay readable."}
                </CardDescription>
                <CardAction>
                    <Switch
                        aria-label="Paid work"
                        aria-describedby="paid-work-consequence"
                        checked={enabled}
                        onCheckedChange={onChange}
                    />
                </CardAction>
            </CardHeader>
            <CardFooter className="mt-auto">
                <p className="text-xs text-muted-foreground">
                    Changing it asks for a reason recorded in the audit trail.
                </p>
            </CardFooter>
        </Card>
    );
}

/** Query-owning wrapper; lives inside its own LoadErrorBoundary in the aside. */
function ConfigurationStateCardWithQuery({
    expandSignal,
    onEntries,
}: {
    expandSignal: number;
    onEntries: (entries: ReadinessEntries) => void;
}) {
    const readiness = useQuery(api.deploymentReadiness.admin, {});
    useEffect(() => {
        if (readiness) onEntries(readiness);
    }, [readiness, onEntries]);
    return (
        <ConfigurationStateCard
            readiness={readiness}
            expandSignal={expandSignal}
        />
    );
}

/** Per-capability configuration state; variable names appear only as secondary detail. */
export function ConfigurationStateCard({
    readiness,
    expandSignal = 0,
}: {
    readiness: ReadinessEntries | undefined;
    expandSignal?: number;
}) {
    const [open, setOpen] = useState(false);
    useEffect(() => {
        if (expandSignal === 0) return;
        setOpen(true);
        document
            .getElementById("configuration-state-card")
            ?.scrollIntoView?.({ block: "start" });
        requestAnimationFrame(() =>
            document.getElementById("configuration-state-trigger")?.focus(),
        );
    }, [expandSignal]);
    const blockedCount = readiness?.filter(
        (entry) => entry.status === "blocked",
    ).length;
    const skipped = readiness?.some((entry) => entry.status === "skipped");
    return (
        <Card size="sm" id="configuration-state-card" className="scroll-mt-24">
            <CardHeader>
                <CardTitle>
                    <h3>Configuration state</h3>
                </CardTitle>
                <CardDescription>
                    Whether each capability can run in this deployment, and what
                    to fix when it cannot.
                </CardDescription>
            </CardHeader>
            <CardContent>
                <SummaryDisclosure
                    open={open}
                    onOpenChange={setOpen}
                    triggerId="configuration-state-trigger"
                    summary={
                        readiness ? (
                            blockedCount === 0 && skipped ? (
                                <Badge tone="review">Firecrawl skipped</Badge>
                            ) : blockedCount === 0 ? (
                                <Badge tone="success">All ready</Badge>
                            ) : (
                                <Badge tone="review">
                                    {blockedCount} of {readiness.length} blocked
                                </Badge>
                            )
                        ) : (
                            <Badge tone="dashed">Checking</Badge>
                        )
                    }>
                    {!readiness ? (
                        <div
                            role="status"
                            aria-label="Loading configuration state"
                            className="space-y-2">
                            <Skeleton className="h-10 w-full" />
                            <Skeleton className="h-10 w-full" />
                            <Skeleton className="h-10 w-full" />
                        </div>
                    ) : (
                        <ul className="space-y-3">
                            {readiness.map((entry) => {
                                const copy = deploymentCapabilityCopy(entry);
                                return (
                                    <li
                                        key={entry.capability}
                                        className="flex items-start justify-between gap-3">
                                        <div className="min-w-0 space-y-0.5">
                                            <p className="font-medium">
                                                {copy.label}
                                            </p>
                                            <p className="text-sm text-muted-foreground">
                                                {copy.cause} {copy.nextAction}
                                            </p>
                                            {entry.missingVariables.length >
                                            0 ? (
                                                <p className="font-mono text-xs text-muted-foreground">
                                                    Missing:{" "}
                                                    {entry.missingVariables.join(
                                                        ", ",
                                                    )}
                                                </p>
                                            ) : null}
                                        </div>
                                        <Badge tone={copy.tone}>
                                            {copy.statusLabel}
                                        </Badge>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </SummaryDisclosure>
            </CardContent>
        </Card>
    );
}

/**
 * Summary line that discloses its details on narrow screens. From the `lg` breakpoint the overview has room, so the
 * details are always shown and the summary is a plain line.
 */
function SummaryDisclosure({
    summary,
    open,
    onOpenChange,
    triggerId,
    children,
}: {
    summary: ReactNode;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    triggerId?: string;
    children: ReactNode;
}) {
    const wide = useMediaQuery("(min-width: 64rem)");
    if (wide)
        return (
            <div className="space-y-3">
                <div className="flex items-center">{summary}</div>
                {children}
            </div>
        );
    return (
        <Collapsible open={open} onOpenChange={onOpenChange}>
            <CollapsibleTrigger
                id={triggerId}
                render={<Button type="button" variant="ghost" />}
                className="group h-auto w-full justify-between px-0 hover:bg-transparent">
                {summary}{" "}
                <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
                    Details
                    <Icon
                        iconNode={ArrowRight01Icon}
                        className="size-3.5 transition-transform group-aria-expanded:rotate-90 motion-reduce:transition-none"
                    />
                </span>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-3">{children}</CollapsibleContent>
        </Collapsible>
    );
}

/** Query-owning wrapper for the budgets card and its edit dialog; lives inside its own LoadErrorBoundary. */
function BudgetsCardWithQuery() {
    const settings = useQuery(api.deploymentSettings.get, {});
    const update = useMutation(api.deploymentSettings.update);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [values, setValues] = useState<Record<BudgetFieldKey, string> | null>(
        null,
    );
    const [failure, setFailure] = useState<string | null>(null);
    const openDialog = () => {
        if (!settings) return;
        setValues(deploymentBudgetValues(settings));
        setFailure(null);
        setDialogOpen(true);
    };
    return (
        <>
            <BudgetsCard settings={settings} onEdit={openDialog} />
            {settings && values ? (
                <BudgetsDialog
                    settings={settings}
                    open={dialogOpen}
                    values={values}
                    failure={failure}
                    onValuesChange={setValues}
                    onClose={() => setDialogOpen(false)}
                    onConfirm={async (reason) => {
                        try {
                            await update({
                                expectedRevision: settings.revision,
                                settings: deploymentBudgetChangedPatch(
                                    settings,
                                    values,
                                ),
                                reason,
                            });
                            toast.success(
                                "Budgets saved. They apply to new dossiers only.",
                            );
                            return true;
                        } catch (error) {
                            setFailure(deploymentBudgetFailureCopy(error));
                            return false;
                        }
                    }}
                />
            ) : null}
        </>
    );
}

/** Effective budgets per dossier; values differing from their default are marked. */
export function BudgetsCard({
    settings,
    onEdit,
}: {
    settings: DeploymentBudgets | undefined;
    onEdit: () => void;
}) {
    const [open, setOpen] = useState(false);
    const rows = settings ? deploymentBudgetRows(settings) : [];
    const groups = [...new Set(rows.map((row) => row.group))];
    const changedCount = rows.filter((row) => row.differsFromDefault).length;
    return (
        <Card size="sm">
            <CardHeader>
                <CardTitle>
                    <h3>Budgets</h3>
                </CardTitle>
                <CardDescription>{BUDGETS_FROZEN_COPY}</CardDescription>
            </CardHeader>
            <CardContent>
                <SummaryDisclosure
                    open={open}
                    onOpenChange={setOpen}
                    summary={
                        <span className="text-sm font-medium">
                            {!settings
                                ? "Checking"
                                : changedCount === 0
                                  ? "All at default"
                                  : `${changedCount} changed`}
                        </span>
                    }>
                    {!settings ? (
                        <div
                            role="status"
                            aria-label="Loading budgets"
                            className="space-y-2">
                            <Skeleton className="h-5 w-full" />
                            <Skeleton className="h-5 w-full" />
                            <Skeleton className="h-5 w-full" />
                        </div>
                    ) : (
                        <div className="space-y-3 xl:grid xl:grid-cols-3 xl:gap-x-8 xl:space-y-0">
                            {groups.map((group) => (
                                <div key={group} className="space-y-1.5">
                                    <p className="text-xs font-medium text-muted-foreground">
                                        {group}
                                    </p>
                                    <dl className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1.5">
                                        {rows
                                            .filter(
                                                (row) => row.group === group,
                                            )
                                            .map((row) => (
                                                <Fragment key={row.key}>
                                                    <dt className="min-w-0 truncate text-sm">
                                                        {row.label}
                                                    </dt>
                                                    <dd className="font-medium tabular-nums">
                                                        {row.value}
                                                    </dd>
                                                    <dd>
                                                        {row.differsFromDefault ? (
                                                            <Badge tone="review">
                                                                Changed
                                                            </Badge>
                                                        ) : (
                                                            <span className="text-xs text-muted-foreground">
                                                                Default
                                                            </span>
                                                        )}
                                                    </dd>
                                                </Fragment>
                                            ))}
                                    </dl>
                                </div>
                            ))}
                        </div>
                    )}
                </SummaryDisclosure>
            </CardContent>
            <CardFooter className="mt-auto">
                <Button
                    size="sm"
                    variant="outline"
                    disabled={!settings}
                    onClick={onEdit}>
                    <Icon iconNode={Settings02Icon} />
                    Edit budgets
                </Button>
            </CardFooter>
        </Card>
    );
}

function BudgetsDialog({
    settings,
    open,
    values,
    failure,
    onValuesChange,
    onClose,
    onConfirm,
}: {
    settings: DeploymentBudgets;
    open: boolean;
    values: Record<BudgetFieldKey, string>;
    failure: string | null;
    onValuesChange: (values: Record<BudgetFieldKey, string>) => void;
    onClose: () => void;
    onConfirm: (reason: string) => Promise<boolean>;
}) {
    const errors = deploymentBudgetFieldErrors(values);
    const changedPatch = deploymentBudgetChangedPatch(settings, values);
    const unchanged = Object.keys(changedPatch).length === 0;
    const changedGroups = new Set<string>([
        ...("publicContextBudget" in changedPatch
            ? ["Public context budget"]
            : []),
        ...("sourcesEnvelope" in changedPatch
            ? ["Source preparation envelope"]
            : []),
        ...("sourcesPreparationWindowMinutes" in changedPatch
            ? ["Source preparation"]
            : []),
    ]);
    const rows = deploymentBudgetRows(settings);
    const summaries = deploymentBudgetGroupSummaries(values);
    const [openSections, setOpenSections] = useState<Array<string>>([]);
    const errorSections = [
        ...new Set(
            rows.filter((row) => errors[row.key]).map((row) => row.group),
        ),
    ];
    const accordionValue = [...new Set([...openSections, ...errorSections])];
    return (
        <AdminReasonDialog
            open={open}
            title="Edit budgets"
            description={`These budgets are frozen onto each new dossier when it is created. ${BUDGETS_FROZEN_COPY}`}
            reasonLabel="Reason for this change"
            confirmLabel="Save budgets"
            pendingLabel="Saving…"
            confirmDisabled={Object.keys(errors).length > 0 || unchanged}
            onClose={onClose}
            onConfirm={onConfirm}>
            <div className="space-y-4">
                <Accordion
                    multiple
                    value={accordionValue}
                    onValueChange={(value) =>
                        setOpenSections(
                            Array.isArray(value)
                                ? value
                                : [value].filter(Boolean),
                        )
                    }>
                    {[...new Set(rows.map((row) => row.group))].map((group) => (
                        <AccordionItem key={group} value={group}>
                            <AccordionTrigger className="items-center py-3">
                                <span className="flex min-w-0 flex-col gap-0.5">
                                    <span className="flex items-center gap-2">
                                        {group}
                                        {changedGroups.has(group) ? (
                                            <Badge tone="review">Changed</Badge>
                                        ) : null}
                                    </span>
                                    <span className="text-xs font-normal text-muted-foreground">
                                        {summaries[group]}
                                    </span>
                                </span>
                            </AccordionTrigger>
                            <AccordionContent>
                                <div className="grid grid-cols-2 items-end gap-3">
                                    {rows
                                        .filter((row) => row.group === group)
                                        .map((row) => {
                                            const error = errors[row.key];
                                            return (
                                                <div
                                                    key={row.key}
                                                    className="space-y-1">
                                                    <Label
                                                        htmlFor={`budget-${row.key}`}>
                                                        {row.label}
                                                    </Label>
                                                    <Input
                                                        id={`budget-${row.key}`}
                                                        type="number"
                                                        inputMode="numeric"
                                                        min={1}
                                                        aria-invalid={
                                                            error
                                                                ? true
                                                                : undefined
                                                        }
                                                        aria-describedby={
                                                            error
                                                                ? `budget-${row.key}-error`
                                                                : undefined
                                                        }
                                                        value={values[row.key]}
                                                        onChange={(event) =>
                                                            onValuesChange({
                                                                ...values,
                                                                [row.key]:
                                                                    event.target
                                                                        .value,
                                                            })
                                                        }
                                                    />
                                                    {error ? (
                                                        <p
                                                            id={`budget-${row.key}-error`}
                                                            className="text-xs text-destructive">
                                                            {error}
                                                        </p>
                                                    ) : null}
                                                </div>
                                            );
                                        })}
                                </div>
                            </AccordionContent>
                        </AccordionItem>
                    ))}
                </Accordion>
                {unchanged ? (
                    <p className="text-xs text-muted-foreground">
                        {BUDGETS_UNCHANGED_COPY}
                    </p>
                ) : null}
                {failure ? (
                    <p role="alert" className="text-sm text-destructive">
                        {failure}
                    </p>
                ) : null}
            </div>
        </AdminReasonDialog>
    );
}

/** Query-owning wrapper for the page reading card and its edit dialog; lives inside its own LoadErrorBoundary. */
function PageReaderCardWithQuery() {
    const settings = useQuery(api.deploymentSettings.get, {});
    const update = useMutation(api.deploymentSettings.update);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [value, setValue] = useState<WebPageReader | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    return (
        <>
            <PageReaderCard
                settings={settings}
                onEdit={() => {
                    if (!settings) return;
                    setValue(settings.webPageReader);
                    setFailure(null);
                    setDialogOpen(true);
                }}
            />
            {settings && value ? (
                <PageReaderDialog
                    current={settings.webPageReader}
                    value={value}
                    open={dialogOpen}
                    failure={failure}
                    onChange={setValue}
                    onClose={() => setDialogOpen(false)}
                    onConfirm={async (reason) => {
                        try {
                            await update({
                                expectedRevision: settings.revision,
                                settings: { webPageReader: value },
                                reason,
                            });
                            toast.success(
                                "Page reading saved. It applies from the next page read.",
                            );
                            return true;
                        } catch (error) {
                            setFailure(deploymentPageReaderFailureCopy(error));
                            return false;
                        }
                    }}
                />
            ) : null}
        </>
    );
}

/** Which reader follows the publisher's own site; values differing from their default are marked. */
function PageReaderCard({
    settings,
    onEdit,
}: {
    settings: DeploymentBudgets | undefined;
    onEdit: () => void;
}) {
    const [open, setOpen] = useState(false);
    const rows = settings ? deploymentPageReaderRows(settings) : [];
    const changedCount = rows.filter((row) => row.differsFromDefault).length;
    return (
        <Card size="sm">
            <CardHeader>
                <CardTitle>
                    <h3>Page reading</h3>
                </CardTitle>
                <CardDescription>
                    How public web pages are read. Changes apply from the next
                    page read.
                </CardDescription>
            </CardHeader>
            <CardContent>
                <SummaryDisclosure
                    open={open}
                    onOpenChange={setOpen}
                    summary={
                        <span className="text-sm font-medium">
                            {!settings
                                ? "Checking"
                                : changedCount === 0
                                  ? "All at default"
                                  : `${changedCount} changed`}
                        </span>
                    }>
                    {!settings ? (
                        <div
                            role="status"
                            aria-label="Loading page reading"
                            className="space-y-2">
                            <Skeleton className="h-10 w-full" />
                            <Skeleton className="h-10 w-full" />
                        </div>
                    ) : (
                        <dl className="space-y-3">
                            {rows.map((row) => (
                                <div key={row.key} className="space-y-0.5">
                                    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3">
                                        <dt className="min-w-0 text-sm">
                                            {row.label}
                                        </dt>
                                        <dd className="font-medium">
                                            {row.value}
                                        </dd>
                                        <dd>
                                            {row.differsFromDefault ===
                                            null ? null : row.differsFromDefault ? (
                                                <Badge tone="review">
                                                    Changed
                                                </Badge>
                                            ) : (
                                                <span className="text-xs text-muted-foreground">
                                                    Default
                                                </span>
                                            )}
                                        </dd>
                                    </div>
                                    <dd className="text-xs text-muted-foreground">
                                        {row.help}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    )}
                </SummaryDisclosure>
            </CardContent>
            <CardFooter className="mt-auto">
                <Button
                    size="sm"
                    variant="outline"
                    disabled={!settings}
                    onClick={onEdit}>
                    <Icon iconNode={Settings02Icon} />
                    Edit page reading
                </Button>
            </CardFooter>
        </Card>
    );
}

function PageReaderDialog({
    current,
    value,
    open,
    failure,
    onChange,
    onClose,
    onConfirm,
}: {
    current: WebPageReader;
    value: WebPageReader;
    open: boolean;
    failure: string | null;
    onChange: (value: WebPageReader) => void;
    onClose: () => void;
    onConfirm: (reason: string) => Promise<boolean>;
}) {
    const usesFirecrawl = value.fallback === "firecrawl";
    const unchanged =
        value.fallback === current.fallback &&
        value.firecrawlAccess === current.firecrawlAccess;
    return (
        <AdminReasonDialog
            open={open}
            title="Edit page reading"
            description="These settings apply to the whole deployment, from the next page read."
            reasonLabel="Reason for this change"
            confirmLabel="Save page reading"
            pendingLabel="Saving…"
            confirmDisabled={unchanged}
            onClose={onClose}
            onConfirm={onConfirm}>
            <div className="space-y-4">
                <ReaderSelect
                    id="page-reader-fallback"
                    label="Fallback page reader"
                    help={
                        usesFirecrawl
                            ? `${PAGE_READER_FALLBACK_HELP} ${FIRECRAWL_KEY_HELP}`
                            : PAGE_READER_FALLBACK_HELP
                    }
                    value={value.fallback}
                    options={PAGE_READER_LABELS}
                    onChange={(fallback) => onChange({ ...value, fallback })}
                />
                <ReaderSelect
                    id="firecrawl-access"
                    label="Firecrawl access"
                    help={
                        usesFirecrawl
                            ? FIRECRAWL_ACCESS_HELP
                            : FIRECRAWL_ACCESS_UNUSED_HELP
                    }
                    disabled={!usesFirecrawl}
                    value={value.firecrawlAccess}
                    options={FIRECRAWL_ACCESS_LABELS}
                    onChange={(firecrawlAccess) =>
                        onChange({ ...value, firecrawlAccess })
                    }
                />
                {unchanged ? (
                    <p className="text-xs text-muted-foreground">
                        {BUDGETS_UNCHANGED_COPY}
                    </p>
                ) : null}
                {failure ? (
                    <p role="alert" className="text-sm text-destructive">
                        {failure}
                    </p>
                ) : null}
            </div>
        </AdminReasonDialog>
    );
}

function ReaderSelect<Value extends string>({
    id,
    label,
    help,
    value,
    options,
    disabled = false,
    onChange,
}: {
    id: string;
    label: string;
    help: string;
    value: Value;
    options: Record<Value, string>;
    disabled?: boolean;
    onChange: (value: Value) => void;
}) {
    const entries = Object.entries(options) as Array<[Value, string]>;
    return (
        <div className="space-y-1">
            <Label htmlFor={id}>{label}</Label>
            <Select
                value={value}
                disabled={disabled}
                items={entries.map(([value, label]) => ({ value, label }))}
                onValueChange={(next) => {
                    if (next !== null) onChange(next as Value);
                }}>
                <SelectTrigger
                    id={id}
                    className="w-full"
                    aria-label={label}
                    aria-describedby={`${id}-help`}>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                    {entries.map(([option, optionLabel]) => (
                        <SelectItem key={option} value={option}>
                            {optionLabel}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            <p id={`${id}-help`} className="text-xs text-muted-foreground">
                {help}
            </p>
        </div>
    );
}

function AgentModelsCard({
    config,
    onOpenModels,
}: {
    config: FunctionReturnType<typeof api.modelConfiguration.list> | undefined;
    onOpenModels: () => void;
}) {
    const agents = config?.agents.filter((agent) => agent.implemented) ?? [];
    return (
        <Card size="sm">
            <CardHeader>
                <CardTitle>
                    <h3>Agent models</h3>
                </CardTitle>
                <CardDescription>
                    The model each connected agent uses.
                </CardDescription>
            </CardHeader>
            <CardContent>
                {!config ? (
                    <div
                        role="status"
                        aria-label="Loading agent models"
                        className="space-y-2">
                        <Skeleton className="h-5 w-full" />
                        <Skeleton className="h-5 w-full" />
                    </div>
                ) : (
                    <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2">
                        {agents.map((agent) => {
                            const assignment = config.assignments.find(
                                (a) => a.agent === agent.agent,
                            );
                            const model = config.models.find(
                                (m) => m._id === assignment?.catalogId,
                            );
                            return (
                                <Fragment key={agent.agent}>
                                    <dt className="min-w-0">
                                        <span className="block truncate font-medium">
                                            {agent.label}
                                        </span>
                                        <span className="block truncate text-xs text-muted-foreground">
                                            {model?.label ??
                                                "No model assigned"}
                                        </span>
                                    </dt>
                                    <dd>
                                        {model ? (
                                            <AdminModelStatusBadge
                                                model={model}
                                            />
                                        ) : (
                                            <AdminMarkBadge mark="unassigned" />
                                        )}
                                    </dd>
                                </Fragment>
                            );
                        })}
                    </dl>
                )}
            </CardContent>
            <CardFooter className="mt-auto">
                <Button size="sm" variant="outline" onClick={onOpenModels}>
                    <Icon iconNode={Settings02Icon} />
                    Manage models
                </Button>
            </CardFooter>
        </Card>
    );
}

function RecentSpendCard({
    providerCalls,
    onOpenActivity,
}: {
    providerCalls: Operations["providerCalls"];
    onOpenActivity: () => void;
}) {
    const spend = adminRecentSpend(providerCalls);
    return (
        <Card size="sm">
            <CardHeader>
                <CardTitle>
                    <h3>Recent spend</h3>
                </CardTitle>
                <CardDescription>
                    Across the last {spend.attempts} provider attempts.
                </CardDescription>
            </CardHeader>
            <CardContent>
                <AdminSpendFigures spend={spend} />
            </CardContent>
            <CardFooter className="mt-auto">
                <Button
                    size="sm"
                    variant="outline"
                    className="w-full"
                    onClick={onOpenActivity}>
                    <Icon iconNode={Analytics01Icon} />
                    View activity
                </Button>
            </CardFooter>
        </Card>
    );
}

/** Confirmed cost, unconfirmed costs and failures for a set of recent provider attempts. */
export function AdminSpendFigures({
    spend,
}: {
    spend: ReturnType<typeof adminRecentSpend>;
}) {
    return (
        <dl className="grid grid-cols-3 gap-3">
            {[
                ["Confirmed cost", formatAdminCost(spend.confirmedCost)],
                ["Unconfirmed", String(spend.unconfirmed)],
                ["Failed attempts", String(spend.failed)],
            ].map(([label, value]) => (
                <div key={label} className="min-w-0 space-y-1">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="text-base font-medium tabular-nums">
                        {value}
                    </dd>
                </div>
            ))}
        </dl>
    );
}

function PaidWorkDialog({
    target,
    onClose,
}: {
    target: boolean | null;
    onClose: () => void;
}) {
    const setPaidWorkEnabled = useMutation(
        api.adminOperations.setPaidWorkEnabled,
    );
    return (
        <AdminReasonDialog
            open={target !== null}
            title={target ? "Turn paid work on" : "Stop paid work"}
            description={
                target
                    ? "Provider attempts become possible again for research, preparation and Research partner replies."
                    : "This blocks every new provider attempt server-side. Human checkpoints and existing results stay reviewable."
            }
            reasonLabel="Reason for this change"
            confirmLabel={target ? "Turn on" : "Stop paid work"}
            pendingLabel="Saving…"
            destructive={target === false}
            onClose={onClose}
            onConfirm={async (reason) => {
                if (target === null) return false;
                try {
                    await setPaidWorkEnabled({ enabled: target, reason });
                    toast.success(
                        target
                            ? "Paid work enabled. New provider attempts are allowed."
                            : "Paid work disabled. New provider attempts are blocked.",
                    );
                    return true;
                } catch {
                    toast.error("We couldn’t update paid work. Try again.");
                    return false;
                }
            }}
        />
    );
}
