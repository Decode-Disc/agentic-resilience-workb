import { type Infer, v } from "convex/values";

import { secArchiveFiling } from "./framingUrls";

const dateOriginFields = { label: v.string(), raw: v.string() };
export const modelDateEvidenceValidator = v.object({
    kind: v.union(
        v.literal("publication"),
        v.literal("filing"),
        v.literal("event"),
    ),
    value: v.string(),
    precision: v.union(v.literal("day"), v.literal("instant")),
    origin: v.object({
        kind: v.union(
            v.literal("metadata"),
            v.literal("sec_field"),
            v.literal("dateline"),
        ),
        ...dateOriginFields,
    }),
});
export const dateEvidenceValidator = v.object({
    ...modelDateEvidenceValidator.fields,
    origin: v.union(
        v.object({
            kind: v.union(v.literal("metadata"), v.literal("dateline")),
            ...dateOriginFields,
        }),
        v.object({
            kind: v.literal("sec_field"),
            ...dateOriginFields,
            fetchId: v.optional(v.id("secFilingIndexFetches")),
        }),
    ),
});
const dateGroupValidator = v.object({
    status: v.union(
        v.literal("unknown"),
        v.literal("known"),
        v.literal("conflict"),
    ),
    evidence: v.array(dateEvidenceValidator),
});
const modelDateGroupValidator = v.object({
    ...dateGroupValidator.fields,
    evidence: v.array(modelDateEvidenceValidator),
});
export const modelDocumentDatesValidator = v.object({
    publication: modelDateGroupValidator,
    filing: modelDateGroupValidator,
    event: modelDateGroupValidator,
});
export const documentDatesValidator = v.object({
    publication: dateGroupValidator,
    filing: dateGroupValidator,
    event: dateGroupValidator,
});
export type DateEvidence = Infer<typeof dateEvidenceValidator>;
export type DocumentDates = Infer<typeof documentDatesValidator>;
export type SecReportSource = "sec" | "exa" | "replay";

/** Exposes the date evidence while keeping the SEC fetch identity in persistence. */
export function modelDateEvidence({ origin, ...evidence }: DateEvidence) {
    const { kind, label, raw } = origin;
    return { ...evidence, origin: { kind, label, raw } };
}

export function modelDocumentDates(dates: DocumentDates) {
    const project = ({ status, evidence }: DocumentDates["filing"]) => ({
        status,
        evidence: evidence.map(modelDateEvidence),
    });
    return {
        publication: project(dates.publication),
        filing: project(dates.filing),
        event: project(dates.event),
    };
}

const months = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
];

export function parseProviderDate(
    value: string,
): Pick<DateEvidence, "value" | "precision"> | undefined {
    if (
        !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.test(
            value,
        )
    )
        return undefined;
    const day = value.slice(0, 10);
    if (
        !Number.isFinite(Date.parse(day)) ||
        !Number.isFinite(Date.parse(value)) ||
        new Date(Date.parse(day)).toISOString().slice(0, 10) !== day
    )
        return undefined;
    return { value, precision: value === day ? "day" : "instant" };
}

export function providerDateEvidence(
    raw: string,
    kind: DateEvidence["kind"],
    origin: DateEvidence["origin"],
): DateEvidence | undefined {
    const date = parseProviderDate(raw);
    return date && { ...date, kind, origin };
}

export function newer(
    a: Pick<DateEvidence, "value" | "precision">,
    b: Pick<DateEvidence, "value" | "precision">,
): boolean {
    const left = Date.parse(a.value);
    const right = Date.parse(b.value);
    const hour = 3_600_000;
    if (a.precision === b.precision) return left > right;
    // A day starts earliest in UTC+14 and ends latest in UTC-12.
    return a.precision === "day"
        ? left - 14 * hour > right
        : left >= right + 36 * hour;
}

