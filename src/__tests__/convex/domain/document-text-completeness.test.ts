import {
    endsSentence,
    webPageRepresentationCompleteness,
} from "@convex/domain/documentTextCompleteness";
import { MIN_CUT_TEXT_LAST_LINE_CHARACTERS } from "@convex/resourcePolicy";
import { expect, test } from "vitest";

function isCut(text: string) {
    return webPageRepresentationCompleteness(text, "direct") === "partial";
}

/** A line of exactly the detection threshold ending with the given suffix. */
function line(suffix: string) {
    return (
        "a".repeat(MIN_CUT_TEXT_LAST_LINE_CHARACTERS - suffix.length) + suffix
    );
}

test.each([
    ["trailing Markdown emphasis", line("**"), false],
    ["a closing quote after a period", line('."'), false],
    ["an ornament after a period", line(". ♦"), false],
    ["an ornament after a closing quote", line(".” ♦"), false],
    ["a symbol outside the BMP after a period", line(". 🔚"), false],
    [
        "an ornament with a variation selector after a period",
        line(". ♦\uFE0E"),
        false,
    ],
    ["a symbol after a letter", line(" ♦"), true],
    ["a comma", line(","), true],
    ["a letter", line("a"), true],
])("a text whose last line ends with %s is cut: %s", (_label, lastLine, cut) => {
    expect(isCut(`An earlier paragraph.\n\n${lastLine}`)).toBe(cut);
});

test("every sentence, clause and closing mark ends a whole text", () => {
    for (const mark of ".!?…:;。！？：；\"'”’»)]｝」』】〉》_*")
        expect(isCut(line(mark)), mark).toBe(false);
});

test("only a sentence mark ends a sentence", () => {
    for (const mark of ".!?…。！？")
        expect(endsSentence(`It reopens${mark}`), mark).toBe(true);
    for (const mark of ":;：；")
        expect(endsSentence(`It reopens${mark}`), mark).toBe(false);
});

test("a last line shorter than the threshold is never a cut", () => {
    expect(isCut("a".repeat(MIN_CUT_TEXT_LAST_LINE_CHARACTERS - 1))).toBe(
        false,
    );
    expect(isCut("a".repeat(MIN_CUT_TEXT_LAST_LINE_CHARACTERS))).toBe(true);
});

test("trailing blank lines do not hide the last non-empty line", () => {
    expect(isCut(`${line("a")}\n\n   \n`)).toBe(true);
    expect(isCut(`${line(".")}\n\n`)).toBe(false);
});

test("an ornament alone on the last line is not a cut", () => {
    expect(isCut(`${line(".")}\n\n♦`)).toBe(false);
    expect(isCut(`${line("a")}\n\n♦`)).toBe(false);
});

test("a short final line after a long one is not a cut", () => {
    expect(isCut(`${line("a")}\n\nContinued.`)).toBe(false);
});

test("an empty text is not a cut", () => {
    expect(isCut("")).toBe(false);
    expect(isCut("\n\n")).toBe(false);
});

test.each([
    ["direct", false, false, "complete"],
    ["direct", true, false, "partial"],
    ["exa", false, false, "unknown"],
    ["exa", true, false, "partial"],
    ["exa", false, true, "partial"],
    ["direct", false, true, "partial"],
] as const)("a %s read of a text (cut: %s, limit reached: %s) is %s", (reader, cut, limit, expected) => {
    const text = cut ? line("a") : line(".");
    expect(webPageRepresentationCompleteness(text, reader, limit)).toBe(
        expected,
    );
});

test.each([
    ['They said "it reopens." ', true],
    ["It reopens (in spring.)", true],
    ['They said "it reopens." ♦ ', true],
    ["It reopens in the ♦", false],
    ["♦", false],
    ["(updated)", false],
    ["", false],
])("%j ends a sentence: %s", (text, expected) => {
    expect(endsSentence(text)).toBe(expected);
});
