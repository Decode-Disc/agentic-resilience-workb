/** The same reference as a model may copy it: identical content, spaced between keys and values. */
export function respaced(reference: string) {
    return JSON.stringify(JSON.parse(reference), null, 1).replace(
        /\n\s*/gu,
        " ",
    );
}
