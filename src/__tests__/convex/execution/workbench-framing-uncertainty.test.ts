import { publicSearchWireResult } from "@convex/domain/workbenchOperationResults";
import { validateOperationValue } from "@convex/execution/operationResults";
import { expect, test } from "vitest";

test("a search result requires a date or an explicit unknown date", () => {
    const searchResult = {
        url: "https://example.org/news",
        publisher: "example.org",
        title: "Event",
        reference: "search-result",
    };
    const outcome = (
        resultItem: typeof searchResult & { publishedAt?: string | null },
    ) => ({ searchId: "search", searchResults: [resultItem] });
    const schema = publicSearchWireResult;
    expect(() =>
        validateOperationValue(
            schema,
            outcome({ ...searchResult, publishedAt: null }),
        ),
    ).not.toThrow();
    expect(() =>
        validateOperationValue(
            schema,
            outcome({
                ...searchResult,
                publishedAt: "2026-12-01T00:00:00.000Z",
            }),
        ),
    ).not.toThrow();
    expect(() =>
        validateOperationValue(schema, outcome(searchResult)),
    ).toThrow();
});
