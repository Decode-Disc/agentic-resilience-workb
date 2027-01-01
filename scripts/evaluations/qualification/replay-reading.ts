import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type ReplayReading = {
    replayRoot: string;
    request: Record<string, unknown>;
    variants: { id: string; edits: unknown[]; replies: string[] }[];
};

/** Trailing messages shown with the instructions: they hold the request the model was answering. */
const CLOSING_MESSAGES = 4;

const readerBrief = (directory: string, required: string[]) =>
    `# Read what a model was given and how it answered

This is a read-only diagnosis. Nobody has told you what result to expect, and you should not look for one.

Read every line of these files from start to finish:

${required.map((path) => `- ${path}`).join("\n")}

${join(directory, "full-request.json")} holds the complete request. Open the messages a reply relies on when the files above do not show them.

Then report, quoting the model and its input word for word with the file and line:

1. What the model was asked to do, and which instructions, tool descriptions and limits bear on what it wrote.
2. For each reply, what the model decided to write, group, leave out or change, and the reason it gave.
3. For each of those reasons, the input text that makes it rational, or that you found none.
4. Instructions that contradict each other, that the model hesitated over, or that it understood differently from their wording.
5. Statements in the replies that the input does not support, and useful information the model saw and left out without giving a reason.
6. What these files cannot establish. They hold the shortest and the longest reply of each variant, which shows no frequency.

Keep what you observed apart from what you infer. Do not recommend a correction.
`;

const pretty = (value: unknown) =>
    typeof value === "string" ? value : JSON.stringify(value, null, 1);

/** Filing tables arrive as thousands of lines holding only a cell border; full-request.json keeps them. */
const withoutEmptyTableLines = (text: string) =>
    text.replace(/\n(?:[ \t|\\]*\n)+/g, "\n");

function givenToTheModel({ request, variants }: ReplayReading) {
    const messages = (request.messages ?? []) as { role?: string }[];
    const closing = Math.max(1, messages.length - CLOSING_MESSAGES);
    const shown = (message: unknown, index: number) =>
        `===== MESSAGE ${index} =====\n${withoutEmptyTableLines(pretty(message).replaceAll("\\n", "\n"))}`;
    return [
        shown(messages[0], 0),
        `===== MESSAGES 1 TO ${closing - 1}: read them in full-request.json when a reply relies on them =====`,
        ...messages
            .slice(closing)
            .map((message, index) => shown(message, closing + index)),
        `===== TOOLS =====\n${pretty(request.tools)}`,
        ...variants.map(
            ({ id, edits }) =>
                `===== WHAT VARIANT ${id} CHANGES =====\n${pretty(edits)}`,
        ),
    ].join("\n\n");
}

function completeReply(path: string) {
    let reasoning = "";
    let text = "";
    const calls: { name: string; input: string }[] = [];
    for (const line of readFileSync(path, "utf8").split("\n")) {
        if (!line.startsWith("data: {")) continue;
        let frame: { choices?: { delta?: Record<string, unknown> }[] };
        try {
            frame = JSON.parse(line.slice(6));
        } catch {
            continue;
        }
        for (const { delta } of frame.choices ?? []) {
            reasoning += delta?.reasoning ?? delta?.reasoning_content ?? "";
            text += delta?.content ?? "";
            for (const part of (delta?.tool_calls ?? []) as {
                index: number;
                function?: { name?: string; arguments?: string };
            }[]) {
                calls[part.index] ??= { name: "", input: "" };
                const call = calls[part.index] as (typeof calls)[number];
                call.name += part.function?.name ?? "";
                call.input += part.function?.arguments ?? "";
            }
        }
    }
    const shown = calls.filter(Boolean).map(({ name, input }) => {
        try {
            return `===== CALL ${name} =====\n${pretty(JSON.parse(input))}`;
        } catch {
            return `===== CALL ${name} (invalid JSON) =====\n${input}`;
        }
    });
    return [
        `===== REASONING =====\n${reasoning || "(none retained: its motives are unknown)"}`,
        `===== TEXT =====\n${text}`,
        ...shown,
    ].join("\n\n");
}

/** The two extremes of a variant: a conclusion that holds for both is not drawn from one convenient reply. */
function shortestAndLongest(replies: string[]) {
    const sized = replies
        .map((path) => ({ path, text: completeReply(path) }))
        .sort((a, b) => a.text.length - b.text.length);
    return [...new Set([sized[0], sized.at(-1)])].filter(
        (r) => r !== undefined,
    );
}

/** Writes a harness-agnostic reading pack beside a finished replay so any reader can inspect inputs and full replies. */
export function writeReplayReading(reading: ReplayReading) {
    const directory = join(reading.replayRoot, "reading");
    if (
        existsSync(join(directory, "brief.md")) ||
        reading.variants.every(({ replies }) => !replies.length)
    )
        return;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const write = (name: string, content: string) => {
        const path = join(directory, name);
        writeFileSync(path, content, { mode: 0o600 });
        return path;
    };
    write("full-request.json", pretty(reading.request));
    const required = [
        write("given-to-the-model.txt", givenToTheModel(reading)),
    ];
    for (const { id, replies } of reading.variants)
        for (const [index, { path, text }] of shortestAndLongest(
            replies,
        ).entries())
            required.push(
                write(
                    `${id}-${index === 0 ? "shortest" : "longest"}.txt`,
                    `${path}\n\n${text}`,
                ),
            );
    write("brief.md", readerBrief(directory, required));
}
