import { ArrowRight01Icon, Attachment01Icon } from "@hugeicons/core-free-icons";
import type { ComponentProps } from "react";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AgentByline } from "@/components/chat/agent-identity";
import { SOURCES_AGENT } from "@/components/chat/conversation-agent";
import { ConversationHistory } from "@/components/chat/conversation-history";
import type { ConversationMissionSnapshot } from "@/components/chat/conversation-mission";
import { CompanyFaviconAvatar } from "@/components/company-favicon-avatar";
import { ComposerToolbar } from "@/components/composer/composer";
import { ComposerToolsMenu } from "@/components/composer/tools-menu";
import Icon from "@/components/icon";
import {
    Popover,
    PopoverContent,
    PopoverTitle,
    PopoverTrigger,
} from "@/components/ui/popover";
import { PreviewApproval } from "./approval-examples";
import { usePreviewModelSelector } from "./preview-model-selector";
import "./preview-controls.css";
import {
    ConversationApprovalProvider,
    ConversationComposer,
    ConversationContext,
    type ConversationWorkItem,
} from "@/components/chat/workbench-conversation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { WorkbenchShellSurface } from "@/components/workbench-shell/workbench-shell-surface";
import { WorkbenchIcon } from "@/components/workbench-ui/glyphs";
import { OutcomeCard } from "@/components/workbench-ui/outcome-card";
import { WorkbenchUiRoot } from "@/components/workbench-ui/root";
import { SourcingLane } from "@/components/workbench-ui/sourcing-lane";
import { AddSourceDialog } from "@/components/workspace/add-source-dialog";
import {
    type CoveragePreset,
    CoveragePresetPicker,
} from "@/components/workspace/coverage-preset-picker";
import { SourcesPreparationResult } from "@/components/workspace/sources/sources-screens";
import {
    type DossierDocument,
    DossierDocuments,
    documentCountLabel,
} from "@/components/workspace/start/dossier-documents";
import {
    FramingCitationReader,
    FramingSourceDocument,
    type FramingUncertainty,
} from "@/components/workspace/start/framing-citations";
import { programLabels } from "@/components/workspace/start/program-slots";
import { ResearchComposerView } from "@/components/workspace/start/research-composer-view";
import { StartDossierHeading } from "@/components/workspace/start/start-dossier-heading";
import {
    CompanyMandatePanel,
    FramingClarification,
    FramingProposal,
    StageOverview,
    StartAngleSuggestions,
    StartEntryScreen,
    type StartFramingQuestion,
    StartFramingScreen,
    StartResearchScreen,
    StartShowcaseCard,
    StartSourceCounts,
    StartSourceStages,
    StartSourcesHeader,
} from "@/components/workspace/start/start-screens";
import { useCompanySearch } from "@/components/workspace/start/use-company-search";
import { useQuickTextFill } from "@/hooks/use-quick-text-fill";
import { useResponsive } from "@/hooks/use-responsive";
import { dossierStages } from "@/lib/presentation/sources";
import { preparationView } from "./sources-fixture-data";
import {
    activityClarification,
    guidedExamples,
    preparationQuestionExample,
    report,
    type StartConversationPreview,
    sourcePreparation,
    useStartConversationPreview,
} from "./start-conversation-preview";
import "./start-screen-preview.css";

const sharedReviewQuestion = {
    id: "review-authority",
    text: "Who can reverse a decision about a disputed estimate?",
    scopeLabel: "Only for Oct 15 acquisition agreement or Reinspection launch",
};
const announcementComparison: FramingUncertainty = {
    eventPhrase: "the latest announcement",
    sentence:
        "Two announcements could change how insurers review estimates. Which one did you mean?",
    candidates: [
        {
            id: "agreement",
            questions: [
                {
                    id: "agreement",
                    text: "Does the acquisition agreement change who controls the platform?",
                },
            ],
            label: "Oct 15 acquisition agreement",
            passages: [
                {
                    publisher: "Illustrative company release",
                    publishedAt: Date.UTC(2026, 9, 15),
                    excerpt:
                        "The parties signed an agreement to acquire the claims platform. Today, insurers use the platform to assign estimates to repair partners and review the resulting invoices. Under the agreement, the buyer would operate that review service alongside its existing claims software. Insurers would continue to set their own approval thresholds. The announcement gives no timetable for moving customers onto the combined service.",
                    readerReference: "example-agreement",
                },
            ],
        },
        {
            id: "launch",
            questions: [
                {
                    id: "launch",
                    text: "Can insurers override estimate review through the reinspection launch?",
                },
            ],
            label: "Reinspection launch",
            passages: [],
        },
    ],
};
const sharedAnnouncementComparison: FramingUncertainty = {
    ...announcementComparison,
    sentence:
        "Several announcements could change how insurers review estimates. Which one did you mean?",
    candidates: [
        ...announcementComparison.candidates.map((candidate) => ({
            ...candidate,
            questions: [sharedReviewQuestion, ...candidate.questions],
        })),
        {
            id: "pilot",
            label: "Claims payment pilot",
            questions: [],
            passages: [],
        },
    ],
};