/** Reconciles explicit documentary indications without promoting narrative dates or acquisition time. */
export function documentDates({
    metadata,
    text,
    previous,
    secReportSource,
}: {
    metadata: readonly DateEvidence[];
    text: string;
    previous?: DocumentDates;
    secReportSource?: SecReportSource;
}): DocumentDates {
    const evidence = [
        ...metadata,
        ...Object.values(previous ?? {}).flatMap((group) => group.evidence),
    ];
    const forms = [
        {
            kind: "publication" as const,
            label: "GLOBE NEWSWIRE",
            pattern:
                /^[^\n]*?(?:,|\s[-–—])\s*([a-z]+)\.?\s+(\d{1,2}),\s*(\d{4})\s*\(GLOBE\s+NEWSWIRE\)\s*[-–—]+/gimu,
        },
        {
            kind: "publication" as const,
            label: "BUSINESS WIRE",
            pattern:
                /^[^\n]*?[-–—]\s*\(BUSINESS\s+WIRE\)\s*[-–—]+\s*([a-z]+)\.?\s+(\d{1,2}),\s*(\d{4})\s*[-–—]+/gimu,
        },
        {
            kind: "event" as const,
            label: "Date of Report (Date of earliest event reported)",
            pattern:
                /Date of Report\s*\(Date of earliest event reported\)\s*:\s*([a-z]+)\.?\s+(\d{1,2}),\s*(\d{4})\b/giu,
        },
    ];
    let firstWire: { index: number; item: DateEvidence } | undefined;
    for (const form of forms) {
        if (form.kind === "event" && !secReportSource) continue;
        for (const match of text.matchAll(form.pattern)) {
            const month = months.findIndex(
                (name) =>
                    name === match[1]?.toLowerCase() ||
                    name.slice(0, 3) === match[1]?.toLowerCase() ||
                    (name === "september" &&
                        match[1]?.toLowerCase() === "sept"),
            );
            if (month < 0) continue;
            const value = `${match[3]}-${String(month + 1).padStart(2, "0")}-${match[2]?.padStart(2, "0")}`;
            if (parseProviderDate(value)) {
                const item: DateEvidence = {
                    kind: form.kind,
                    value,
                    precision: "day",
                    origin: {
                        kind:
                            form.kind === "publication"
                                ? "dateline"
                                : secReportSource === "sec"
                                  ? "sec_field"
                                  : "metadata",
                        label:
                            form.kind === "event" && secReportSource !== "sec"
                                ? `${secReportSource} document: ${form.label}`
                                : form.label,
                        raw: match[0].trimStart(),
                    },
                };
                if (form.kind === "event") evidence.push(item);
                else {
                    if (!firstWire || match.index < firstWire.index)
                        firstWire = { index: match.index, item };
                    break;
                }
            }
        }
    }
    if (firstWire) evidence.push(firstWire.item);
    const group = (
        kind: DateEvidence["kind"],
    ): DocumentDates["publication"] => {
        const items = [
            ...new Map(
                evidence
                    .filter(
                        (item) =>
                            item.kind === kind &&
                            parseProviderDate(item.value)?.precision ===
                                item.precision,
                    )
                    .map((item) => [JSON.stringify(item), item]),
            ).values(),
        ];
        const day = items.find((item) => item.precision === "day");
        const instant = items.find((item) => item.precision === "instant");
        const conflict =
            items.some((item) => {
                const first = item.precision === "day" ? day : instant;
                return (
                    first && Date.parse(first.value) !== Date.parse(item.value)
                );
            }) ||
            Boolean(
                day && instant && (newer(day, instant) || newer(instant, day)),
            );
        return {
            status: !items.length ? "unknown" : conflict ? "conflict" : "known",
            evidence: items,
        };
    };
    return {
        publication: group("publication"),
        filing: group("filing"),
        event: group("event"),
    };
}

/** Compatibility aliases are available only when every indication agrees. */
export function unambiguousDocumentTime(
    group: DocumentDates["publication"],
): number | undefined {
    if (group.status !== "known") return undefined;
    const evidence =
        group.evidence.find((item) => item.precision === "instant") ??
        group.evidence[0];
    return evidence ? Date.parse(evidence.value) : undefined;
}

/** Numeric compatibility fields may originate from day-only dates; midnight never adds unsupported time precision. */
export function recordedDocumentDate(
    kind: DateEvidence["kind"],
    timestamp: number,
    origin: DateEvidence["origin"],
): DateEvidence {
    const iso = new Date(timestamp).toISOString();
    const dayOnly = kind === "filing" || iso.endsWith("T00:00:00.000Z");
    return {
        kind,
        value: dayOnly ? iso.slice(0, 10) : iso,
        precision: dayOnly ? "day" : "instant",
        origin,
    };
}

/** Older captures could tag an SEC field solely because its label appeared in third-party text. */
export function documentDatesAtUrl(
    dates: DocumentDates | undefined,
    url: string,
) {
    if (
        !dates?.event.evidence.some(
            (item) => item.origin.kind === "sec_field",
        ) ||
        secArchiveFiling(url)
    )
        return dates;
    const metadata = dates.event.evidence.filter(
        (item) => item.origin.kind !== "sec_field",
    );
    return { ...dates, event: documentDates({ metadata, text: "" }).event };
}
