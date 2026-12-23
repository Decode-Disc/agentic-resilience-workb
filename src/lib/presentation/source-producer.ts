import type { api } from "@convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import type { ReaderProducer } from "@/components/workbench-ui/source-reader";
import {
    addedByAnalystLabel,
    secFilingKindLabel,
} from "@/lib/presentation/research-copy";

type Row = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.listSources>
>[number];
type Producer = Row["producer"];
type Check = Extract<Producer, { state: "stated" }>["check"];
type Nature = Extract<Producer, { state: "stated" }>["nature"];

/**
 * Who produced a document, in groups. A group never says that a source is
 * independent: that judgment stays with the analyst.
 */
const producerGroups = {
    regulatory: { label: "SEC filings", type: "SEC filing", tag: "DOC" },
    company: { label: "Company", type: "Company document", tag: "CO" },
    news: { label: "News", type: "News", tag: "NEWS" },
    research: {
        label: "Research and analysis",
        type: "Research or analysis",
        tag: "RES",
    },
    public_body: { label: "Public bodies", type: "Public body", tag: "GOV" },
    other: { label: "Other producers", type: "Other producer", tag: "DOC" },
    unknown: { label: "Producer not known", type: undefined, tag: "DOC" },
} as const;
type Group = keyof typeof producerGroups;
const groupOrder = Object.keys(producerGroups) as Group[];

const natureGroups: Record<Nature, Group> = {
    company: "company",
    news_organization: "news",
    research_or_analysis_firm: "research",
    public_body: "public_body",
    other_organization: "other",
    not_established: "other",
};

type Grouped = Pick<Row, "producer" | "secForm">;

function producerGroup({ producer, secForm }: Grouped): Group {
    if (secForm) return "regulatory";
    switch (producer.state) {
        case "official":
            return producer.owner === "regulator" ? "regulatory" : "company";
        case "stated":
            return natureGroups[producer.nature];
        default:
            return "unknown";
    }
}

export function producerTag(row: Grouped) {
    return row.secForm?.toUpperCase() ?? producerGroups[producerGroup(row)].tag;
}

/** What kind of document this is; unknown producers add nothing to their label. */
export function sourceTypeLabel(row: Grouped & Pick<Row, "filingKind">) {
    return row.filingKind
        ? secFilingKindLabel(row.filingKind)
        : producerGroups[producerGroup(row)].type;
}

const checkStates: Record<Check["state"], string> = {
    confirmed: "confirmed",
    not_confirmed: "not confirmed",
    pending: "not checked yet",
};

export function producerLabel({ producer }: Pick<Row, "producer">) {
    switch (producer.state) {
        case "official":
            return producer.owner === "regulator"
                ? "Regulatory filing"
                : "Company-authored";
        case "stated":
            return `${producer.name} · ${checkStates[producer.check.state]}`;
        case "not_established":
            return "Producer not established";
        case "not_stated":
            return "Producer not stated";
        case "not_examined":
            return "Producer not examined";
    }
}

export function producerName({ producer }: Pick<Row, "producer">) {
    return producer.state === "stated" ? producer.name : "";
}

export const producerFilterOptions = [
    ...groupOrder.map((group) => ({
        id: group,
        label: producerGroups[group].label,
    })),
    { id: "analyst_supplied", label: addedByAnalystLabel },
];

export function matchesProducerFilter(
    row: Grouped & Pick<Row, "analystSupplied">,
    filter: string,
) {
    return filter === "analyst_supplied"
        ? row.analystSupplied
        : producerGroup(row) === filter;
}

/** The groups present in a dossier, then who added documents, in filter order. */
export function producerGroupsFound(
    rows: readonly (Grouped & Pick<Row, "analystSupplied">)[],
) {
    return producerFilterOptions.filter(({ id }) =>
        rows.some((row) => matchesProducerFilter(row, id)),
    );
}

const confirmedDetails: Record<
    Extract<Check, { state: "confirmed" }>["check"],
    string
> = {
    address: "The document is on the producer's official site.",
    declared_original: "The page declares its original on the producer's site.",
    title_search: "The same title was found on the producer's site.",
};

const unconfirmedReasons: Record<
    Extract<Check, { state: "not_confirmed" }>["reason"],
    string
> = {
    no_known_official_site: "No official site is known for this producer.",
    ambiguous_name: "Several organizations share this name.",
    not_found_on_official_site:
        "The same title was not found on the producer's site.",
    lookup_unavailable: "The producer's official site could not be looked up.",
    search_not_run: "The search on the producer's site was not run.",
};

const searchLimits = {
    no_searchable_title: "The document has no title to search for.",
    search_unavailable: "The search service was unavailable.",
} as const;

/** A missing or failed check is a limit of what was verified, never a mark against the document. */
function checkCopy(check: Check): Omit<ReaderProducer, "passage"> {
    switch (check.state) {
        case "confirmed":
            return {
                status: "Confirmed on the producer's site",
                detail: confirmedDetails[check.check],
                ...(/^https?:\/\//i.test(check.address)
                    ? {
                          link: {
                              href: check.address,
                              label: "Open supporting page",
                          },
                      }
                    : {}),
            };
        case "not_confirmed": {
            const limit =
                check.reason === "search_not_run" && check.limit
                    ? ` ${searchLimits[check.limit]}`
                    : "";
            return {
                status: "Stated by the document, not confirmed",
                detail: `${unconfirmedReasons[check.reason]}${limit}`,
            };
        }
        case "pending":
            return { status: "Stated by the document, not checked yet" };
    }
}

/** The open document's account of a stated producer; other states are fully said by the label. */
export function readerProducer(
    producer: Producer,
    passage: string | undefined,
): ReaderProducer | undefined {
    if (producer.state !== "stated") return undefined;
    return {
        ...checkCopy(producer.check),
        ...(passage ? { passage } : {}),
    };
}