export const startScreenNames = [
    "composer",
    "confirm",
    "framing",
    "framing-citations",
    "framing-shared-citations",
    "launched",
    "handoff",
] as const;
export type StartScreenName = (typeof startScreenNames)[number];
const company = {
    legalName: "CCC Intelligent Solutions Holdings Inc.",
    ticker: "CCCS",
    exchange: "Nasdaq",
    cik: "1818201",
    websiteUrl: "https://www.cccis.com",
};
const angles = [
    "Who controls the workflow once agents handle the intake?",
    "Which integrations would an agent have to replace?",
    "Where could value move if agents coordinate the work?",
];
function PreviewControls({ children }: { children: ReactNode }) {
    const controls = (
        <section
            className="start-preview-scenarios"
            aria-label="Illustrative framing scenarios">
            {children}
        </section>
    );
    const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
    useLayoutEffect(() => {
        setToolbar(document.getElementById("start-preview-controls"));
    }, []);
    return toolbar ? createPortal(controls, toolbar) : controls;
}
/** Keeps gallery diagnostics available without taking space from the conversation. */
function PreviewTools({ children }: { children: ReactNode }) {
    return (
        <Popover>
            <PopoverTrigger render={<Button variant="outline" size="sm" />}>
                Preview tools
            </PopoverTrigger>
            <PopoverContent align="end" className="preview-tools-panel">
                <PopoverTitle>Preview tools</PopoverTitle>
                {children}
            </PopoverContent>
        </Popover>
    );
}
const galleryDocument = (
    id: string,
    title: string,
    reading: DossierDocument["reading"],
    host: string,
    extra: Partial<DossierDocument> = {},
): DossierDocument => ({
    id: id as DossierDocument["id"],
    title,
    url: `https://${host}/illustrative`,
    reading,
    analystSupplied: false,
    ...extra,
});
const galleryDocuments = [
    galleryDocument(
        "deck",
        "Investor day 2025 deck",
        "full",
        "company.example",
        {
            analystSupplied: true,
        },
    ),
    galleryDocument(
        "estimates",
        "Insurers route photo claims to partner-run estimating agents",
        "full",
        "tradejournal.example",
        { publishedAt: Date.UTC(2026, 11, 8) },
    ),
    galleryDocument(
        "links",
        "Repairers test direct links that skip the claims platform",
        "partial",
        "dailyledger.example",
    ),
    galleryDocument("interim", "10-Q · 2026-11-04", "not_captured", "sec.gov", {
        publishedAt: Date.UTC(2026, 10, 4),
    }),
    galleryDocument(
        "buyers",
        "Claims software buyers ask for open integrations across insurers, repair networks and the estimating tools they already run",
        "not_captured",
        "buyersguide.example",
    ),
    galleryDocument("annual", "Annual report 2025", "full", "company.example", {
        publishedAt: Date.UTC(2026, 1, 20),
    }),
    galleryDocument(
        "network",
        "How repair networks choose their estimating tools",
        "full",
        "repairweekly.example",
        { publishedAt: Date.UTC(2026, 8, 3) },
    ),
];
const readGalleryDocument = async () => ({
    status: "ready" as const,
    sections: [
        {
            id: "estimates",
            heading: "Partner-run estimates",
            passages: [
                "Two insurers now send a share of photo-led claims to estimating agents run by their repair partners. The agents read the photos, propose a repair cost and return the estimate to the insurer.",
                "The claims platform still records the assignment and the approval. Both insurers said they had not replaced it, and neither gave a date for doing so.",
                "Repairers described the change as a way to shorten the first estimate, not as a new system of record.",
            ].map((quotation, order) => ({ order, quotation })),
        },
    ],
});
const announce = (detail: string) =>
    window.dispatchEvent(
        new CustomEvent("workbench-example-action", {
            detail: `Illustrative · ${detail}`,
        }),
    );
