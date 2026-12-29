/**
 * Text of a page or a provider as it is shown on one line: control characters and blanks
 * become one space, and characters that show nothing or reorder their neighbours are
 * removed. The zero-width joiner and non-joiner stay: emoji and some scripts need them.
 */
export function visibleText(text: string): string {
    return text
        .replace(
            /[\p{Bidi_Control}\u200B\u2060\uFEFF\u{E0000}-\u{E007F}]/gu,
            "",
        )
        .replace(/[\s\p{Cc}]+/gu, " ");
}
