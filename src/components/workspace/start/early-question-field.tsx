import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { useHydrated } from "@tanstack/react-router";
import { $getRoot, $isElementNode, type LexicalEditor } from "lexical";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./research-composer.module.css";

/** Where the analyst was in the early field when the editor took over. */
type Caret = { text: string; start: number; end: number };

/**
 * The server renders a native textarea, which keeps what is typed into it while
 * the page loads; React would discard the whole page over text typed into the
 * editor's own element. Once interactive, its text goes to the composer and
 * `caret` carries the focus and selection for the editor to resume.
 */
export function useEarlyQuestionField(onText: (text: string) => void) {
    const fieldRef = useRef<HTMLTextAreaElement>(null);
    const [editorReady, setEditorReady] = useState(useHydrated());
    const [caret, setCaret] = useState<Caret | null>(null);
    const textHandler = useRef(onText);
    textHandler.current = onText;
    // Reads and swaps before the next paint, so no keystroke falls in between.
    useLayoutEffect(() => {
        const field = fieldRef.current;
        if (!field) return;
        const text = field.value;
        if (document.activeElement === field)
            setCaret({
                text,
                start: field.selectionStart,
                end: field.selectionEnd,
            });
        if (text) textHandler.current(text);
        setEditorReady(true);
    }, []);
    return { fieldRef, editorReady, caret };
}

/** Gives the editor the focus and selection held by the early field, once it shows the same text. */
export function ResumeCaret({ caret }: { caret: Caret | null }) {
    const [editor] = useLexicalComposerContext();
    useEffect(() => {
        if (!caret) return;
        let stop: (() => void) | undefined;
        const resume = () => {
            if (editorText(editor) !== caret.text) return false;
            editor.getRootElement()?.focus({ preventScroll: true });
            editor.update(() => $selectRange(caret.start, caret.end));
            return true;
        };
        if (!resume())
            stop = editor.registerUpdateListener(() => {
                if (resume()) stop?.();
            });
        return () => stop?.();
    }, [editor, caret]);
    return null;
}

/** One paragraph per line, as the composer's runtime sync writes plain text. */
function editorText(editor: LexicalEditor) {
    return editor.getEditorState().read(() =>
        $getRoot()
            .getChildren()
            .map((paragraph) => paragraph.getTextContent())
            .join("\n"),
    );
}

function $selectRange(start: number, end: number) {
    const point = (offset: number) => {
        let remaining = offset;
        for (const paragraph of $getRoot().getChildren()) {
            if (!$isElementNode(paragraph)) continue;
            const length = paragraph.getTextContent().length;
            if (remaining <= length)
                return { node: paragraph.getFirstChild(), remaining };
            remaining -= length + 1;
        }
        return null;
    };
    const selection = $getRoot().selectEnd();
    for (const [target, offset] of [
        [selection.anchor, start],
        [selection.focus, end],
    ] as const) {
        const found = point(offset);
        if (!found?.node) continue;
        target.set(found.node.getKey(), found.remaining, "text");
    }
}

/** Stands in for the editor until the page is interactive, with the same geometry. */
export function EarlyQuestionField({
    fieldRef,
    placeholder,
    defaultValue,
}: {
    fieldRef: React.RefObject<HTMLTextAreaElement | null>;
    placeholder: string;
    defaultValue: string;
}) {
    return (
        <div className={styles.editor}>
            <textarea
                ref={fieldRef}
                className={styles.earlyInput}
                aria-label="Research request"
                placeholder={placeholder}
                defaultValue={defaultValue}
            />
        </div>
    );
}
