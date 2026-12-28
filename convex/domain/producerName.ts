/**
 * Where a passage writes a producer's name. Accepting a stated producer and
 * showing the analyst where it is named share this one equivalence: canonical
 * form, case, whitespace runs and the typographic form of an apostrophe are
 * ignored, and a name inside a longer word is not the name.
 */

// Scripts written without spaces have no word boundary, so only these edges need one.
const BOUNDED_CHARACTER = "[\\p{Script=Latin}\\p{N}]";

/** Folds character by character so that positions stay those of the text. */
const folded = (value: string) =>
    Array.from(value, (character) => {
        if (character === "\u2019" || character === "\u2018") return "'";
        const lower = character.toLowerCase();
        return lower.length === character.length ? lower : character;
    }).join("");

/** Start and end of each occurrence, as positions in `passage.normalize("NFC")`. */
export function producerNameRanges(
    passage: string,
    name: string,
): [number, number][] {
    const words = folded(name.normalize("NFC")).split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    const characters = [...words.join(" ")];
    const bounded = (character: string | undefined) =>
        new RegExp(BOUNDED_CHARACTER, "u").test(character ?? "");
    const before = bounded(characters[0]) ? `(?<!${BOUNDED_CHARACTER})` : "";
    const after = bounded(characters.at(-1)) ? `(?!${BOUNDED_CHARACTER})` : "";
    const literal = words
        .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("\\s+");
    return Array.from(
        folded(passage.normalize("NFC")).matchAll(
            new RegExp(`${before}${literal}${after}`, "gu"),
        ),
        (match) => [match.index, match.index + match[0].length],
    );
}
