import { publicSearchWireResult } from "@convex/domain/workbenchOperationResults";
import { validateOperationValue } from "@convex/execution/operationResults";
import { expect, test } from "vitest";

test("a search lead requires a date or an explicit unknown date", () => {
    const lead = {
        url: "https://example.org/news",
        publisher: "example.org",
        title: "Event",
        reference: "candidate",
    };
    const outcome = (
        candidate: typeof lead & { publishedAt?: string | null },
    ) => ({ searchId: "search", candidates: [candidate] });
    const schema = publicSearchWireResult();
    expect(() =>
        validateOperationValue(schema, outcome({ ...lead, publishedAt: null })),
    ).not.toThrow();
    expect(() =>
        validateOperationValue(
            schema,
            outcome({ ...lead, publishedAt: "2026-12-01T00:00:00.000Z" }),
        ),
    ).not.toThrow();
    expect(() => validateOperationValue(schema, outcome(lead))).toThrow();
});
