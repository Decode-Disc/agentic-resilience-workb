/**
 * Where a passage writes a producer's name. Accepting a stated producer and
 * showing the analyst where it is named share this one equivalence: canonical
 * form, case, whitespace runs and the typographic form of an apostrophe are
 * ignored, and a name inside a longer word is not the name. Markdown marks
 * between words and an optional comma before a legal form are also ignored;
 * any other comma stays significant. A PDF's stated title is found the same way.
 */

// Scripts written without spaces have no word boundary, so only these edges need one.
const BOUNDED_CHARACTER = "[\\p{Script=Latin}\\p{N}]";
const WORD_SEPARATOR = "[\\s*_|#]+";
const LEGAL_FORMS = new Set([
    "inc",
    "incorporated",
    "llc",
    "l.l.c",
    "ltd",
    "limited",
    "corp",
    "corporation",
    "co",
    "company",
    "lp",
    "l.p",
    "llp",
    "plc",
]);

const isLegalForm = (word: string) => LEGAL_FORMS.has(word.replace(/\.$/, ""));

/** Folds character by character so that positions stay those of the text. */
const folded = (value: string) =>
    Array.from(value, (character) => {
        if (character === "\u2019" || character === "\u2018") return "'";
        const lower = character.toLowerCase();
        return lower.length === character.length ? lower : character;
    }).join("");

/** Words of one stated name, with a comma and final dot of a legal form left optional. */
function phraseWords(phrase: string): string[] {
    const words = folded(phrase.normalize("NFC"))
        .split(new RegExp(WORD_SEPARATOR, "u"))
        .filter(Boolean);
    return words.map((word, index) => {
        const withoutComma =
            word.endsWith(",") && isLegalForm(words[index + 1] ?? "")
                ? word.slice(0, -1)
                : word;
        return isLegalForm(withoutComma) && withoutComma.endsWith(".")
            ? withoutComma.slice(0, -1)
            : withoutComma;
    });
}

/** Start and end of each occurrence of one name, as positions in folded text. */
function singleNameRanges(text: string, words: string[]): [number, number][] {
    if (words.length === 0) return [];
    const characters = [...words.join(" ")];
    const bounded = (character: string | undefined) =>
        new RegExp(BOUNDED_CHARACTER, "u").test(character ?? "");
    const before = bounded(characters[0]) ? `(?<!${BOUNDED_CHARACTER})` : "";
    const after = bounded(characters.at(-1)) ? `(?!${BOUNDED_CHARACTER})` : "";
    const literal = words
        .map((word, index) => {
            const separator =
                index === 0
                    ? ""
                    : isLegalForm(word)
                      ? `(?=[\\s*_|#,])[\\s*_|#]*(?:,[\\s*_|#]*)?`
                      : WORD_SEPARATOR;
            return (
                separator +
                word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
                (isLegalForm(word) ? "\\.?" : "")
            );
        })
        .join("");
    return Array.from(
        text.matchAll(new RegExp(`${before}${literal}${after}`, "gu")),
        (match) => [match.index, match.index + match[0].length],
    );
}

/** Whether a text writes a phrase as whole words, under the same equivalence. */
export function writesPhrase(text: string, phrase: string): boolean {
    const words = phraseWords(phrase);
    return words.length > 0 && singleNameRanges(folded(text), words).length > 0;
}

/** The producers one stated name holds: several joint ones are separated by `;`. */
export function producerNames(name: string): string[] {
    return name
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean);
}

/** Start and end of each occurrence of every stated name the text writes, in text order. */
export function producerNameRanges(
    passage: string,
    name: string,
): [number, number][] {
    const text = folded(passage.normalize("NFC"));
    const ranges: [number, number][] = [];
    for (const producer of producerNames(name.normalize("NFC")))
        ranges.push(...singleNameRanges(text, phraseWords(producer)));
    ranges.sort(
        ([startA, endA], [startB, endB]) => startA - startB || endB - endA,
    );
    const kept: [number, number][] = [];
    for (const range of ranges) {
        const previous = kept.at(-1);
        if (previous && range[0] < previous[1]) continue;
        kept.push(range);
    }
    return kept;
}

/** Which of the stated names a text does not write, in the stated form. */
export function missingProducerNames(passage: string, name: string): string[] {
    const text = folded(passage.normalize("NFC"));
    return producerNames(name).filter(
        (producer) =>
            singleNameRanges(text, phraseWords(producer.normalize("NFC")))
                .length === 0,
    );
}
