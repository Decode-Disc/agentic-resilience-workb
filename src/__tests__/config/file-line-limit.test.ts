import { spawnSync } from "node:child_process";
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import {
    countPhysicalLines,
    findOversizedFiles,
    MAX_LINES,
} from "../../../scripts/check-file-lines.ts";

const root = process.cwd();

function write(path: string, contents: string) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
}

function lines(count: number, terminator = "\n") {
    return Array.from(
        { length: count },
        (_, index) => `const v${index} = ${index};`,
    ).join(terminator);
}

function fixture() {
    const directory = mkdtempSync(join(tmpdir(), "file-line-limit-"));
    spawnSync("git", ["init", "-q"], { cwd: directory });
    write(join(directory, ".gitignore"), "generated/\nignored.ts\n");
    return directory;
}

test("counts LF, CRLF and lone CR terminators plus an unterminated final line", () => {
    expect(countPhysicalLines(Buffer.from("a\nb\nc\n"))).toBe(3);
    expect(countPhysicalLines(Buffer.from("a\r\nb\r\nc\r\n"))).toBe(3);
    expect(countPhysicalLines(Buffer.from("a\rb\rc\r"))).toBe(3);
    expect(countPhysicalLines(Buffer.from("a\nb\nc"))).toBe(3);
    expect(countPhysicalLines(Buffer.from(""))).toBe(0);
    expect(countPhysicalLines(Buffer.from("\n"))).toBe(1);
    expect(
        countPhysicalLines(
            Buffer.from(`const x = 1;\n${"// note\n".repeat(2499)}`),
        ),
    ).toBe(2500);
});

test("reports only maintained JS/TS files over the inclusive ceiling", async () => {
    const directory = fixture();
    const external = mkdtempSync(join(tmpdir(), "file-line-external-"));
    try {
        write(join(external, "file.ts"), lines(3000));
        write(join(directory, "linked/file.ts"), lines(10));
        spawnSync("git", ["add", "linked/file.ts"], { cwd: directory });
        rmSync(join(directory, "linked"), { recursive: true, force: true });
        symlinkSync(external, join(directory, "linked"));
        write(join(directory, "at-limit.ts"), lines(MAX_LINES));
        write(join(directory, "over.mjs"), lines(MAX_LINES + 1));
        write(join(directory, "crlf.ts"), lines(MAX_LINES + 1, "\r\n"));
        write(join(directory, "lonecr.mjs"), lines(MAX_LINES + 1, "\r"));
        write(
            join(directory, "trailing-comments.ts"),
            `const x = 1;\n${"// trailing\n".repeat(MAX_LINES)}`,
        );
        write(join(directory, "src/__tests__/authored.test.ts"), lines(2600));
        // Only the exact generated route-tree path is excluded; siblings are maintained.
        write(join(directory, "src/routeTree.gen.ts"), lines(3000));
        write(join(directory, "src/routeTree.gen.tsx"), lines(3000));
        write(join(directory, "convex/_generated/api.ts"), lines(3000));
        write(join(directory, "archive/old.ts"), lines(3000));
        write(
            join(directory, ".agents/artifacts/task/snapshot.ts"),
            lines(3000),
        );
        write(
            join(directory, ".agents/skills/vercel-optimize/lib/x.mjs"),
            lines(3000),
        );
        write(join(directory, "generated/synthetic.ts"), lines(3000));
        write(join(directory, "ignored.ts"), lines(3000));
        write(join(directory, "data.json"), `${"x\n".repeat(3000)}`);
        write(join(directory, "tracked-over.ts"), lines(3000));
        write(join(directory, "tracked-edited.ts"), lines(10));
        write(join(directory, "tracked-and-deleted.ts"), lines(3000));
        spawnSync(
            "git",
            [
                "add",
                "tracked-over.ts",
                "tracked-edited.ts",
                "tracked-and-deleted.ts",
            ],
            { cwd: directory },
        );
        write(join(directory, "tracked-edited.ts"), lines(2600));
        rmSync(join(directory, "tracked-and-deleted.ts"));
        write(
            join(directory, ".agents/artifacts/task/link-target.ts"),
            lines(3000),
        );
        symlinkSync(
            join(directory, ".agents/artifacts/task/link-target.ts"),
            join(directory, "link.ts"),
        );

        const byPath = (a: { path: string }, b: { path: string }) =>
            a.path.localeCompare(b.path);
        expect([...(await findOversizedFiles(directory))].sort(byPath)).toEqual(
            [
                { path: "over.mjs", lines: 2501, limit: MAX_LINES },
                { path: "crlf.ts", lines: 2501, limit: MAX_LINES },
                { path: "lonecr.mjs", lines: 2501, limit: MAX_LINES },
                {
                    path: "src/__tests__/authored.test.ts",
                    lines: 2600,
                    limit: MAX_LINES,
                },
                {
                    path: "src/routeTree.gen.tsx",
                    lines: 3000,
                    limit: MAX_LINES,
                },
                { path: "tracked-edited.ts", lines: 2600, limit: MAX_LINES },
                { path: "tracked-over.ts", lines: 3000, limit: MAX_LINES },
                {
                    path: "trailing-comments.ts",
                    lines: 2501,
                    limit: MAX_LINES,
                },
            ].sort(byPath),
        );
    } finally {
        rmSync(directory, { recursive: true, force: true });
        rmSync(external, { recursive: true, force: true });
    }
});

