import type { api } from "@convex/_generated/api";
import { producerNameRanges, producerNames } from "@convex/domain/producerName";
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
type ExcerptPart = NonNullable<ReaderProducer["passage"]>["parts"][number];

/**
 * Who produced a document, in groups. A group never says that a source is
 * independent: that judgment stays with the analyst.
 */
const producerGroups = {
    regulatory: { label: "SEC filings", type: "SEC filing", tag: "DOC" },
    company: { label: "Company", type: "Company statement", tag: "CO" },
    news: { label: "News", type: "News report", tag: "NEWS" },
    research: {
        label: "Research and analysis",
        type: "Research or analysis",
        tag: "RES",
    },
    public_body: { label: "Public bodies", type: "Public body", tag: "GOV" },
    individual: { label: "Individuals", type: "Individual", tag: "DOC" },
    other: { label: "Other sources", type: "Other source", tag: "DOC" },
    unknown: { label: "Source not known", type: undefined, tag: "DOC" },
} as const;
type Group = keyof typeof producerGroups;
const groupOrder = Object.keys(producerGroups) as Group[];

const natureGroups: Record<Nature, Group> = {
    company: "company",
    news_organization: "news",
    research_or_analysis_firm: "research",
    public_body: "public_body",
    individual: "individual",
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
        case "declared_by_site":
            return "other";
        default:
            return "unknown";
    }
}

export function producerTag(row: Grouped) {
    return row.secForm?.toUpperCase() ?? producerGroups[producerGroup(row)].tag;
}

/** What kind of document this is; unknown producers add nothing to their label. */
export function sourceTypeLabel(row: Grouped & Pick<Row, "filingKind">) {
    if (row.filingKind) return secFilingKindLabel(row.filingKind);
    return row.producer.state === "declared_by_site"
        ? undefined
        : producerGroups[producerGroup(row)].type;
}

// Only the document's origin is checked, so the producer never reads as confirming its content.
const checkStates: Record<Check["state"], string> = {
    confirmed: "origin confirmed",
    not_confirmed: "origin not confirmed",
    pending: "origin not checked yet",
};

/** Several joint sources read as a plain-English list; the stored separator never appears in a sentence. */
export function proseProducerName(name: string, short = false) {
    const names = producerNames(name);
    if (short && names.length > 2)
        return `${names[0]} and ${names.length - 1} others`;
    const last = names.pop();
    return names.length ? `${names.join(", ")} and ${last}` : name;
}

/** A name opening a text; mid-sentence names stay as stored, so eBay stays eBay. */
export function openingName(name: string) {
    return name.replace(/^the /, "The ");
}

export function producerLabel({ producer }: Pick<Row, "producer">) {
    switch (producer.state) {
        case "official":
            return producer.owner === "regulator"
                ? "Regulatory filing"
                : "Company-authored";
        case "stated":
            return `Source: ${openingName(proseProducerName(producer.name))} · ${checkStates[producer.check.state]}`;
        case "declared_by_site":
            return `Source: ${openingName(producer.name)} · declared by the site`;
        case "not_established":
            return "Source not established";
        case "not_stated":
            return "Source not stated";
        case "not_examined":
            return "Source not known yet";
    }
}

/**
 * Where the document is published: the site's name, always with its address.
 * It never says who produced the document; a name the producer already carries
 * is not repeated.
 */
export function publishedOn({
    host,
    siteName,
    producer,
}: Pick<Row, "host" | "siteName" | "producer">) {
    const repeated =
        (producer.state === "stated" ||
            producer.state === "declared_by_site") &&
        siteName?.toLowerCase() === producer.name.toLowerCase();
    return siteName && !repeated
        ? `Published on ${siteName} (${host})`
        : `Published on ${host}`;
}

export function producerName({ producer }: Pick<Row, "producer">) {
    return producer.state === "stated" || producer.state === "declared_by_site"
        ? producer.name
        : "";
}

const producerOptions = [
    ...groupOrder.map((group) => ({
        id: group as string,
        label: producerGroups[group].label as string,
    })),
    { id: "analyst_supplied", label: addedByAnalystLabel },
];

/**
 * Three kinds of source that split a dossier without overlap: filings, the
 * company's own documents, and everything else, unknown sources included.
 */
export const sourceKinds = [
    { id: "regulatory", label: producerGroups.regulatory.label },
    { id: "company", label: "Company statements" },
    { id: "news_and_other", label: "News and other sources" },
];

/** Whether a document belongs to a source kind or to one of the finer source options. */
export function matchesSource(
    row: Grouped & Pick<Row, "analystSupplied">,
    id: string,
) {
    const group = producerGroup(row);
    switch (id) {
        case "analyst_supplied":
            return row.analystSupplied;
        case "news_and_other":
            return group !== "regulatory" && group !== "company";
        default:
            return group === id;
    }
}

