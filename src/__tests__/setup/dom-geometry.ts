/**
 * jsdom has no layout, so `Range` lacks geometry. Lexical reads the caret rectangle after every
 * selection update; zero-size answers let rich-text editors run without pretending to lay out.
 */
if (typeof Range !== "undefined" && !Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    Range.prototype.getClientRects = () =>
        document.createElement("span").getClientRects();
}
