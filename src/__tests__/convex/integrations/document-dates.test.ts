import type { Id } from "@convex/_generated/dataModel";
import {
    documentDates,
    flattenDateEvidence,
    modelDateEvidence,
    newer,
    parseProviderDate,
    providerDateEvidence,
    textDateEvidence,
} from "@convex/domain/documentDates";
import { expect, test } from "vitest";

test("date reconciliation retains incompatible origins and separates date roles", () => {
    const dates = documentDates([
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
        ...textDateEvidence(
            "CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) --\nDate of Report (Date of earliest event reported): October 27, 2026",
            "sec",
        ),
    ]);
    expect(dates.publication.status).toBe("conflict");
    expect(dates.publication.evidence).toHaveLength(2);
    expect(dates.event).toMatchObject({
        status: "known",
        evidence: [{ value: "2026-10-27" }],
    });
    expect(
        documentDates([
            ...flattenDateEvidence(dates),
            ...textDateEvidence("Later page"),
        ]),
    ).toEqual(dates);
});
test.each([
    ["CHICAGO - October 15, 2026 (GLOBE NEWSWIRE) — The company", "2026-10-15"],
    ["CHICAGO — Oct. 15, 2026 (GLOBE NEWSWIRE) -- The company", "2026-10-15"],
    ["CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) -- The company", "2026-10-29"],
])("a wire dateline after a city separator dates publication: %s", (text, value) => {
    expect(documentDates(textDateEvidence(text)).publication).toMatchObject({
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
    expect(documentDates(textDateEvidence(text)).publication).toEqual({
        status: "unknown",
        evidence: [],
    });
});
test("matching day and instant retain their actual precision", () => {
    const dates = documentDates([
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
        ...textDateEvidence("CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) --"),
    ]);
    expect(dates.publication.status).toBe("known");
    expect(dates.publication.evidence.map((item) => item.precision)).toEqual([
        "day",
        "instant",
    ]);
});

test.each([
    ["known", ["2026-10-29T23:00:00-02:00", "2026-10-30T01:00:00Z"]],
    ["conflict", ["2026-10-29T01:00:00Z", "2026-10-29T02:00:00Z"]],
] as const)("instant reconciliation preserves timestamp meaning: %s", (status, values) => {
    const result = documentDates(
        values.map((value) => ({
            kind: "publication",
            value,
            precision: "instant",
            origin: { kind: "metadata", label: "published", raw: value },
        })),
    );
    expect(result.publication.status).toBe(status);
    expect(result.publication.evidence).toHaveLength(2);
});

test.each([
    [
        "2026-05-07T23:30:00-0400",
        "2026-05-07T23:30:00-04:00",
        "2026-05-08T03:30:00.000Z",
    ],
    [
        "2026-05-08T00:30:00+0130",
        "2026-05-08T00:30:00+01:30",
        "2026-05-07T23:00:00.000Z",
    ],
])("normalizes a compact offset and keeps the original date text: %s", (raw, value, utc) => {
    const origin = { kind: "metadata", label: "published", raw } as const;
    const evidence = providerDateEvidence(raw, "publication", origin);
    expect(evidence).toEqual({
        kind: "publication",
        precision: "instant",
        value,
        origin,
    });
    expect(new Date(evidence?.value ?? "").toISOString()).toBe(utc);
});

test("only the first wire dateline dates the document and reject malformed markers", () => {
    const indications = Array.from(
        { length: 300 },
        (_, index) => `CITY ${index}--(BUSINESS WIRE)--Jul. 30, 2024--`,
    );
    const text = [`${"-".repeat(64000)}(BUSINESS WIRX)`, ...indications].join(
        "\n",
    );
    const dates = documentDates(textDateEvidence(text));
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

test.each([
    "2026-10-29T12:34:56.123Z",
    "2026-10-29T12:34:56.123456+00:00",
    "2026-10-29T12:34:56.123456789Z",
])("provider dates retain fractional seconds up to nanoseconds: %s", (value) => {
    expect(parseProviderDate(value)).toEqual({ value, precision: "instant" });
});

test("provider dates reject fractional seconds beyond nanoseconds", () => {
    expect(
        parseProviderDate("2026-10-29T12:34:56.1234567890Z"),
    ).toBeUndefined();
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
        expect(documentDates([instant, day]).publication.status).toBe(
            before || after ? "conflict" : "known",
        );
    }
});

test.each([
    "CITY--(BUSINESS\n WIRE)--Sept. 10, 2026--",
    "CITY, Sept.  10, 2026 (GLOBE\n NEWSWIRE) --",
])("only the leading wire date counts across wire services", (line) => {
    const text = `${line}\nOTHER, Jan. 1, 2020 (GLOBE NEWSWIRE) --`;
    expect(
        documentDates(textDateEvidence(text)).publication.evidence.map(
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
    let canonical: ReturnType<typeof documentDates> | undefined;
    for (const ordered of [
        values,
        [...values].reverse(),
        [values[1], values[0], values[2]],
    ]) {
        const result = documentDates(
            ordered.map((value) => ({
                kind: "publication",
                value,
                precision: value.length === 10 ? "day" : "instant",
                origin: { kind: "metadata", label: "published", raw: value },
            })),
        );
        expect(result.publication.status).toBe("known");
        expect(result.publication.evidence).toHaveLength(3);
        canonical ??= result;
        expect(result).toEqual(canonical);
    }
});

test("model evidence keeps date provenance without internal observation identifiers", () => {
    const result = modelDateEvidence({
        kind: "filing",
        value: "2026-05-08",
        precision: "day",
        captureId: "capture" as Id<"sourceCaptures">,
        origin: {
            kind: "sec_field",
            label: "filingDate",
            raw: "2026-05-08",
            fetchId: "fetch" as Id<"secFilingIndexFetches">,
        },
    });
    expect(result).toEqual({
        kind: "filing",
        value: "2026-05-08",
        precision: "day",
        origin: { kind: "sec_field", label: "filingDate", raw: "2026-05-08" },
    });
});
