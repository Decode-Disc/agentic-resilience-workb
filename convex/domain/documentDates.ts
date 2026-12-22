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
    captureId: v.optional(v.id("sourceCaptures")),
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

/** Report headers carry event evidence only for a confirmed filing target. */
export function secReportSourceForReading(
    channel: "sec" | "exa" | "direct" | "firecrawl" | "frozen",
    entry: import("./documentReadingPlan").ReadingEntry,
): SecReportSource | undefined {
    if (
        entry !== "sec_filing" ||
        channel === "direct" ||
        channel === "firecrawl"
    )
        return undefined;
    return channel === "frozen" ? "replay" : channel;
}

/** Exposes date provenance without internal fetch and capture identifiers. */
export function modelDateEvidence({
    origin,
    captureId: _captureId,
    ...evidence
}: DateEvidence) {
    const { kind, label, raw } = origin;
    return { ...evidence, origin: { kind, label, raw } };
}

export function modelDocumentDates(dates: DocumentDates) {
    const project = ({ status, evidence }: DocumentDates["filing"]) => ({
        status,
        evidence: unionDateEvidence([], evidence.map(modelDateEvidence)),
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

/** Full or usual abbreviated English month name to 01-12. */
function monthNumber(name: string | undefined) {
    const written = name?.toLowerCase();
    const index = months.findIndex(
        (month) =>
            month === written ||
            month.slice(0, 3) === written ||
            (month === "september" && written === "sept"),
    );
    return index < 0 ? undefined : String(index + 1).padStart(2, "0");
}

function calendarDay(year: string, month: string, day: string) {
    return `${year}-${month}-${day.padStart(2, "0")}`;
}

export function parseProviderDate(
    raw: string,
): Pick<DateEvidence, "value" | "precision"> | undefined {
    const value = raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    // RFC 3339 leaves fractional digits unbounded; nanoseconds is the finest
    // precision emitted by common serializers (Go, Java), and Date.parse keeps milliseconds.
    if (
        !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.test(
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

const zonelessDateTime =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?$/;
/** `November 23, 2026`, optionally followed by a clock time and a zone abbreviation. */
const writtenDate =
    /^([a-z]+)\.? (\d{1,2}), (\d{4})(?:,? (?:at )?(?:(?:0?[1-9]|1[0-2]):[0-5]\d(?::[0-5]\d)? ?[ap]\.?m\.?|(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)(?: (?![ap]m\b)[a-z]{2,5})?)?$/i;

/**
 * A date as a page declares it. Forms that name no offset keep only the calendar
 * day as written, because the instant they mean is unknown.
 */
export function pageDateEvidence(
    raw: string,
    kind: DateEvidence["kind"],
    origin: DateEvidence["origin"],
): DateEvidence | undefined {
    const written = writtenDate.exec(raw);
    const month = monthNumber(written?.[1]);
    const value =
        written && month
            ? calendarDay(written[3] ?? "", month, written[2] ?? "")
            : (zonelessDateTime.exec(raw)?.[1] ?? raw);
    const date = parseProviderDate(value);
    return date && { ...date, kind, origin };
}

/** Extracts only explicit documentary indications from the retained text. */
export function textDateEvidence(
    text: string,
    secReportSource?: SecReportSource,
): DateEvidence[] {
    const evidence: DateEvidence[] = [];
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
            const month = monthNumber(match[1]);
            if (!month) continue;
            const value = calendarDay(match[3] ?? "", month, match[2] ?? "");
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
    return evidence;
}

export function flattenDateEvidence(
    dates: DocumentDates | undefined,
): DateEvidence[] {
    return dates ? Object.values(dates).flatMap((group) => group.evidence) : [];
}

export function dateEvidenceKey({
    kind,
    value,
    precision,
    origin,
    captureId,
}: DateEvidence) {
    return JSON.stringify([
        kind,
        value,
        origin.kind,
        origin.label,
        origin.raw,
        origin.kind === "sec_field" ? (origin.fetchId ?? "") : "",
        captureId ?? "",
        precision,
    ]);
}

/** Keeps stored observation order and appends each distinct observation once. */
export function unionDateEvidence<T extends DateEvidence>(
    stored: readonly T[],
    added: readonly T[],
): T[] {
    const known = new Set(stored.map(dateEvidenceKey));
    const result = [...stored];
    for (const item of added) {
        const key = dateEvidenceKey(item);
        if (known.has(key)) continue;
        known.add(key);
        result.push(item);
    }
    return result;
}

/** Reconciles all observations in canonical order without preferring any origin. */
export function documentDates(
    evidence: readonly DateEvidence[],
): DocumentDates {
    const canonical = unionDateEvidence([], evidence)
        .filter(
            (item) =>
                parseProviderDate(item.value)?.precision === item.precision,
        )
        .map((item) => ({ item, key: dateEvidenceKey(item) }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const group = (
        kind: DateEvidence["kind"],
    ): DocumentDates["publication"] => {
        const items = canonical
            .filter(({ item }) => item.kind === kind)
            .map(({ item }) => item);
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

export function unambiguousDocumentTime(
    group: DocumentDates["publication"],
): number | undefined {
    if (group.status !== "known") return undefined;
    const evidence =
        group.evidence.find((item) => item.precision === "instant") ??
        group.evidence[0];
    return evidence ? Date.parse(evidence.value) : undefined;
}

/** Midnight in a numeric field cannot establish time-of-day precision. */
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

/** SEC report labels establish an SEC event date only on an SEC filing. */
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
    return { ...dates, event: documentDates(metadata).event };
}
