import { validateCoverImageUrl } from "@convex/domain/coverImageUrl";
import { describe, expect, test } from "vitest";

describe("validateCoverImageUrl", () => {
    test("canonicalizes a public HTTPS URL", () => {
        expect(
            validateCoverImageUrl("https://Example.com:443/report#section"),
        ).toBe("https://example.com/report");
    });

    test("adds a trailing slash to a bare host", () => {
        expect(validateCoverImageUrl("https://example.com")).toBe(
            "https://example.com/",
        );
    });

    test.each([
        ["not a url"],
        ["http://example.com"],
        ["https://user:pass@example.com"],
        ["https://example.com:8443"],
        ["https://169.254.169.254/latest/meta-data"],
        ["https://[::1]/"],
        ["https://localhost"],
        ["https://foo.localhost"],
        ["https://foo.local"],
    ])("rejects unsafe URL %s", (url) => {
        expect(validateCoverImageUrl(url)).toBeNull();
    });
});
