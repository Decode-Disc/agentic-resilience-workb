import { useState } from "react";
import { ConversationHistory } from "@/components/chat/conversation-history";
import type { ConversationTurnSnapshot } from "@/components/chat/conversation-turn";
import {
    ConversationComposer,
    useWorkbenchConversation,
} from "@/components/chat/workbench-conversation";
import { Button } from "@/components/ui/button";
import { ProgramPreparation } from "@/components/workspace/start/program-preparation";
import {
    FramingProposal,
    type StartFramingQuestion,
    StartFramingScreen,
} from "@/components/workspace/start/start-screens";
import {
    FINISHING_REPLY_COPY,
    type ProgramStep,
    programSteps,
} from "@/lib/presentation/workbench";
import { usePreviewModelSelector } from "./preview-model-selector";

const TURN = "illustrative-reply";
const REPLY = `reply:${TURN}`;
const questions: readonly StartFramingQuestion[] = [
    {
        id: "routing",
        label: "Q1",
        shortLabel: "Routing",
        text: "Who decides how photo-led claims are routed between insurers and repair partners, and does CCC set those rules itself or apply the ones each insurer defines?",
        rationale:
            "Setting the rules and applying them lead to different positions.",
    },
    {
        id: "switching",
        label: "Q2",
        shortLabel: "Switching",
        text: "What would insurers and repairers keep, lose or have to rebuild if they moved the same claims to another coordinator?",
        rationale: "The cost of leaving limits what a substitute can take.",
    },
    {
        id: "agents",
        label: "Q3",
        shortLabel: "Agents",
        text: "Which steps of the photo-led claim could an agent take over, and which would still depend on CCC or the repair network?",
        rationale: "A replaceable step is not a replaceable workflow.",
    },
];
type Operation = Parameters<typeof programSteps>[0][number];
const operation = (
    id: string,
    framingStep: Operation["framingStep"],
    status: Operation["status"] = "completed",
) =>
    ({
        id,
        framingStep,
        status,
        succeeded: status === "completed",
    }) as Operation;
const operations = [
    operation("search", {
        kind: "search",
        query: "CCC Intelligent Solutions photo claims agents",
    }),
    operation("page-1", {
        kind: "page",
        title: "CCC details how insurers route photo-led claims to repair partners",
        url: "https://claims-journal.example/routing",
    }),
    operation("page-2", {
        kind: "page",
        title: "Insurers test agent-led intake for auto claims",
        url: "https://insurance-news.example/intake",
    }),
    operation("program", { kind: "program" }),
];
const opening =
    "I've identified what your question turns on and saved a research program around it.";
const paragraph =
    "The two articles describe how a claim moves from the driver's photos to a repair estimate, and how insurers route it to repair partners. They do not say who sets the routing rules, or what an insurer would have to rebuild to work with another coordinator.";
const longReply = [opening, ...Array.from({ length: 8 }, () => paragraph)];

type Moment = "searching" | "reading" | "saved" | "arrived" | "published";
const moments: readonly Moment[] = [
    "searching",
    "reading",
    "saved",
    "arrived",
    "published",
];

