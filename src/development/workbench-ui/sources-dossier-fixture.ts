import type { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import type { SourcesRow } from "@/lib/presentation/sources";

type Overview = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.overview>
>;
type Tally = NonNullable<SourcesRow["contributions"]>;

/** Persisted-shape rows of a fictional dossier, so the gallery shows what the app's own rules make of them. */
interface Entry {
    id: string;
    title: string;
    host: string;
    /** What the publishing site calls itself, when it says so. */
    siteName?: string;
    published?: string;
    form?: SourcesRow["secForm"];
    filingKind?: SourcesRow["filingKind"];
    producer?: SourcesRow["producer"];
    /** Only the beginning of the document was captured. */
    partial?: boolean;
    state: "retained" | "saved" | "unread" | "failed" | "nothing_kept";
    /** Facts, arguments, forecasts and context statements. */
    mix?: readonly [number, number, number, number];
    conflict?: number;
    notEstablished?: number;
    statement?: string;
    questions?: readonly number[];
}

const company: SourcesRow["producer"] = { state: "official", owner: "company" };
const press = (name: string, confirmed: boolean): SourcesRow["producer"] => ({
    state: "stated",
    name,
    nature: "news_organization",
    check: confirmed
        ? {
              state: "confirmed",
              check: "address",
              address: "https://publisher.example",
          }
        : { state: "not_confirmed", reason: "not_found_on_official_site" },
});

const entries: readonly Entry[] = [
    {
        id: "10-k",
        title: "Form 10-K · FY2025",
        host: "sec.gov",
        published: "2026-02-18",
        form: "10-K",
        state: "retained",
        mix: [8, 0, 2, 0],
        statement:
            "Insurers configure the workflows that connect them with repair facilities inside the platform.",
        questions: [0, 1, 2],
    },
    {
        id: "q2-call",
        title: "Q2 2025 earnings call",
        host: "investors.example.com",
        published: "2025-08-05",
        producer: company,
        state: "retained",
        mix: [4, 2, 0, 0],
        conflict: 1,
        statement:
            "Management says insurers set the assignment rules while the platform recommends a repair shop.",
        questions: [0, 1],
    },
    {
        id: "trade-press",
        title: "Trade press · repair networks",
        host: "repair-trade-weekly.example",
        siteName: "Repair Trade Weekly",
        published: "2025-09-12",
        producer: press("Repair Trade Weekly", true),
        state: "retained",
        mix: [1, 3, 0, 0],
        statement:
            "Shop owners report that recommended shops receive most of the assignments.",
        questions: [0],
    },
    {
        id: "ai-claims",
        title: "Insurers test AI agents that draft repair estimates",
        host: "news-portal.example",
        siteName: "News Portal",
        published: "2025-10-03",
        producer: press("Claims Journal Daily", false),
        state: "retained",
        mix: [3, 0, 0, 0],
        statement:
            "Two insurers are testing agents that read photos and draft the repair estimate.",
        questions: [2],
    },
    {
        id: "investor-day",
        title: "Investor day 2025",
        host: "investors.example.com",
        published: "2025-05-20",
        producer: company,
        state: "retained",
        partial: true,
        mix: [2, 0, 1, 0],
        notEstablished: 1,
        statement:
            "The size of the repair network is presented as the main reason insurers stay.",
        questions: [1],
    },
    {
        id: "claims-entrants",
        title: "New entrants in claims software",
        host: "claims-journal.example",
        published: "2025-07-14",
        state: "saved",
    },
    {
        id: "platform-switch",
        title: "Regional insurer switches repair platform",
        host: "harbor-ledger.example",
        published: "2025-06-02",
        state: "saved",
    },
    {
        id: "parts-prices",
        title: "Parts prices keep climbing",
        host: "harbor-ledger.example",
        published: "2025-04-22",
        producer: press("Harbor Ledger", true),
        state: "nothing_kept",
    },
    ...(
        [
            ["10-q", "Form 10-Q · Q2 2025", "10-Q", "2025-08-06"],
            ["10-q-1", "Form 10-Q · Q1 2025", "10-Q", "2025-05-07"],
            ["8-k", "Form 8-K · August 2025", "8-K", "2025-08-05"],
            ["10-k-2024", "Form 10-K · FY2024", "10-K", "2025-02-19"],
        ] as const
    ).map(
        ([id, title, form, published]): Entry => ({
            id,
            title,
            host: "sec.gov",
            form,
            published,
            state: "unread",
        }),
    ),
    {
        id: "shops-survey",
        title: "Survey of independent repair shops",
        host: "repair-trade-weekly.example",
        state: "failed",
    },
];

function tally({
    mix = [0, 0, 0, 0],
    conflict = 0,
    notEstablished = 0,
}: Entry): Tally {
    const [asserted_fact, attributed_argument, forecast, context] = mix;
    const total = mix.reduce((sum, count) => sum + count, 0);
    const blocked = conflict + notEstablished;
    return {
        total,
        kinds: { asserted_fact, attributed_argument, forecast, context },
        supported: total - blocked,
        conflict,
        notEstablished,
        unchecked: 0,
        restricted: 0,
        inspectionOnly: blocked,
        effectiveUses: {
            documentary: total - blocked - attributed_argument - context,
            attributed_argument_only: attributed_argument,
            context_only: context,
            blocked,
        },
    };
}

export const dossierRows: readonly SourcesRow[] = entries.map((entry) => {
    const evaluated =
        entry.state === "retained" || entry.state === "nothing_kept";
    const captured = entry.state !== "unread" && entry.state !== "failed";
    return {
        sourceId: entry.id as Id<"sources">,
        preparationId: "preparation" as SourcesRow["preparationId"],
        title: entry.title,
        url: `https://${entry.host}/${entry.id}`,
        host: entry.host,
        ...(entry.siteName ? { siteName: entry.siteName } : {}),
        origin: "exa",
        analystSupplied: false,
        producer:
            entry.producer ??
            (entry.form
                ? { state: "official", owner: "regulator" }
                : { state: "not_examined" }),
        ...(entry.form ? { secForm: entry.form } : {}),
        ...(entry.published
            ? { publishedAt: Date.parse(entry.published) }
            : {}),
        reading: captured
            ? entry.partial
                ? "partial"
                : "full"
            : entry.state === "failed"
              ? "unavailable"
              : "not_captured",
        capture: captured
            ? {
                  captureId: `capture-${entry.id}` as Id<"sourceCaptures">,
                  contentHash: entry.id,
              }
            : null,
        retainedSnapshot: null,
        qualification: evaluated
            ? {
                  status: "recorded",
                  taskId: `task-${entry.id}` as Id<"aiTaskResults">,
                  version: 1,
              }
            : { status: "not_recorded" },
        membership: entry.state === "retained" ? "retained" : "not_retained",
        contextOnly: false,
        contributions: evaluated ? tally(entry) : null,
        ...(entry.statement ? { leadStatement: entry.statement } : {}),
        limitations: [],
    } as SourcesRow;
});

const questions = [
    "Who decides where a damaged car is repaired?",
    "What would make an insurer leave the platform?",
    "Could an AI agent replace the assignment step?",
];
/** Only what the document table reads: the framed questions and the needs that link documents to them. */
export const dossierOverview: Pick<Overview, "questions" | "needs"> = {
    questions: questions.map((text, index) => ({
        id: `question-${index + 1}`,
        text,
        shortLabel: text,
    })),
    needs: questions.map((information, index) => ({
        id: `need-${index + 1}`,
        information,
        outcome: "prepared",
        unperformed: [],
        documents: 1,
        contributions: 1,
        conflicts: 0,
        questionIds: [`question-${index + 1}`],
        sourceIds: entries
            .filter((entry) => entry.questions?.includes(index))
            .map((entry) => entry.id as Id<"sources">),
    })),
};
