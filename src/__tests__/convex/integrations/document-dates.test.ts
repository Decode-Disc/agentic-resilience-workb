import {
    documentDates,
    newer,
    parseProviderDate,
    providerDateEvidence,
} from "@convex/domain/documentDates";
import { expect, test } from "vitest";

test("date reconciliation retains incompatible origins and separates date roles", () => {
    const dates = documentDates({
        secReportSource: "sec",
        metadata: [
            {
                kind: "publication",
                value: "2026-10-28",
                precision: "day",
                origin: {
                    kind: "metadata",
                    label: "published",
                    raw: "2026-10-28",
                },
            },
        ],
        text: "CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) --\nDate of Report (Date of earliest event reported): October 27, 2026",
    });
    expect(dates.publication.status).toBe("conflict");
    expect(dates.publication.evidence).toHaveLength(2);
    expect(dates.event).toMatchObject({
        status: "known",
        evidence: [{ value: "2026-10-27" }],
    });
    expect(
        documentDates({ metadata: [], text: "Later page", previous: dates }),
    ).toEqual(dates);
});
test.each([
    ["CHICAGO - October 15, 2026 (GLOBE NEWSWIRE) — The company", "2026-10-15"],
    ["CHICAGO — Oct. 15, 2026 (GLOBE NEWSWIRE) -- The company", "2026-10-15"],
    ["CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) -- The company", "2026-10-29"],
])("a wire dateline after a city separator dates publication: %s", (text, value) => {
    expect(documentDates({ metadata: [], text }).publication).toMatchObject({
        status: "known",
        evidence: [{ value, origin: { kind: "dateline" } }],
    });
});
test.each([
    "CHICAGO, Feb. 30, 2026 (GLOBE NEWSWIRE) --",
    "On October 29, 2026, we released a product.",
    "October 2026",
    "",
])("invalid or narrative dates remain unknown: %s", (text) => {
    expect(documentDates({ metadata: [], text }).publication).toEqual({
        status: "unknown",
        evidence: [],
    });
});
test("matching day and instant retain their actual precision", () => {
    const dates = documentDates({
        metadata: [
            {
                kind: "publication",
                value: "2026-10-29T12:00:00Z",
                precision: "instant",
                origin: {
                    kind: "metadata",
                    label: "published",
                    raw: "2026-10-29T12:00:00Z",
                },
            },
        ],
        text: "CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) --",
    });
    expect(dates.publication.status).toBe("known");
    expect(dates.publication.evidence.map((item) => item.precision)).toEqual([
        "instant",
        "day",
    ]);
});

test.each([
    ["known", ["2026-10-29T23:00:00-02:00", "2026-10-30T01:00:00Z"]],
    ["conflict", ["2026-10-29T01:00:00Z", "2026-10-29T02:00:00Z"]],
] as const)("instant reconciliation preserves timestamp meaning: %s", (status, values) => {
    const result = documentDates({
        text: "",
        metadata: values.map((value) => ({
            kind: "publication",
            value,
            precision: "instant",
            origin: { kind: "metadata", label: "published", raw: value },
        })),
    });
    expect(result.publication.status).toBe(status);
    expect(result.publication.evidence).toHaveLength(2);
});

test("only the first wire dateline dates the document and reject malformed markers", () => {
    const indications = Array.from(
        { length: 300 },
        (_, index) => `CITY ${index}--(BUSINESS WIRE)--Jul. 30, 2024--`,
    );
    const text = [`${"-".repeat(64000)}(BUSINESS WIRX)`, ...indications].join(
        "\n",
    );
    const dates = documentDates({ text, metadata: [] });
    expect(dates.publication.status).toBe("known");
    expect(dates.publication.evidence.map((item) => item.origin.raw)).toEqual([
        indications[0],
    ]);
    expect(
        dates.publication.evidence.every((item) => item.value === "2024-07-30"),
    ).toBe(true);
});

test.each([
    "2026-02-30",
    "2026-01-01T12:00:00",
    "12/31/2026",
    "2026-01-01T24:00:00Z",
])("rejects ambiguous or invalid provider date %s", (raw) => {
    expect(parseProviderDate(raw)).toBeUndefined();
});

test("calendar day ordering accounts for every supported timezone", () => {
    const evidence = (raw: string) => {
        const item = providerDateEvidence(raw, "publication", {
            kind: "metadata",
            label: "published",
            raw,
        });
        if (!item) throw new Error(raw);
        return item;
    };
    const day = evidence("2026-09-10");
    for (const [raw, before, after] of [
        ["2026-09-09T09:59:59.999Z", true, false],
        ["2026-09-09T10:00:00Z", false, false],
        ["2026-09-11T11:59:59.999Z", false, false],
        ["2026-09-11T12:00:00Z", false, true],
    ] as const) {
        const instant = evidence(raw);
        expect(newer(day, instant)).toBe(before);
        expect(newer(instant, day)).toBe(after);
        expect(
            documentDates({ metadata: [instant, day], text: "" }).publication
                .status,
        ).toBe(before || after ? "conflict" : "known");
    }
});

test.each([
    "CITY--(BUSINESS\n WIRE)--Sept. 10, 2026--",
    "CITY, Sept.  10, 2026 (GLOBE\n NEWSWIRE) --",
])("only the leading wire date counts across wire services", (line) => {
    const text = `${line}\nOTHER, Jan. 1, 2020 (GLOBE NEWSWIRE) --`;
    expect(
        documentDates({ text, metadata: [] }).publication.evidence.map(
            (e) => e.value,
        ),
    ).toEqual(["2026-09-10"]);
});

test("a publisher day and equivalent instants agree regardless of evidence order", () => {
    const values = [
        "2026-10-29",
        "2026-10-29T21:00:00-04:00",
        "2026-10-30T01:00:00Z",
    ] as const;
    for (const ordered of [
        values,
        [...values].reverse(),
        [values[1], values[0], values[2]],
    ]) {
        const result = documentDates({
            text: "",
            metadata: ordered.map((value) => ({
                kind: "publication",
                value,
                precision: value.length === 10 ? "day" : "instant",
                origin: { kind: "metadata", label: "published", raw: value },
            })),
        });
        expect(result.publication.status).toBe("known");
        expect(result.publication.evidence).toHaveLength(3);
    }
});