/** The wait for a research program and its arrival with the reply, one recorded moment at a time. */
export function ProgramArrivalExample() {
    const params = new URLSearchParams(location.search);
    const updating = params.get("program") === "existing";
    const short = params.get("reply") === "short";
    const [moment, setMoment] = useState<Moment>(
        moments.find((name) => name === params.get("moment")) ?? "searching",
    );
    const [paragraphs, setParagraphs] = useState(short ? 1 : 5);
    const [startedAt] = useState(() =>
        new Date(Date.now() - 34_000).toISOString(),
    );
    const [draft, setDraft] = useState("");
    const [sent, setSent] = useState<string[]>([]);
    const modelControls = usePreviewModelSelector();
    const arrived = moment === "arrived" || moment === "published";
    const running = moment !== "published" || sent.length > 0;
    const steps: ProgramStep[] = programSteps(
        moment === "searching"
            ? [{ ...operations[0], status: "running" } as Operation]
            : moment === "reading"
              ? [
                    operations[0] as Operation,
                    { ...operations[1], status: "running" } as Operation,
                ]
              : operations,
        moment === "saved" ? "ready" : "preparing",
    );
    const earlier = updating
        ? [
              {
                  id: "earlier-request",
                  role: "user" as const,
                  content:
                      "Does CCC control the photo-led claim workflow, or supply modules an agent could replace?",
              },
              {
                  id: "earlier-reply",
                  role: "assistant" as const,
                  content: longReply.join("\n\n"),
              },
          ]
        : [];
    const messages = [
        ...earlier,
        {
            id: "request",
            role: "user" as const,
            content: updating
                ? "Focus the second question on repairers rather than insurers."
                : "Does CCC control the photo-led claim workflow, or supply modules an agent could replace?",
        },
        ...(arrived
            ? [
                  {
                      id: REPLY,
                      role: "assistant" as const,
                      content: longReply.slice(0, paragraphs).join("\n\n"),
                      status:
                          moment === "arrived"
                              ? { type: "running" as const }
                              : {
                                    type: "complete" as const,
                                    reason: "stop" as const,
                                },
                  },
              ]
            : []),
        ...sent.map((content, index) => ({
            id: `sent-${index}`,
            role: "user" as const,
            content,
        })),
    ];
    const conversation = useWorkbenchConversation({
        messages,
        draft,
        onDraftChange: setDraft,
        onSend: (text) => {
            setSent((current) => [...current, text]);
            setDraft("");
        },
        isRunning: running,
        onStop: () => setMoment("published"),
    });
    const turn: ConversationTurnSnapshot = {
        id: TURN,
        agentId: "workbench",
        state: moment === "published" ? "completed" : "running",
        startedAt,
        finishedAt:
            moment === "published" ? new Date().toISOString() : undefined,
        liveLabel: arrived
            ? undefined
            : updating && moment === "saved"
              ? FINISHING_REPLY_COPY
              : "Working",
        entries: [
            {
                kind: "note",
                id: "acknowledgement",
                text: "You want to know who controls the photo-led claim workflow. I'm starting on that now.",
                acknowledgement: true,
            },
            ...(arrived
                ? [
                      {
                          kind: "operation" as const,
                          operation: {
                              id: "program",
                              title: "Adjust the research program",
                              summary: "Three questions proposed.",
                              state: "completed" as const,
                          },
                      },
                      {
                          kind: "message" as const,
                          id: REPLY,
                          phase: "answer" as const,
                      },
                  ]
                : []),
        ],
    };
    return (
        <StartFramingScreen
            runtime={conversation.runtime}
            arrivingReplyId={arrived ? REPLY : undefined}
            conversation={
                <ConversationHistory
                    entries={[
                        ...messages
                            .filter(({ id }) => !id.startsWith("sent-"))
                            .map(({ id }) => ({
                                kind: "message" as const,
                                id,
                            })),
                        ...(arrived
                            ? []
                            : [{ kind: "turn" as const, id: TURN }]),
                        ...sent.map((_, index) => ({
                            kind: "message" as const,
                            id: `sent-${index}`,
                        })),
                    ]}
                    turns={[turn]}
                />
            }
            identity={
                <section
                    aria-label="Illustrative moments"
                    className="flex flex-wrap gap-1">
                    <Button
                        variant="ghost"
                        size="sm"
                        disabled={moment === "published"}
                        onClick={() =>
                            setMoment(
                                moments[moments.indexOf(moment) + 1] ?? moment,
                            )
                        }>
                        Next moment
                    </Button>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                            setParagraphs((count) =>
                                Math.min(count + 2, longReply.length),
                            )
                        }>
                        Grow the reply
                    </Button>
                </section>
            }
            action={
                <FramingProposal
                    questionTitles
                    collapsible
                    questionLimit={3}
                    questions={updating || arrived ? questions : []}
                    preparation={
                        updating || arrived ? undefined : (
                            <ProgramPreparation steps={steps} />
                        )
                    }
                    updateHeld={updating && moment === "saved"}
                    onEditRequest={() => undefined}
                    onAddRequest={() => undefined}
                    onStart={() => undefined}
                    startDisabled={running}
                    composer={
                        <ConversationComposer
                            {...modelControls}
                            label="Refine the framing in your own words"
                            placement="docked-program"
                        />
                    }
                />
            }
        />
    );
}
