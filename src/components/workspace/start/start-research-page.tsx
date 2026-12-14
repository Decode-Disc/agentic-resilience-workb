"use client";

import { api } from "@convex/_generated/api";
import { ArrowRight01Icon, Attachment01Icon } from "@hugeicons/core-free-icons";
import { useNavigate } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ComposerToolbar } from "@/components/composer/composer";
import { ComposerToolsMenu } from "@/components/composer/tools-menu";
import Icon from "@/components/icon";
import { LoadErrorBoundary } from "@/components/load-error-boundary";
import { Button } from "@/components/ui/button";
import { LoadErrorAlert } from "@/components/ui/load-error-alert";
import { Spinner } from "@/components/ui/spinner";
import { WorkbenchUiRoot } from "@/components/workbench-ui/root";
import { AddSourceDialog } from "@/components/workspace/add-source-dialog";
import {
    type CoveragePreset,
    CoveragePresetPicker,
} from "@/components/workspace/coverage-preset-picker";
import { DeploymentReadinessWarning } from "@/components/workspace/deployment-readiness-warning";
import { useInvitationAccess } from "@/components/workspace/invitation-access-context";
import {
    ResearchComposerView,
    researchAngleText,
} from "@/components/workspace/start/research-composer-view";
import { ResearchModelPicker } from "@/components/workspace/start/research-model-picker";
import { StartDossierHeading } from "@/components/workspace/start/start-dossier-heading";
import {
    CompanyMandatePanel,
    StartAngleSuggestions,
    StartEntryScreen,
    StartShowcaseCard,
} from "@/components/workspace/start/start-entry-screens";
import {
    type CompanyCandidate,
    useCompanySearch,
    withKnownWebsites,
} from "@/components/workspace/start/use-company-search";
import { useAnonymousSession } from "@/hooks/use-anonymous-session";
import { useQuickTextFill } from "@/hooks/use-quick-text-fill";
import {
    companyLookupErrorMessage,
    sourceAddErrorMessage,
} from "@/lib/presentation/research-copy";
import { cn } from "@/lib/utils";
import styles from "./start-screens.module.css";

type PreflightResult = FunctionReturnType<
    typeof api.companyResolutionActions.preflight
>;
type ManualSourceResult = FunctionReturnType<
    typeof api.sourceActions.submitManualUrl
>;
type PreparedManualSource = Extract<ManualSourceResult, { kind: "prepared" }>;

const viewEnterTransition = {
    type: "spring" as const,
    stiffness: 360,
    damping: 30,
    mass: 0.8,
};
const viewExitTransition = {
    duration: 0.14,
    ease: [0.32, 0.72, 0, 1] as const,
};

/** Owns the initial dossier journey; the composer view owns only input presentation. */
export function StartResearchPage() {
    const { isSessionReady, sessionError, retrySession } =
        useAnonymousSession();
    return (
        <WorkbenchUiRoot>
            {sessionError ? (
                <LoadErrorAlert
                    title="Research workspace unavailable"
                    description="We couldn’t prepare your research workspace."
                    onRetry={retrySession}
                />
            ) : (
                <StartResearchContent isSessionReady={isSessionReady} />
            )}
        </WorkbenchUiRoot>
    );
}

