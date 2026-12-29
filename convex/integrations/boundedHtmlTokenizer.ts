import {
    HTML_TOKENIZER_PART_LENGTH,
    MAX_HTML_TAG_ATTRIBUTES,
} from "@convex/resourcePolicy";
import { Tokenizer, TokenizerMode } from "parse5";

/**
 * `parse5`'s tokenizer with two bounds. It stops at the first tag with more than
 * `MAX_HTML_TAG_ATTRIBUTES` attributes, because it compares each new attribute with all
 * previous ones of the tag: the text before that tag is handed on; the tag and what follows
 * it are not. It reads the page in parts and flattens the text still being built after each
 * one, so that a token as long as the page fits in memory.
 */
export class BoundedTokenizer extends Tokenizer {
    private overBound = false;
    /** Only receives what `flattenOpenText` reads, so that the read cannot be optimized away. */
    protected lastReadCodeUnit = 0;

    /** Reads the page part by part. False: a tag over the bound stopped it before the end. */
    readWithinBound(html: string): boolean {
        let end = 0;
        do {
            const start = end;
            end += HTML_TOKENIZER_PART_LENGTH;
            this.write(html.slice(start, end), end >= html.length);
            this.flattenOpenText();
        } while (!this.overBound && end < html.length);
        // Hands on the pending text; the tag itself is never emitted.
        if (this.overBound && this.currentToken)
            this.prepareToken(this.currentToken);
        return !this.overBound;
    }

    protected override _leaveAttrName(): void {
        super._leaveAttrName();
        const token = this.currentToken;
        if (
            token &&
            "attrs" in token &&
            token.attrs.length > MAX_HTML_TAG_ATTRIBUTES
        ) {
            this.overBound = true;
            this.pause();
        }
    }

    protected override emitCurrentTagToken(): void {
        if (!this.overBound) super.emitCurrentTagToken();
    }

    /**
     * Required for memory, although it changes no value. `parse5` appends to its strings one
     * character at a time, and V8 keeps every piece as a separate object until a character
     * of the string is read: without this read, one 16 MiB attribute, comment or text run
     * holds over 1 GiB. Every string of the open token is read, those of its already
     * complete attributes included, since the token retains them until it ends.
     */
    private flattenOpenText(): void {
        const token = this.currentToken;
        for (const holder of [
            this.currentCharacterToken,
            this.currentAttr,
            token,
            ...(token && "attrs" in token ? token.attrs : []),
        ]) {
            for (const value of Object.values(holder ?? {})) {
                if (typeof value === "string")
                    this.lastReadCodeUnit = value.charCodeAt(0);
            }
        }
    }
}

/** Elements whose content is text. The tokenizer alone does not know it: the tree builder normally tells it. */
export const textContentStates = new Map([
    ["script", TokenizerMode.SCRIPT_DATA],
    ["style", TokenizerMode.RAWTEXT],
    ["iframe", TokenizerMode.RAWTEXT],
    ["noembed", TokenizerMode.RAWTEXT],
    ["noframes", TokenizerMode.RAWTEXT],
    ["xmp", TokenizerMode.RAWTEXT],
    ["textarea", TokenizerMode.RCDATA],
    ["title", TokenizerMode.RCDATA],
]);