function PreviewResearchContext({
    activities,
    missions,
    scope,
    questions,
    openEvent,
    hasReference,
    scopePending = false,
    onChangeScope,
    open,
    onOpenChange,
    onInspectFraming,
    onSelectQuestion,
    launched = false,
}: {
    launched?: boolean;
    activities: readonly ConversationWorkItem[];
    missions: readonly ConversationMissionSnapshot[];
    scope: string;
    questions: readonly StartFramingQuestion[];
    openEvent?: FramingUncertainty;
    hasReference: boolean;
    scopePending?: boolean;
    onChangeScope?: () => void;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    onInspectFraming?: () => void;
    onSelectQuestion?: (id: string) => void;
}) {
    const documents = hasReference ? galleryDocuments : [];
    return (
        <ConversationContext
            open={open}
            onOpenChange={onOpenChange}
            title={`${company.ticker} · Research`}
            icon={<CompanyFaviconAvatar company={company} size="xs" />}
            activities={activities}
            missions={missions}
            onChangeScope={onChangeScope}
            onSelectQuestion={onSelectQuestion}
            scope={scopePending ? "Scope being clarified" : scope}
            questions={programLabels(
                questions,
                openEvent,
                (q) => q.shortLabel ?? q.label,
            )}
            scopeAction={
                onInspectFraming && (
                    <Button
                        variant="ghost"
                        size="xs"
                        onClick={onInspectFraming}>
                        View framing
                    </Button>
                )
            }
            sourcesSummary={documentCountLabel(documents.length)}
            sourcesHelp="References and saved captures do not establish factual support."
            sources={
                <DossierDocuments
                    sources={documents}
                    readDocument={readGalleryDocument}
                    afterLaunch={
                        launched
                            ? {
                                  openDocument: () =>
                                      announce("opens the reader in Documents"),
                                  inspectDocuments: () =>
                                      announce("opens Documents"),
                              }
                            : undefined
                    }
                />
            }
        />
    );
}
const galleryCompanies = [
    company,
    {
        legalName: "Guidewire Software, Inc.",
        ticker: "GWRE",
        exchange: "NYSE",
        cik: "1528396",
    },
    {
        legalName: "Duck Creek Technologies, Inc.",
        ticker: "DCT",
        exchange: "Nasdaq",
        cik: "1160951",
    },
    {
        legalName: "Lemonade, Inc.",
        ticker: "LMND",
        exchange: "NYSE",
        cik: "1691421",
    },
    {
        legalName: "Salesforce, Inc.",
        ticker: "CRM",
        exchange: "NYSE",
        cik: "1108524",
    },
    {
        legalName: "CrowdStrike Holdings, Inc.",
        ticker: "CRWD",
        exchange: "Nasdaq",
        cik: "1535527",
    },
    {
        legalName: "Palantir Technologies Inc.",
        ticker: "PLTR",
        exchange: "Nasdaq",
        cik: "1321655",
    },
];

/** Illustrative company search: "fail" shows the unavailable state, "inc" fills two pages. */
async function searchGalleryCompanies({ query }: { query: string }) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    const needle = query.toLowerCase();
    if (needle.includes("fail")) throw new Error("Illustrative failure");
    return galleryCompanies.filter(
        (entry) =>
            entry.legalName.toLowerCase().includes(needle) ||
            entry.ticker.toLowerCase().startsWith(needle) ||
            entry.cik.includes(needle),
    );
}

