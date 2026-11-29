import { spawn } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

/**
 * Read the NUL-separated `git ls-files` inventory incrementally so a large
 * repository of excluded data files cannot exhaust a fixed command buffer.
 */
async function* streamGitPaths(root: string): AsyncGenerator<string> {
    const child = spawn(
        "git",
        ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
    );
    const exit = new Promise<number>((resolvePromise, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolvePromise(code ?? 1));
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
    });
    child.stdout.setEncoding("utf8");
    let buffer = "";
    for await (const chunk of child.stdout) {
        buffer += chunk;
        let index = buffer.indexOf("\0");
        while (index !== -1) {
            const path = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            if (path) yield path;
            index = buffer.indexOf("\0");
        }
    }
    if (buffer) yield buffer;
    const code = await exit;
    if (code !== 0)
        throw new Error(`git ls-files failed (${code}): ${stderr.trim()}`);
}

/** Git can still list an indexed path after its entry type changes in the working tree. */
function isRegularCheckoutFile(
    root: string,
    path: string,
    checkedDirectories: Set<string>,
): boolean {
    let directory = root;
    for (const segment of path.split("/").slice(0, -1)) {
        directory = join(directory, segment);
        if (checkedDirectories.has(directory)) continue;
        if (!lstatSync(directory).isDirectory()) return false;
        checkedDirectories.add(directory);
    }
    return lstatSync(join(root, path)).isFile();
}

/** Report every maintained JS/TS file over the inclusive ceiling. */
export async function findOversizedFiles(root: string): Promise<LineFinding[]> {
    const seen = new Set<string>();
    const paths: string[] = [];
    for await (const path of streamGitPaths(root)) {
        if (seen.has(path) || !isMaintained(path)) continue;
        seen.add(path);
        paths.push(path);
    }
    paths.sort();
    const checkedDirectories = new Set<string>();
    const findings: LineFinding[] = [];
    for (const path of paths) {
        let contents: Buffer;
        try {
            if (!isRegularCheckoutFile(root, path, checkedDirectories))
                continue;
            contents = readFileSync(join(root, path));
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === "ENOENT" || code === "ENOTDIR") continue;
            throw error;
        }
        const lines = countPhysicalLines(contents);
        if (lines > MAX_LINES) findings.push({ path, lines, limit: MAX_LINES });
    }
    return findings;
}

async function main() {
    const findings = await findOversizedFiles(process.cwd());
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

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    main().catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
}
