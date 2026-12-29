import { producerNameRanges } from "@convex/domain/producerName";
import { expect, test } from "vitest";

test.each([
    ["Crawford’s Auto Center, Inc.", "Crawford's Auto Center, Inc."],
    ["Crawford's Auto Center, Inc.", "Crawford’s Auto Center, Inc."],
])("typographic and plain apostrophes write the same producer name: %s", (written, stated) => {
    const passage = `Plaintiffs ${written} and others`;
    expect(producerNameRanges(passage, stated)).toEqual([
        [11, 11 + written.length],
    ]);
});

test("an apostrophe is still part of the name", () => {
    expect(
        producerNameRanges("Crawfords Auto Center", "Crawford's Auto Center"),
    ).toEqual([]);
});