function StartResearchContent({ isSessionReady }: { isSessionReady: boolean }) {
    const placeholderText =
        "Describe the resilience question (optional). Type @ to add the company.";
    const navigate = useNavigate();
    const searchCompanies = useAction(api.companyResolutionActions.search);
    const preflight = useAction(api.companyResolutionActions.preflight);
    const warmUpCompanySearch = useAction(api.companyResolutionActions.warmUp);
    const confirmCompany = useMutation(api.framing.confirmCompany);
    const submitManualUrl = useAction(api.sourceActions.submitManualUrl);
    const reduceMotion = useReducedMotion();
    const [modelChoice, setModelChoice] =
        useState<
            NonNullable<
                FunctionArgs<
                    typeof api.framing.confirmCompany
                >["modelSelection"]
            >
        >();
    const [researchAngle, setResearchAngle] = useState("");
    const { inputRef: angleRef, fill: fillAngle } =
        useQuickTextFill<HTMLElement>(setResearchAngle);
    const rawCompanySearch = useCompanySearch({
        search: searchCompanies,
        ready: isSessionReady,
    });
    const visibleCiks = rawCompanySearch.pageItems.map(({ cik }) => cik);
    const companySearch = withKnownWebsites(
        rawCompanySearch,
        useQuery(
            api.companyResolution.knownWebsites,
            visibleCiks.length > 0 ? { ciks: visibleCiks } : "skip",
        ),
    );
    useEffect(() => {
        // Best effort: a failed warm-up only means the first search loads the SEC list itself.
        if (isSessionReady) warmUpCompanySearch({}).catch(() => undefined);
    }, [isSessionReady, warmUpCompanySearch]);
    const [coveragePreset, setCoveragePreset] =
        useState<CoveragePreset>("balanced");
    const [resolution, setResolution] = useState<PreflightResult | null>(null);
    const [view, setView] = useState<"compose" | "confirm">("compose");
    const [slotOpen, setSlotOpen] = useState(false);
    /** The company being confirmed; shown in the slot until the confirmation settles. */
    const [selecting, setSelecting] = useState<CompanyCandidate | null>(null);
    const [isCreatingDossier, setIsCreatingDossier] = useState(false);
    const [selectionError, setSelectionError] = useState<string | null>(null);
    const [creationError, setCreationError] = useState<string | null>(null);
    const [referencesOpen, setReferencesOpen] = useState(false);
    const [manualSources, setManualSources] = useState<
        Array<PreparedManualSource>
    >([]);
    const creationKey = useRef<string | null>(null);
    /** Continue pressed while the chosen company was still being confirmed; honoured once it is. */
    const [continueRequested, setContinueRequested] = useState(false);
    const continueRequestedRef = useRef(false);
    const requestContinue = (requested: boolean) => {
        continueRequestedRef.current = requested;
        setContinueRequested(requested);
    };

    const selectCompany = async (candidate: CompanyCandidate) => {
        if (selecting) return false;
        setSelectionError(null);
        setSelecting(candidate);
        setSlotOpen(false);
        try {
            const result = await preflight({ cik: candidate.cik });
            setResolution(result);
            setCreationError(null);
            creationKey.current = null;
            if (continueRequestedRef.current) setView("confirm");
            return true;
        } catch (error) {
            setSelectionError(companyLookupErrorMessage(error));
            return false;
        } finally {
            setSelecting(null);
            requestContinue(false);
        }
    };

    const clearResolution = () => {
        companySearch.reset();
        setResolution(null);
        setView("compose");
        setSelectionError(null);
        setCreationError(null);
        creationKey.current = null;
    };

    const createDossier = async () => {
        if (!resolution || isCreatingDossier) return;

        setIsCreatingDossier(true);
        setCreationError(null);
        creationKey.current ??= crypto.randomUUID();

        try {
            const result = await confirmCompany({
                preflightId: resolution.preflightId,
                idempotencyKey: creationKey.current,
                coveragePreset,
                ...(modelChoice ? { modelSelection: modelChoice } : {}),
                researchAngle: researchAngleText(researchAngle) || undefined,
                manualSourcePreparationIds:
                    manualSources.length > 0
                        ? manualSources.map(
                              ({ preparationId }) => preparationId,
                          )
                        : undefined,
            });
            await navigate({
                to: "/workspace/$runId",
                params: { runId: result.runId },
                search: { section: "overview" },
            });
        } catch (error) {
            const sourceErrorMessage = sourceAddErrorMessage(error);
            setCreationError(
                sourceErrorMessage === "We couldn't add that source. Try again."
                    ? "We couldn't start this research dossier. Try again."
                    : sourceErrorMessage,
            );
            setIsCreatingDossier(false);
        }
    };

    const form = (
        <section
            className="@container/research-composer w-full overflow-visible"
            aria-label="Research launch">
            <LoadErrorBoundary
                variant="compact"
                retryLabel="Retry capability check"
                title="Workspace capabilities unavailable"
                description="We couldn't check which capabilities are available. Your research draft is kept; try again.">
                <DeploymentReadinessWarning
                    enabled={isSessionReady}
                    needed={[
                        "workbench_agent",
                        "public_context_search",
                        "sources_mission",
                    ]}
                    className="mb-4"
                />
            </LoadErrorBoundary>
            <AnimatePresence initial={false} mode="wait">
                {view === "compose" ? (
                    <motion.div
                        key="compose"
                        className={cn("min-w-0", styles.viewOrigin)}
                        initial={
                            reduceMotion ? false : { opacity: 0, scale: 0.97 }
                        }
                        animate={{ opacity: 1, scale: 1 }}
                        exit={
                            reduceMotion
                                ? {
                                      opacity: 1,
                                      transition: { duration: 0 },
                                  }
                                : {
                                      opacity: 0,
                                      scale: 0.985,
                                      transition: viewExitTransition,
                                  }
                        }
                        transition={
                            reduceMotion ? { duration: 0 } : viewEnterTransition
                        }>
                        <ResearchComposerView
                            inputRef={angleRef}
                            value={researchAngle}
                            onValueChange={setResearchAngle}
                            placeholder={placeholderText}
                            company={selecting ?? resolution?.company ?? null}
                            selectingCik={selecting?.cik ?? null}
                            selectionError={selectionError}
                            search={companySearch}
                            onSelectCompany={selectCompany}
                            onRemoveCompany={clearResolution}
                            slotOpen={slotOpen}
                            onSlotOpenChange={setSlotOpen}
                            suggestions={
                                <StartAngleSuggestions
                                    angles={[
                                        {
                                            id: "coordination",
                                            label: "Who controls the workflow once agents handle the intake?",
                                        },
                                        {
                                            id: "integration",
                                            label: "Which integrations would an agent have to replace?",
                                        },
                                        {
                                            id: "value",
                                            label: "Where could value move if agents coordinate the work?",
                                        },
                                    ]}
                                    onSelect={(id) =>
                                        fillAngle(
                                            id === "coordination"
                                                ? "Who controls the workflow once agents handle the intake?"
                                                : id === "integration"
                                                  ? "Which integrations would an agent have to replace?"
                                                  : "Where could value move if agents coordinate the work?",
                                        )
                                    }
                                />
                            }
                            toolbar={
                                <ComposerToolbar
                                    tools={
                                        <>
                                            <ComposerToolsMenu
                                                count={manualSources.length}
                                                items={[
                                                    {
                                                        label: "Attach references",
                                                        icon: Attachment01Icon,
                                                        description:
                                                            "Add public HTTPS links as research inputs",
                                                        onSelect: () =>
                                                            setReferencesOpen(
                                                                true,
                                                            ),
                                                    },
                                                ]}
                                            />
                                            <LoadErrorBoundary
                                                variant="compact"
                                                title="Model choices unavailable"
                                                description="Your research draft is kept. Retry to choose a model.">
                                                <ResearchModelPicker
                                                    ready={isSessionReady}
                                                    pending={isCreatingDossier}
                                                    choice={modelChoice}
                                                    onSelect={setModelChoice}
                                                />
                                            </LoadErrorBoundary>
                                        </>
                                    }
                                    action={
                                        <Button
                                            type="button"
                                            aria-label={
                                                resolution || selecting
                                                    ? "Continue"
                                                    : "Choose the company to continue"
                                            }
                                            aria-busy={
                                                continueRequested || undefined
                                            }
                                            onClick={() =>
                                                selecting
                                                    ? requestContinue(true)
                                                    : resolution
                                                      ? setView("confirm")
                                                      : setSlotOpen(true)
                                            }
                                            variant="round"
                                            className="size-10">
                                            {continueRequested ? (
                                                <Spinner aria-hidden="true" />
                                            ) : (
                                                <Icon
                                                    iconNode={ArrowRight01Icon}
                                                    size={18}
                                                />
                                            )}
                                        </Button>
                                    }
                                />
                            }
                        />
                    </motion.div>
                ) : resolution ? (
                    <motion.div
                        key="confirm"
                        className={cn("w-full", styles.viewOrigin)}
                        initial={
                            reduceMotion ? false : { opacity: 0, scale: 0.96 }
                        }
                        animate={{ opacity: 1, scale: 1 }}
                        exit={
                            reduceMotion
                                ? {
                                      opacity: 1,
                                      transition: { duration: 0 },
                                  }
                                : {
                                      opacity: 0,
                                      scale: 0.985,
                                      transition: viewExitTransition,
                                  }
                        }
                        transition={
                            reduceMotion ? { duration: 0 } : viewEnterTransition
                        }>
                        <LoadErrorBoundary
                            title="Workspace access unavailable"
                            description="We couldn’t verify your workspace access."
                            variant="compact">
                            <ResearchCompanyConfirmation
                                company={resolution.company}
                                coverage={
                                    <CoveragePresetPicker
                                        value={coveragePreset}
                                        onChange={setCoveragePreset}
                                    />
                                }
                                error={creationError ?? undefined}
                                onBack={() => setView("compose")}
                                isSessionReady={isSessionReady}
                                isCreatingDossier={isCreatingDossier}
                                onConfirm={createDossier}
                            />
                        </LoadErrorBoundary>
                    </motion.div>
                ) : null}
            </AnimatePresence>
        </section>
    );
    return (
        <>
            {view === "compose" ? (
                <StartEntryScreen
                    composer={form}
                    showcase={
                        <StartShowcaseCard
                            title="Who holds the photo-led claim workflow?"
                            description="CCC Intelligent Solutions · illustrative workspace, not live research"
                            onOpen={() =>
                                void navigate({
                                    to: "/prototype/workspace",
                                    search: { variant: "a" },
                                })
                            }
                        />
                    }
                />
            ) : (
                <div className={styles.entry}>
                    <StartDossierHeading />
                    {form}
                </div>
            )}

            <AddSourceDialog
                open={referencesOpen}
                onOpenChange={setReferencesOpen}
                urls={manualSources.map(({ canonicalUrl }) => canonicalUrl)}
                onUrlsChange={(urls) =>
                    setManualSources((current) =>
                        current.filter(({ canonicalUrl }) =>
                            urls.includes(canonicalUrl),
                        ),
                    )
                }
                onAdd={async (url) => {
                    const result = await submitManualUrl({
                        requestKey: crypto.randomUUID(),
                        url,
                        target: {
                            kind: "prelaunch",
                            collectionKey: "research-composer",
                        },
                    });
                    if (result.kind !== "prepared") {
                        throw new Error("Unexpected manual source result");
                    }
                    setManualSources((current) =>
                        current.some(
                            ({ canonicalUrl }) =>
                                canonicalUrl === result.canonicalUrl,
                        )
                            ? current
                            : [...current, result],
                    );
                }}
            />
        </>
    );
}