test.each([
    ["file replaced by a directory", "moved.ts", "moved.ts/index.ts"],
    ["directory replaced by a file", "moved.ts/index.ts", "moved.ts"],
])("checks the actual source when a tracked %s", async (_case, previous, current) => {
    const directory = fixture();
    try {
        write(join(directory, previous), "export {};\n");
        const staged = spawnSync("git", ["add", "--", previous], {
            cwd: directory,
            encoding: "utf8",
        });
        expect(staged.status, staged.stderr).toBe(0);
        rmSync(join(directory, "moved.ts"), { recursive: true });
        write(join(directory, current), lines(2501));

        await expect(findOversizedFiles(directory)).resolves.toEqual([
            { path: current, lines: 2501, limit: 2500 },
        ]);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("a large excluded inventory does not overflow the path stream", async () => {
    const directory = fixture();
    try {
        for (let index = 0; index < 1400; index += 1)
            write(
                join(directory, "data", `${"d".repeat(180)}-${index}.json`),
                "{}\n",
            );
        await expect(findOversizedFiles(directory)).resolves.toEqual([]);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("lint command rejects 2,501 lines and accepts 2,500 with path and count", () => {
    for (const [count, expectedStatus] of [
        [MAX_LINES, 0],
        [MAX_LINES + 1, 1],
    ] as const) {
        const directory = fixture();
        try {
            const file = join(directory, "sample.ts");
            write(file, lines(count));
            const script = `node --experimental-strip-types ${join(root, "scripts/check-file-lines.ts")}`;
            write(
                join(directory, "package.json"),
                `${JSON.stringify({ scripts: { lint: script } }, null, 2)}\n`,
            );
            for (const command of [
                spawnSync(
                    process.execPath,
                    [
                        "--experimental-strip-types",
                        join(root, "scripts/check-file-lines.ts"),
                    ],
                    {
                        cwd: directory,
                        encoding: "utf8",
                    },
                ),
                spawnSync("pnpm", ["lint"], {
                    cwd: directory,
                    encoding: "utf8",
                }),
            ]) {
                expect(command.error).toBeUndefined();
                expect(command.status).toBe(expectedStatus);
                const output = `${command.stdout}${command.stderr}`;
                if (expectedStatus === 1) {
                    expect(output).toContain("sample.ts");
                    expect(output).toContain(String(count));
                    expect(output).toContain(String(MAX_LINES));
                } else {
                    expect(output).toContain("File line limit passed.");
                }
            }
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    }
});

test("repository lint and CI call the line gate", () => {
    const manifest = JSON.parse(
        readFileSync(join(root, "package.json"), "utf8"),
    ) as { scripts: { lint: string } };
    expect(manifest.scripts.lint).toContain("scripts/check-file-lines.ts");
    const workflow = readFileSync(
        join(root, ".github/workflows/quality.yml"),
        "utf8",
    );
    expect(workflow).toContain("pnpm check");
});
