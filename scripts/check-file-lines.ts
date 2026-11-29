import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GIT_INVENTORY_MAX_BUFFER_BYTES } from "../convex/resourcePolicy.ts";

/** The inclusive ceiling: 2,500 lines pass, 2,501 fail. */
export const MAX_LINES = 2500;

const EXTENSIONS = new Set([
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
]);

/**
 * Generated output, vendored skill implementations, frozen workflow evidence
 * and archives are not maintained code. The checker owns these exclusions so
 * there is a single source of truth for both the local and CI lint runs.
 */
const EXCLUDED_DIRECTORIES = [
    "convex/_generated/",
    "archive/",
    ".agents/artifacts/",
    ".agents/skills/ai-elements/",
    ".agents/skills/impeccable/",
    ".agents/skills/openrouter-models/",
    ".agents/skills/vercel-optimize/",
];
const EXCLUDED_FILES = new Set(["src/routeTree.gen.ts"]);

export type LineFinding = {
    path: string;
    lines: number;
    limit: number;
};

/**
 * Count physical lines without parsing source: LF, CRLF and lone CR are one
 * terminator each, and a nonempty final line without a terminator counts.
 * Blank lines, comments and trailing comments are counted like any other line.
 */
export function countPhysicalLines(contents: Buffer | Uint8Array): number {
    let lines = 0;
    let lastWasTerminator = false;
    for (let index = 0; index < contents.length; index += 1) {
        const byte = contents[index];
        if (byte === 0x0d) {
            lines += 1;
            lastWasTerminator = true;
            if (contents[index + 1] === 0x0a) index += 1;
        } else if (byte === 0x0a) {
            lines += 1;
            lastWasTerminator = true;
        } else lastWasTerminator = false;
    }
    if (contents.length > 0 && !lastWasTerminator) lines += 1;
    return lines;
}

function isMaintained(path: string): boolean {
    if (!EXTENSIONS.has(path.slice(path.lastIndexOf(".")))) return false;
    if (EXCLUDED_FILES.has(path)) return false;
    if (EXCLUDED_DIRECTORIES.some((prefix) => path.startsWith(prefix)))
        return false;
    return true;
}

/** List candidate paths from the checkout used by the linter, NUL separated. */
export function gitPaths(root: string): string[] {
    const output = execFileSync(
        "git",
        ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        {
            cwd: root,
            encoding: "utf8",
            maxBuffer: GIT_INVENTORY_MAX_BUFFER_BYTES,
        },
    );
    return [...new Set(output.split("\0").filter(Boolean))].sort();
}

/** Report every maintained JS/TS file over the inclusive ceiling. */
export function findOversizedFiles(root: string): LineFinding[] {
    const findings: LineFinding[] = [];
    for (const path of gitPaths(root)) {
        if (!isMaintained(path)) continue;
        const absolute = join(root, path);
        let stat: Stats;
        try {
            stat = lstatSync(absolute);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
            throw error;
        }
        if (stat.isSymbolicLink() || !stat.isFile()) continue;
        let contents: Buffer;
        try {
            contents = readFileSync(absolute);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
            throw error;
        }
        const lines = countPhysicalLines(contents);
        if (lines > MAX_LINES) findings.push({ path, lines, limit: MAX_LINES });
    }
    return findings.sort((a, b) => a.path.localeCompare(b.path));
}

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    const findings = findOversizedFiles(process.cwd());
    for (const finding of findings)
        console.error(
            `${finding.path}: ${finding.lines} lines (limit ${finding.limit})`,
        );
    if (findings.length) {
        console.error(
            `${findings.length} maintained code file(s) exceed the line limit.`,
        );
        process.exitCode = 1;
    } else console.log("File line limit passed.");
}