function ResearchCompanyConfirmation({
    isSessionReady,
    isCreatingDossier,
    onConfirm,
    company,
    coverage,
    error,
    onBack,
}: {
    isSessionReady: boolean;
    isCreatingDossier: boolean;
    onConfirm: () => Promise<void>;
    company: PreflightResult["company"];
    coverage: import("react").ReactNode;
    error?: string;
    onBack: () => void;
}) {
    const visitor = useQuery(
        api.visitors.current,
        isSessionReady ? {} : "skip",
    );
    const { openInvitationDrawer, resolveInvitationDrawer, isOpen } =
        useInvitationAccess();
    useEffect(() => {
        if (isOpen && visitor?.admitted) {
            void resolveInvitationDrawer(
                { visitorId: visitor._id, role: visitor.role },
                "session",
            ).catch(() => {
                toast.error(
                    "Access is available, but we couldn’t continue. Try again.",
                );
            });
        }
    }, [visitor, isOpen, resolveInvitationDrawer]);

    const confirm = () => {
        if (isCreatingDossier || !isSessionReady || visitor === undefined) {
            return;
        }
        if (!visitor?.admitted) {
            openInvitationDrawer({
                onSuccess: () => {
                    void onConfirm();
                },
            });
            return;
        }
        void onConfirm();
    };

    return (
        <CompanyMandatePanel
            company={company}
            coverage={coverage}
            pending={isCreatingDossier}
            checkingAccess={!isSessionReady || visitor === undefined}
            error={error}
            onChangeCompany={onBack}
            onConfirm={confirm}
            mandate={
                <>
                    <p>
                        Primary sources first: SEC filings and company material,
                        then public third-party sources.
                    </p>
                    <p>
                        Counter-evidence is always sought. Every claim stays
                        traceable to a passage.
                    </p>
                    <p className="text-muted-foreground">
                        Bounded effort. You are asked only for important
                        exceptions.
                    </p>
                </>
            }
        />
    );
}