/** The groups present in a dossier, then who added documents, in filter order. */
export function producerGroupsFound(
    rows: readonly (Grouped & Pick<Row, "analystSupplied">)[],
) {
    return producerOptions.filter(({ id }) =>
        rows.some((row) => matchesSource(row, id)),
    );
}

/** Every source an analyst can narrow to: the kinds, the finer groups inside the last one, then who added documents. */
export const sourceChoices = [
    ...sourceKinds.map((kind) => ({ ...kind, nested: false })),
    ...producerOptions
        .filter(({ id }) => !sourceKinds.some((kind) => kind.id === id))
        .map((option) => ({
            ...option,
            nested: option.id !== "analyst_supplied",
        })),
];

type Confirmed = Extract<Check, { state: "confirmed" }>;
type Unconfirmed = Extract<Check, { state: "not_confirmed" }>;

// A confirmation by address says nothing that the label and the host do not.
const supportingLinks: Partial<Record<Confirmed["check"], string>> = {
    title_search: "Also published on",
    declared_original: "Original on",
};

function supportingLink({ check, address }: Confirmed): ReaderProducer["link"] {
    const lead = supportingLinks[check];
    if (!lead || !URL.canParse(address)) return undefined;
    const url = new URL(address);
    if (!/^https?:$/.test(url.protocol)) return undefined;
    return {
        href: address,
        label: `${lead} ${url.hostname.replace(/^www\./, "")}`,
    };
}

const unchecked = "The origin could not be checked.";

function possessive(name: string) {
    return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

/** A missing or failed check is a limit of what was verified, never a mark against the document. */
function unconfirmedLine(check: Unconfirmed, name: string): string {
    switch (check.reason) {
        case "no_known_official_site":
            return `No official site found for ${name}.`;
        case "ambiguous_name":
            return `Several organizations are called ${name}.`;
        case "not_found_on_official_site":
            return `This title was not found on ${possessive(name)} site.`;
        case "lookup_unavailable":
            return unchecked;
        case "search_not_run":
            if (check.limit === "no_searchable_title")
                return "The origin could not be checked: this document has no title.";
            return check.limit === "search_unavailable"
                ? unchecked
                : `${possessive(openingName(name))} site was not searched.`;
    }
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

/**
 * The sentences naming the producer, in document order and in the document's
 * words, with " … " wherever text is left out. A passage where the name is not
 * located is shown whole.
 */
function namingExcerpt(passage: string, name: string): ExcerptPart[] {
    const text = passage.normalize("NFC");
    const names = producerNameRanges(text, name);
    if (names.length === 0) return [{ text, named: false }];
    const spans = Array.from(sentences.segment(text), ({ segment, index }) => ({
        start: index + segment.length - segment.trimStart().length,
        end: index + segment.trimEnd().length,
    })).filter(({ start, end }) => start < end);
    // Adjacent naming sentences stay one run, with the document's own spacing.
    const runs: { first: number; last: number }[] = [];
    spans.forEach(({ start, end }, index) => {
        if (!names.some(([from, to]) => from < end && to > start)) return;
        const run = runs.at(-1);
        if (run && run.last === index - 1) run.last = index;
        else runs.push({ first: index, last: index });
    });
    const parts: ExcerptPart[] = [];
    const add = (value: string, named = false) => {
        const previous = parts.at(-1);
        if (!value) return;
        if (previous && !previous.named && !named) previous.text += value;
        else parts.push({ text: value, named });
    };
    runs.forEach((run, position) => {
        if (position > 0) add(" … ");
        else if (run.first > 0) add("… ");
        let cursor = spans[run.first]?.start ?? 0;
        const end = spans[run.last]?.end ?? text.length;
        for (const [from, to] of names) {
            if (from < cursor || to > end) continue;
            add(text.slice(cursor, from));
            add(text.slice(from, to), true);
            cursor = to;
        }
        add(text.slice(cursor, end));
    });
    if ((runs.at(-1)?.last ?? 0) < spans.length - 1) add(" …");
    return parts;
}

/**
 * What the open document adds to a stated producer's label: at most one line or
 * link, and the passage naming it. Other states are fully said by their label.
 */
export function readerProducer(
    producer: Producer,
    passage: string | undefined,
): ReaderProducer | undefined {
    if (producer.state !== "stated") return undefined;
    const { check, name: stored } = producer;
    const name = proseProducerName(stored);
    const link =
        check.state === "confirmed" ? supportingLink(check) : undefined;
    const statement: ReaderProducer = {
        ...(check.state === "not_confirmed"
            ? { line: unconfirmedLine(check, name) }
            : {}),
        ...(link ? { link } : {}),
        ...(passage
            ? {
                  passage: {
                      label: `Where ${name} is named`,
                      parts: namingExcerpt(passage, stored),
                  },
              }
            : {}),
    };
    return Object.keys(statement).length ? statement : undefined;
}