function EntryExample({
    modelControls,
}: {
    modelControls: ReturnType<typeof usePreviewModelSelector>;
}) {
    const [value, setValue] = useState("");
    const { inputRef: composerRef, fill: fillComposer } =
        useQuickTextFill<HTMLElement>(setValue);
    const search = useCompanySearch({
        search: searchGalleryCompanies,
        ready: true,
    });
    const [slotOpen, setSlotOpen] = useState(false);
    const [selected, setSelected] = useState<
        (typeof galleryCompanies)[number] | null
    >(null);
    const [selectingCik, setSelectingCik] = useState<string | null>(null);
    const [referencesOpen, setReferencesOpen] = useState(false);
    const [references, setReferences] = useState<string[]>([]);
    return (
        <>
            <StartEntryScreen
                angles={
                    <StartAngleSuggestions
                        angles={angles.map((label) => ({
                            id: label,
                            label,
                        }))}
                        onSelect={fillComposer}
                    />
                }
                composer={
                    <ResearchComposerView
                        value={value}
                        onValueChange={setValue}
                        inputRef={composerRef}
                        placeholder="Describe the resilience question (optional). Type @ to add the company."
                        company={selected}
                        selectingCik={selectingCik}
                        selectionError={null}
                        search={search}
                        onSelectCompany={async (candidate) => {
                            setSelectingCik(candidate.cik);
                            await new Promise((resolve) =>
                                setTimeout(resolve, 300),
                            );
                            setSelectingCik(null);
                            setSelected(candidate);
                            setSlotOpen(false);
                            return true;
                        }}
                        onRemoveCompany={() => {
                            setSelected(null);
                            search.reset();
                        }}
                        slotOpen={slotOpen}
                        onSlotOpenChange={setSlotOpen}
                        toolbar={
                            <ComposerToolbar
                                tools={
                                    <>
                                        <ComposerToolsMenu
                                            count={references.length}
                                            items={[
                                                {
                                                    label: "Attach references",
                                                    icon: Attachment01Icon,
                                                    description:
                                                        "Add public HTTPS links as research inputs",
                                                    onSelect: () =>
                                                        setReferencesOpen(true),
                                                },
                                            ]}
                                        />
                                        {modelControls.modelSelector}
                                    </>
                                }
                                action={
                                    <Button
                                        type="button"
                                        variant="round"
                                        className="size-10"
                                        aria-label={
                                            selected
                                                ? "Continue"
                                                : "Choose the company to continue"
                                        }
                                        onClick={() =>
                                            selected
                                                ? report("Continue")
                                                : setSlotOpen(true)
                                        }>
                                        <Icon
                                            iconNode={ArrowRight01Icon}
                                            size={18}
                                        />
                                    </Button>
                                }
                            />
                        }
                    />
                }
                showcase={
                    <StartShowcaseCard
                        title="Who holds the photo-led claim workflow?"
                        description="CCC Intelligent Solutions · illustrative, not live research"
                        onOpen={() => report("Open showcase")}
                    />
                }
            />
            <AddSourceDialog
                open={referencesOpen}
                onOpenChange={setReferencesOpen}
                urls={references}
                onUrlsChange={setReferences}
            />
        </>
    );
}
function FramingExample({
    uncertainty,
    trialControls,
    controller,
    composerControls,
    history,
    onLaunch,
}: {
    uncertainty?: FramingUncertainty;
    controller: StartConversationPreview;
    history: ReactNode;
    onLaunch: () => void;
    composerControls: Pick<
        ComponentProps<typeof ConversationComposer>,
        "modelSelector" | "onOpenModels" | "onCommand" | "availableCommands"
    >;
    trialControls: ReactNode;
}) {
    const {
        state,
        update,
        conversation,
        setExample,
        setFailNext,
        setQuestionAction,
        setRefinement,
        selectScenario,
        requestScopeChange,
        scopeAnswer,
        contextChoice,
        proposedScopeValue,
    } = controller;
    const { isMobile } = useResponsive();
    const questionAction = state.questionAction ?? null;
    // Questions are edited and added in the program list; the composer stays a conversation.
    const inlineQuestion = questionAction;
    const selectedQuestionId = state.selectedQuestionId;
    const {
        scenario,
        needsContext,
        scope,
        questions: savedQuestions,
        suppliedContext,
    } = state;
    const [chosen, setChosen] = useState<string>();
    const [revealedQuestion, setRevealedQuestion] = useState<{ id: string }>();
    const questions = uncertainty?.eventPhrase
        ? [
              ...savedQuestions.filter((q) =>
                  ["q1", "q2", "q4"].includes(q.id),
              ),
              ...new Map(
                  uncertainty.candidates
                      .filter((c) => !chosen || c.id === chosen)
                      .flatMap((c) =>
                          (c.questions ?? []).map((q) => ({
                              ...q,
                              label: "Q4",
                              shortLabel: c.label,
                              rationale:
                                  "Identify who controls the insurer’s review decision.",
                          })),
                      )
                      .map((q) => [q.id, q] as const),
              ).values(),
          ]
        : savedQuestions;
    const { inputRef: refinementRef, fill } =
        useQuickTextFill<HTMLTextAreaElement>(setRefinement);
    function submitScope() {
        if (scopeAnswer) void conversation.submit(scopeAnswer);
    }
    const composer = (
        <ConversationComposer
            {...composerControls}
            placement="docked-program"
            inputRef={refinementRef}
            onResumeQueue={controller.resumeQueue}
            placeholder={
                !state.launched && isMobile
                    ? needsContext
                        ? "Describe another scope…"
                        : "Refine the framing…"
                    : undefined
            }
            label={
                state.launched
                    ? "Ask about the documents"
                    : needsContext
                      ? "Or describe another scope…"
                      : "Refine the framing in your own words"
            }
            pending={conversation.sending}
            failed={conversation.failed}
            submission={
                needsContext
                    ? { disabled: !scopeAnswer, onSubmit: submitScope }
                    : undefined
            }
        />
    );

    return (
        <>
            <PreviewControls>
                <ToggleGroup
                    className="preview-control-group"
                    aria-label="Request scenario"
                    value={[scenario]}
                    onValueChange={(values) => {
                        const next = values[0];
                        if (next === "specific" || next === "company")
                            selectScenario(next);
                    }}>
                    <ToggleGroupItem value="specific">
                        Specific request
                    </ToggleGroupItem>
                    <ToggleGroupItem value="company">
                        Company only
                    </ToggleGroupItem>
                </ToggleGroup>
                <PreviewTools>
                    <div className="preview-tool-actions">
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => selectScenario("specific")}>
                            Reset preview
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setFailNext(true)}>
                            Fail next send
                        </Button>
                        {trialControls}
                    </div>
                    {!state.launched && (
                        <section
                            aria-label="Example refinements"
                            className="start-guided-examples">
                            <p>Example refinements</p>
                            {guidedExamples.map((item) => (
                                <Button
                                    key={item.id}
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => {
                                        setExample(item.id);
                                        fill(item.text);
                                    }}>
                                    {item.label}
                                </Button>
                            ))}
                        </section>
                    )}
                </PreviewTools>
            </PreviewControls>
            <StartFramingScreen
                context={
                    <PreviewResearchContext
                        missions={state.missions}
                        activities={
                            state.turns?.flatMap((turn) =>
                                turn.entries.flatMap((entry) =>
                                    entry.kind === "operation"
                                        ? [entry.operation]
                                        : [],
                                ),
                            ) ?? []
                        }
                        scope={scope}
                        scopePending={needsContext}
                        onChangeScope={
                            !state.launched && !needsContext && !questionAction
                                ? requestScopeChange
                                : undefined
                        }
                        questions={questions}
                        openEvent={chosen ? undefined : uncertainty}
                        hasReference={scenario === "specific"}
                        launched={state.launched}
                        onSelectQuestion={
                            !state.launched
                                ? (id) => setRevealedQuestion({ id })
                                : undefined
                        }
                    />
                }
                runtime={conversation.runtime}
                conversation={history}
                suggestions={
                    !state.launched &&
                    !needsContext && (
                        <section
                            data-slot="framing-suggestions"
                            aria-label="Optional reading preference">
                            <p>
                                Optional: which reading should I test hardest?
                            </p>
                            <div>
                                {[
                                    {
                                        label: "Control of coordination",
                                        text: "Test control of coordination most closely.",
                                    },
                                    {
                                        label: "Substitution by agents",
                                        text: "Test substitution by agents most closely.",
                                    },
                                    {
                                        label: "No preference",
                                        text: "Use the proposed framing without a preferred reading.",
                                    },
                                ].map((item) => (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        key={item.label}
                                        onClick={() => {
                                            setExample(null);
                                            fill(item.text);
                                        }}>
                                        {item.label}
                                    </Button>
                                ))}
                            </div>
                        </section>
                    )
                }
                identity={
                    <Badge tone="ink">
                        <CompanyFaviconAvatar company={company} size="xs" />
                        CCC Intelligent Solutions · CCCS
                    </Badge>
                }
                action={
                    state.launched ? (
                        <FramingProposal
                            collapsible
                            title="Accepted research program"
                            composer={composer}
                            questions={questions}
                            selectedQuestionId={selectedQuestionId}
                        />
                    ) : (
                        <FramingProposal
                            collapsible
                            composer={composer}
                            chosenEvent={chosen}
                            onChooseEvent={setChosen}
                            onTellWorkbench={() =>
                                refinementRef.current?.focus()
                            }
                            uncertainty={uncertainty}
                            clarification={
                                needsContext ? (
                                    <FramingClarification
                                        question={{
                                            ...activityClarification,
                                            reason:
                                                scenario === "company" &&
                                                !suppliedContext
                                                    ? activityClarification.reason
                                                    : "Adjust the activity or boundary if the proposed scope does not match your intention.",
                                            proposedValue: proposedScopeValue,
                                        }}
                                        value={
                                            state.contextDraft?.trim()
                                                ? ""
                                                : contextChoice
                                        }
                                        onChange={(value) =>
                                            update({
                                                contextChoice: value,
                                                contextDraft: "",
                                            })
                                        }
                                        onContinue={submitScope}
                                        pending={conversation.sending}
                                    />
                                ) : undefined
                            }
                            questions={questions}
                            selectedQuestionId={selectedQuestionId}
                            revealedQuestion={revealedQuestion}
                            onEditRequest={(q) =>
                                setQuestionAction({
                                    id: q.id,
                                    text: q.text,
                                })
                            }
                            editing={
                                inlineQuestion
                                    ? {
                                          questionId:
                                              inlineQuestion.id ??
                                              "preview-new-question",
                                          text: inlineQuestion.text,
                                          error: inlineQuestion.error,
                                      }
                                    : undefined
                            }
                            onEditChange={(text) =>
                                inlineQuestion &&
                                setQuestionAction({
                                    ...inlineQuestion,
                                    text,
                                    error: undefined,
                                })
                            }
                            onEditCancel={() => setQuestionAction(null)}
                            onEditSave={controller.saveQuestion}
                            onSuggestQuestions={
                                !state.launched
                                    ? () =>
                                          void conversation.submit(
                                              "Suggest additional framed questions for this program.",
                                          )
                                    : undefined
                            }
                            onAddRequest={() => setQuestionAction({ text: "" })}
                            onStart={state.launched ? undefined : onLaunch}
                        />
                    )
                }
                actionLabel={
                    state.launched ? "Research program" : "Pending action"
                }
            />
        </>
    );
}
const found = [
    {
        id: "press",
        format: "PRESS",
        title: "Repair networks and claims",
        meta: "trade press · just found",
        fresh: true,
    },
    {
        id: "8k",
        format: "8-K",
        title: "Form 8-K · partnership",
        meta: "sec.gov",
    },
    {
        id: "web",
        format: "WEB",
        title: "Insurer integrations index",
        meta: "company site",
    },
    {
        id: "call1",
        format: "CALL",
        title: "Q1 2025 earnings call",
        meta: "investor relations",
    },
];
const capturing = [
    {
        id: "call2",
        format: "CALL",
        title: "Q2 2025 earnings call",
        meta: "transcript · 62%",
    },
    {
        id: "10q1",
        format: "10-Q",
        title: "Form 10-Q · Q1 2025",
        meta: "sec.gov · 30%",
    },
] as const;
const captured = [
    {
        id: "10k",
        format: "10-K",
        title: "Form 10-K · FY2025",
        meta: "sec.gov · 142 pages",
    },
    {
        id: "10q2",
        format: "10-Q",
        title: "Form 10-Q · Q2 2025",
        meta: "sec.gov",
    },
    {
        id: "deck",
        format: "DECK",
        title: "Investor day 2025 deck",
        meta: "your reference",
    },
    {
        id: "pr",
        format: "PR",
        title: "Q2 2025 results release",
        meta: "investor relations",
    },
] as const;
function ResearchExample({
    trialControls,
    controller,
    composerControls,
    history,
    onInspectFraming,
}: {
    controller: StartConversationPreview;
    composerControls: ComponentProps<typeof FramingExample>["composerControls"];
    history: ReactNode;
    onInspectFraming: () => void;
    trialControls: ReactNode;
}) {
    const { state, conversation } = controller;
    const { inputRef, fill } = useQuickTextFill<HTMLTextAreaElement>(
        controller.setRefinement,
    );
    const [contextOpen, setContextOpen] = useState(false);
    const preparation = sourcePreparation(state);
    const done = preparation.state === "completed";
    const workState = preparation.state;
    const interrupted = workState === "interrupted";
    const step = preparation.step;
    const activities =
        state.turns?.flatMap((turn) =>
            turn.entries.flatMap((entry) =>
                entry.kind === "operation" ? [entry.operation] : [],
            ),
        ) ?? [];
    return (
        <StartResearchScreen
            overview={
                <StageOverview
                    questions={state.questions}
                    scope={state.scope}
                    question="Does CCC control the photo-led claim workflow, or supply modules an agent could replace?"
                    stages={dossierStages(
                        done ? "completed_with_limits" : "collecting",
                    )}
                />
            }
            result={
                done ? (
                    <SourcesPreparationResult
                        view={preparationView}
                        onOpenSource={() =>
                            window.dispatchEvent(
                                new CustomEvent("workbench-example-action", {
                                    detail: "Illustrative · opens the reader in Documents",
                                }),
                            )
                        }
                        onOpenUnreadDocuments={() =>
                            window.dispatchEvent(
                                new CustomEvent("workbench-example-action", {
                                    detail: "Illustrative · opens Documents filtered on Not read",
                                }),
                            )
                        }
                    />
                ) : undefined
            }
            context={
                <PreviewResearchContext
                    missions={state.missions}
                    activities={activities}
                    scope={state.scope}
                    questions={state.questions}
                    onInspectFraming={onInspectFraming}
                    open={contextOpen}
                    onOpenChange={setContextOpen}
                    hasReference={state.scenario === "specific"}
                    launched
                />
            }
            runtime={conversation.runtime}
            conversation={
                <>
                    <PreviewControls>
                        <PreviewTools>
                            {trialControls}
                            <Button
                                variant="ghost"
                                size="sm"
                                disabled={!controller.canAskDuringPreparation}
                                onClick={() => {
                                    controller.setExample(
                                        preparationQuestionExample.id,
                                    );
                                    fill(preparationQuestionExample.text);
                                }}>
                                {preparationQuestionExample.label}
                            </Button>
                            {
                                <>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        disabled={
                                            step > 0 || workState !== "running"
                                        }
                                        onClick={controller.advancePreparation}>
                                        Advance illustrative work
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        disabled={workState !== "running"}
                                        onClick={controller.finishPreparation}>
                                        Finish illustrative work
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        disabled={workState !== "running"}
                                        onClick={
                                            controller.interruptPreparation
                                        }>
                                        Interrupt illustrative work
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() =>
                                            controller.showApprovals([
                                                {
                                                    id: "preview-time-limit",
                                                    text: "Preparation reached its time limit with two coverage gaps open.",
                                                },
                                                {
                                                    id: "preview-pause",
                                                    text: "You asked to pause research.",
                                                },
                                            ])
                                        }>
                                        Show approval requests
                                    </Button>
                                    {done && (
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={
                                                controller.restartPreparation
                                            }>
                                            Restart illustrative work
                                        </Button>
                                    )}
                                </>
                            }
                        </PreviewTools>
                    </PreviewControls>
                    <ConversationApprovalProvider
                        renderApproval={(requestId) => (
                            <PreviewApproval requestId={requestId} />
                        )}>
                        {history}
                    </ConversationApprovalProvider>
                </>
            }
            conversationComposer={
                <ConversationComposer
                    {...composerControls}
                    label="Ask about the documents"
                    inputRef={inputRef}
                    onResumeQueue={controller.resumeQueue}
                    compact
                    pending={conversation.sending}
                    failed={conversation.failed}
                />
            }
            heading={
                <StartSourcesHeader
                    mark={
                        workState === "running"
                            ? "live"
                            : done
                              ? "check"
                              : interrupted
                                ? "unperformed"
                                : "clock"
                    }
                    tone={
                        workState === "running"
                            ? "accent"
                            : done
                              ? "review"
                              : "muted"
                    }
                    label={
                        done
                            ? "Complete with limits"
                            : interrupted
                              ? "Interrupted"
                              : "Working"
                    }
                    actions={
                        done ? (
                            <Button>
                                Open documents
                                <Icon iconNode={ArrowRight01Icon} size={16} />
                            </Button>
                        ) : undefined
                    }
                    title="Source preparation"
                    attribution={
                        done ? undefined : <AgentByline agent={SOURCES_AGENT} />
                    }
                />
            }
            notice={
                interrupted && (
                    <div
                        role="status"
                        aria-label="Source preparation interrupted">
                        <OutcomeCard
                            kind="interruption"
                            title="Illustrative work interrupted"
                            next={
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={controller.restartPreparation}>
                                    Restart illustrative work
                                </Button>
                            }>
                            Listed documents and your conversation are
                            preserved. This simulation stops on page reload and
                            can be restarted here.
                        </OutcomeCard>
                    </div>
                )
            }
            summary={
                <StartSourceCounts
                    counts={
                        done
                            ? [
                                  { value: 47, label: "found" },
                                  { value: 38, label: "captured" },
                                  { value: 29, label: "selected" },
                              ]
                            : [
                                  { value: 14, label: "found" },
                                  {
                                      value: 2,
                                      label: interrupted
                                          ? "waiting"
                                          : "capturing",
                                      highlight: !interrupted,
                                  },
                                  { value: 6, label: "captured" },
                              ]
                    }
                />
            }
            stages={
                <StartSourceStages
                    running={workState === "running"}
                    completedPercent={done ? 100 : 32}
                    activePercent={workState === "running" ? 10 : 0}
                />
            }
            lanes={
                <>
                    <SourcingLane
                        state="found"
                        label="Found"
                        count={done ? 0 : 6}
                        documents={done ? [] : found}
                        emptyMessage="No documents awaiting capture."
                        remainingLabel={done ? undefined : "+2 more"}
                    />
                    <SourcingLane
                        state="capturing"
                        active={workState === "running"}
                        label={interrupted ? "Waiting" : "Capturing"}
                        count={done ? 0 : 2}
                        documents={done ? [] : capturing}
                        emptyMessage="No captures in progress."
                    />
                    <SourcingLane
                        state="captured"
                        label="Captured"
                        count={done ? 38 : 6}
                        documents={
                            done
                                ? captured
                                      .slice(0, 3)
                                      .map((doc) => ({ ...doc, meta: "" }))
                                : captured
                        }
                        remainingLabel={done ? "+35 more" : "+2 more"}
                    />
                </>
            }
            limitations={
                <Collapsible
                    defaultOpen
                    className="start-preview-limitations"
                    role="region"
                    aria-label="Coverage gaps">
                    <h2>
                        <CollapsibleTrigger
                            render={<Button variant="ghost" />}
                            aria-label="Coverage gaps · 2"
                            className="start-preview-limitations-toggle">
                            <span className="start-preview-limitations-heading">
                                Coverage gaps
                                <span className="start-preview-limitations-count">
                                    2
                                </span>
                            </span>
                            <WorkbenchIcon name="chevron" size={14} />
                        </CollapsibleTrigger>
                    </h2>
                    <CollapsibleContent>
                        <ul>
                            <li>
                                <WorkbenchIcon name="unestablished" size={14} />
                                <div>
                                    <span>Analyst coverage</span>
                                    <p>
                                        No matching material found in this
                                        search.
                                    </p>
                                </div>
                            </li>
                            <li>
                                <WorkbenchIcon name="clock" size={14} />
                                <div>
                                    <span>Patent register</span>
                                    <p>Search could not be completed.</p>
                                </div>
                            </li>
                        </ul>
                    </CollapsibleContent>
                </Collapsible>
            }
        />
    );
}
function ConfirmationExample({
    onBack,
    onConfirm,
}: {
    onBack: () => void;
    onConfirm: () => void;
}) {
    const [coveragePreset, setCoveragePreset] =
        useState<CoveragePreset>("balanced");
    return (
        <CompanyMandatePanel
            company={company}
            coverage={
                <CoveragePresetPicker
                    value={coveragePreset}
                    onChange={setCoveragePreset}
                />
            }
            mandate={
                <>
                    <p>
                        Primary sources first: SEC filings and company material,
                        then public third-party sources.
                    </p>
                    <p>
                        Counter-evidence is always sought. Every assertion stays
                        traceable to a passage.
                    </p>
                    <p className="text-muted-foreground">
                        Bounded effort. You are asked only for important
                        exceptions.
                    </p>
                </>
            }
            onChangeCompany={onBack}
            onConfirm={onConfirm}
        />
    );
}
export function StartScreenPreview({
    name: requestedName,
    theme,
    onNavigate,
    onStatus,
}: {
    name: StartScreenName;
    theme: "light" | "dark";
    onNavigate: (screen: StartScreenName) => void;
    onStatus?: (message: string) => void;
}) {
    const comparing =
        requestedName === "framing-citations" ||
        requestedName === "framing-shared-citations";
    const name = comparing ? "framing" : requestedName;
    const controller = useStartConversationPreview(name, onStatus);
    const { state, reply, activeTurn } = controller;
    const modelControls = usePreviewModelSelector();
    const preparationState = sourcePreparation(state).state;
    const composerControls = {
        ...modelControls,
        availableCommands: [
            "/model",
            ...(preparationState === "running"
                ? ["/pause" as const]
                : preparationState === "interrupted"
                  ? ["/resume" as const]
                  : []),
        ] as const,
        onCommand: controller.controlPreparation,
    };
    const history = (
        <ConversationHistory
            entries={controller.historyEntries}
            agents={state.agents}
            missions={state.missions}
            turns={state.turns}
        />
    );
    const trialControls = (
        <section
            aria-label="Illustrative conversation controls"
            className="flex flex-wrap gap-1">
            <Button
                variant="ghost"
                size="sm"
                disabled={!!activeTurn || reply !== null}
                onClick={controller.workThenReply}>
                Work then reply
            </Button>
            {activeTurn && (
                <>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={controller.advanceIllustrativeTurn}>
                        Advance illustrative turn
                    </Button>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={controller.finishIllustrativeTurn}>
                        Finish illustrative turn
                    </Button>
                </>
            )}
            {(name === "framing" || name === "handoff") && (
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onNavigate("launched")}>
                    Try activity grouping
                </Button>
            )}
            <Button
                variant="ghost"
                size="sm"
                disabled={reply !== null || !!activeTurn}
                onClick={controller.growReply}>
                Grow illustrative reply
            </Button>
            {reply && (
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={controller.interruptReply}>
                    Interrupt illustrative reply
                </Button>
            )}
        </section>
    );
    return (
        <WorkbenchUiRoot
            theme={theme}
            className="start-screen-preview"
            style={{ lineHeight: 1.5 }}
            data-start-screen={name}>
            <WorkbenchShellSurface
                plain={
                    name === "framing" ||
                    name === "launched" ||
                    name === "handoff"
                }
                className={
                    name === "framing" ||
                    name === "launched" ||
                    name === "handoff"
                        ? "start-conversation-shell"
                        : undefined
                }
                contentClassName={
                    name === "framing" ||
                    name === "launched" ||
                    name === "handoff"
                        ? "start-conversation-surface"
                        : undefined
                }>
                {name === "framing" ||
                ((name === "launched" || name === "handoff") &&
                    !state.launched) ? (
                    <FramingCitationReader
                        value={
                            comparing
                                ? (reference, passage, candidate) =>
                                      reference === "example-agreement" && (
                                          <FramingSourceDocument
                                              passage={passage}
                                              candidate={candidate}
                                              reading={{
                                                  title: "Acquisition agreement",
                                                  completeness: "partial",
                                                  excerpt: passage.excerpt,
                                                  before: "Insurers currently use the platform to route claims to repair partners.",
                                                  after: "The transaction remains subject to closing conditions. Existing customer agreements continue to govern the review workflow.",
                                                  documentsAvailable: false,
                                              }}
                                          />
                                      )
                                : null
                        }>
                        <FramingExample
                            uncertainty={
                                requestedName === "framing-shared-citations"
                                    ? sharedAnnouncementComparison
                                    : comparing
                                      ? announcementComparison
                                      : undefined
                            }
                            trialControls={trialControls}
                            controller={controller}
                            composerControls={composerControls}
                            history={history}
                            onLaunch={() => {
                                controller.startResearch();
                                onNavigate("launched");
                            }}
                        />
                    </FramingCitationReader>
                ) : name === "launched" || name === "handoff" ? (
                    <ResearchExample
                        trialControls={trialControls}
                        controller={controller}
                        composerControls={composerControls}
                        history={history}
                        onInspectFraming={() => onNavigate("framing")}
                    />
                ) : name === "confirm" ? (
                    <div className="start-confirmation-frame">
                        <StartDossierHeading />
                        <ConfirmationExample
                            onBack={() => onNavigate("composer")}
                            onConfirm={() => onNavigate("framing")}
                        />
                    </div>
                ) : (
                    // Mirrors WorkbenchShell's main container, which owns the page gutters.
                    <main className="max-width-container py-4">
                        <EntryExample modelControls={modelControls} />
                    </main>
                )}
            </WorkbenchShellSurface>
        </WorkbenchUiRoot>
    );
}
