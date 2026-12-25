import { framingMessageUrls, messageLinks } from "@convex/domain/framingUrls";
import { expect, test } from "vitest";

test("keeps links that cannot be accepted beside those that can", () => {
    expect(
        messageLinks(
            "See https://example.com/a#part, http://example.com/b and https://example.com/a.",
        ),
    ).toEqual([
        {
            url: "https://example.com/a#part",
            canonicalUrl: "https://example.com/a",
        },
        { url: "http://example.com/b" },
    ]);
});

test("framing still accepts only public HTTPS links", () => {
    expect(
        framingMessageUrls(
            "http://example.com/b https://example.com:8443/c https://example.com/a",
        ),
    ).toEqual(["https://example.com/a"]);
});
