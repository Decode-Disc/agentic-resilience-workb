// @vitest-environment node

import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeReplayReading } from "@evaluations/qualification/replay-reading";
import { afterEach, beforeEach, expect, test } from "vitest";

let root: string;

function reply(reasoning: string, statement: string) {
    const frame = (delta: unknown) =>
        `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`;
    const call = (fn: unknown) =>
        frame({ tool_calls: [{ index: 0, function: fn }] });
    return `${frame({ reasoning })}${call({ name: "submit", arguments: '{"statement":' })}${call({ arguments: `${JSON.stringify(statement)}}` })}data: [DONE]\n\n`;
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "replay-reading-"));
    mkdirSync(join(root, "replay"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("writeReplayReading extracts model inputs, shortest and longest complete replies, and a neutral brief", () => {
    const replies = ["short", "x".repeat(200), "x".repeat(90)].map(
        (reasoning, sample) => {
            const path = join(root, `${sample}.sse`);
            writeFileSync(path, reply(reasoning, `statement ${sample}`));
            return path;
        },
    );
    const replayRoot = join(root, "replay");
    writeReplayReading({
        replayRoot,
        request: {
            messages: [
                { role: "system", content: "Never leave a fact out." },
                ...Array.from({ length: 6 }, (_, index) => ({
                    role: "tool",
                    content: `result ${index}`,
                })),
                { role: "user", content: "Submit now, in this turn." },
            ],
            tools: [{ function: { name: "submit", description: "1–15" } }],
        },
        variants: [
            { id: "original", edits: [], replies },
            { id: "sized", edits: [{ with: "about 40 words" }], replies: [] },
        ],
    });

    const reading = join(replayRoot, "reading");
    const given = readFileSync(join(reading, "given-to-the-model.txt"), "utf8");
    for (const text of [
        "Never leave a fact out.",
        "Submit now, in this turn.",
        "1–15",
        "about 40 words",
    ])
        expect(given).toContain(text);

    const shortest = readFileSync(
        join(reading, "original-shortest.txt"),
        "utf8",
    );
    const longest = readFileSync(join(reading, "original-longest.txt"), "utf8");
    expect(shortest).toContain("short");
    expect(shortest).toContain("statement 0");
    expect(longest).toContain("x".repeat(200));

    const brief = readFileSync(join(reading, "brief.md"), "utf8");
    expect(brief).toContain(join(reading, "given-to-the-model.txt"));
    expect(brief).toContain(join(reading, "original-shortest.txt"));
    expect(brief).toContain(join(reading, "original-longest.txt"));
    expect(brief).toContain(join(reading, "full-request.json"));
    expect(existsSync(join(reading, "full-request.json"))).toBe(true);
});
