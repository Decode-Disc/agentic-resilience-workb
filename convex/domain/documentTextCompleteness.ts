import { MIN_CUT_TEXT_LAST_LINE_CHARACTERS } from "@convex/resourcePolicy";

/** Sentence and clause enders, including their full-width CJK forms. */
const SENTENCE_END = /[.!?…:;。！？：；]/u;
/** Enders that close a whole sentence; a colon or semicolon does not. */
const WHOLE_SENTENCE_END = /[.!?…。！？]/u;
/** Closing quotes, brackets and trailing Markdown emphasis that may follow an ender. */
const CLOSING = /["'”’»)\]｝」』】〉》_*]/u;
/** A text up to its last character that is not a symbol, a mark or white space; a mark can be the invisible variation selector of a symbol. */
const UP_TO_LAST_WORD_OR_PUNCTUATION = /^.*[^\p{S}\p{M}\s]/su;

/**
 * The text without its trailing symbols and the white space around them, so a
 * closing ornament such as `♦` or `■` is judged by what precedes it and never
 * counts as an ender.
 */
function withoutTrailingSymbols(text: string) {
    return text.match(UP_TO_LAST_WORD_OR_PUNCTUATION)?.[0] ?? "";
}

/**
 * Whether a text ends on a full sentence, past any trailing symbols, closing
 * quotes or brackets.
 */
export function endsSentence(text: string): boolean {
    let end = withoutTrailingSymbols(text);
    while (CLOSING.test(end.slice(-1))) end = end.slice(0, -1);
    return WHOLE_SENTENCE_END.test(end.slice(-1));
}

function lastNonEmptyLine(text: string) {
    const lines = text.split(/\r\n|\r|\n/u);
    for (let index = lines.length - 1; index >= 0; index--) {
        const line = lines[index]?.trim();
        if (line) return line;
    }
    return undefined;
}

/**
 * Whether a reader text ends before its article does.
 *
 * The rule is the measured one: the last non-empty line is at least
 * `MIN_CUT_TEXT_LAST_LINE_CHARACTERS` long and, past any trailing symbols, does
 * not end with closing punctuation. Closing punctuation is a sentence or clause
 * ender, optionally followed by closing quotes, brackets or Markdown emphasis,
 * or one of those closers itself. A cut exactly at the end of a sentence stays
 * undetectable; this function never guesses past its evidence.
 */
function isCutWebPageText(text: string): boolean {
    const line = lastNonEmptyLine(text);
    if (!line || line.length < MIN_CUT_TEXT_LAST_LINE_CHARACTERS) return false;
    const last = withoutTrailingSymbols(line).at(-1);
    if (!last) return false;
    if (CLOSING.test(last)) return false;
    return !SENTENCE_END.test(last);
}

/**
 * Completeness of a public web page reading: a detected cut or a reader-reported
 * text limit is `partial`, an uncut read of the page's own HTML is `complete`
 * because it is the publisher's representation, and an uncut Exa read is
 * `unknown` because Exa gives no evidence that its extraction is whole.
 */
export function webPageRepresentationCompleteness(
    text: string,
    reader: "direct" | "firecrawl" | "exa",
    textLimitReached = false,
): "complete" | "partial" | "unknown" {
    if (textLimitReached || isCutWebPageText(text)) return "partial";
    return reader === "exa" ? "unknown" : "complete";
}
