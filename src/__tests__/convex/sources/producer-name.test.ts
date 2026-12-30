import {
    missingProducerNames,
    producerNameRanges,
} from "@convex/domain/producerName";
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

test("several producers are located in text order", () => {
    const passage = "Filed by BETA, INC. and ALPHA INC. jointly.";
    const beta = "BETA, INC.";
    const alpha = "ALPHA INC.";
    expect(producerNameRanges(passage, `${alpha}; ${beta}`)).toEqual([
        [passage.indexOf(beta), passage.indexOf(beta) + beta.length],
        [passage.indexOf(alpha), passage.indexOf(alpha) + alpha.length],
    ]);
});

test("only the stated names the text writes are located", () => {
    const passage = "Filed by ALPHA INC. alone.";
    expect(producerNameRanges(passage, "ALPHA INC.; BETA, INC.")).toEqual([
        [9, 9 + "ALPHA INC.".length],
    ]);
    expect(missingProducerNames(passage, "ALPHA INC.; BETA, INC.")).toEqual([
        "BETA, INC.",
    ]);
    expect(missingProducerNames(passage, "ALPHA INC.")).toEqual([]);
});

test("markdown marks and whitespace stand between the words of a name", () => {
    const passage =
        "Filed by *Counsel for Plaintiff CCC Intelligent*\n*Solutions Inc.*";
    const expected = "CCC Intelligent*\n*Solutions Inc.";
    expect(
        producerNameRanges(passage, "CCC Intelligent Solutions Inc."),
    ).toEqual([
        [
            passage.indexOf(expected),
            passage.indexOf(expected) + expected.length,
        ],
    ]);
});

test.each([
    ["ALPHA, INC. filed it.", "ALPHA INC.", "ALPHA, INC."],
    ["ALPHA INC. filed it.", "ALPHA, INC.", "ALPHA INC."],
    ["ALPHA, L.L.C. filed it.", "ALPHA L.L.C.", "ALPHA, L.L.C."],
    ["ALPHA L.P. filed it.", "ALPHA, L.P.", "ALPHA L.P."],
    ["ALPHA, LIMITED filed it.", "ALPHA LIMITED", "ALPHA, LIMITED"],
    ["ALPHA, Inc. filed it.", "ALPHA Inc", "ALPHA, Inc."],
    ["ALPHA L.L.C filed it.", "ALPHA, L.L.C.", "ALPHA L.L.C"],
])("a comma directly before a legal form is optional: %s", (passage, stated, written) => {
    expect(producerNameRanges(passage, stated)).toEqual([[0, written.length]]);
});

test("a comma anywhere else stays significant", () => {
    expect(producerNameRanges("Alpha, Beta said it.", "Alpha Beta")).toEqual(
        [],
    );
    expect(missingProducerNames("Alpha, Beta said it.", "Alpha Beta")).toEqual([
        "Alpha Beta",
    ]);
});

test("folding applies to each named producer separately", () => {
    const passage = "Crawford’s Auto Center, Inc. and Café Wire filed it.";
    const first = "Crawford’s Auto Center, Inc.";
    const second = "Café Wire";
    expect(
        producerNameRanges(
            passage,
            "Crawford's Auto Center, Inc.; Cafe\u0301 Wire",
        ),
    ).toEqual([
        [0, first.length],
        [passage.indexOf(second), passage.indexOf(second) + second.length],
    ]);
});

test("overlapping ranges are dropped in favour of the longer name", () => {
    expect(
        producerNameRanges("ALPHA INC. filed it.", "ALPHA; ALPHA INC."),
    ).toEqual([[0, "ALPHA INC.".length]]);
});
