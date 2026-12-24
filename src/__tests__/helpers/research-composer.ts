import { act, fireEvent, screen } from "@testing-library/react";
import {
    $getRoot,
    $isTextNode,
    CONTROLLED_TEXT_INSERTION_COMMAND,
    type LexicalEditor,
} from "lexical";

/** The Start question editor (a Lexical contenteditable). */
export function researchRequest() {
    return screen.getByRole("textbox", { name: /Research request/i });
}

function editorOf(element: HTMLElement) {
    const editor = (
        element as HTMLElement & { __lexicalEditor?: LexicalEditor }
    ).__lexicalEditor;
    if (!editor)
        throw new Error("The research request is not a Lexical editor");
    return editor;
}

/** Types at the end of the question, as Lexical receives text input; jsdom cannot drive contenteditable natively. */
export async function typeInResearchRequest(text: string) {
    const element = researchRequest();
    const editor = editorOf(element);
    await act(async () => {
        element.focus();
        editor.update(() => $getRoot().selectEnd(), { discrete: true });
        for (const character of text)
            editor.dispatchCommand(
                CONTROLLED_TEXT_INSERTION_COMMAND,
                character,
            );
    });
}

/** Removes the question's last character; jsdom cannot drive a native deletion inside plain text. */
export async function removeLastResearchRequestCharacter() {
    const editor = editorOf(researchRequest());
    await act(async () => {
        editor.update(
            () => {
                const last = $getRoot().getLastDescendant();
                if (!$isTextNode(last))
                    throw new Error("The question does not end with text");
                last.setTextContent(last.getTextContent().slice(0, -1));
            },
            { discrete: true },
        );
    });
}

/** Presses a key with the caret at the end of the question. */
export async function pressKeyInResearchRequest(key: string) {
    const element = researchRequest();
    const editor = editorOf(element);
    await act(async () => {
        editor.update(() => $getRoot().selectEnd(), { discrete: true });
        fireEvent.keyDown(element, { key, code: key });
    });
}

/** Presses Backspace at the end of the question. */
export function pressBackspaceInResearchRequest() {
    return pressKeyInResearchRequest("Backspace");
}

/** Inserts text at the end of the question in one step, for content too long to type character by character. */
export async function insertInResearchRequest(text: string) {
    const element = researchRequest();
    const editor = editorOf(element);
    await act(async () => {
        element.focus();
        editor.update(() => $getRoot().selectEnd(), { discrete: true });
        editor.dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, text);
    });
}
