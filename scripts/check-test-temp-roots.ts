import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type TempRootBypassFinding = {
    path: string;
    line: number;
    rule: string;
    message: string;
};

const SCANNED_DIRECTORIES = ["src/__tests__", "e2e"];
const SOURCE_EXTENSIONS = new Set([
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".mts",
    ".cts",
]);
/** The single module allowed to repoint the temp environment variables. */
const MECHANISM_OWNER = "src/__tests__/setup/test-temp-root.ts";
const TEMP_PATH_LITERAL = /["'`]\/(?:tmp|var\/tmp)(?:\/|["'`])/;
const TEMP_ENV_ASSIGNMENT = /\bprocess\.env\.(?:TMPDIR|TEMP|TMP)\s*=(?!=)/;
const SCRIPT_TEMP_ENV = /(?:^|\s)(?:TMPDIR|TEMP|TMP)=/;

/**
 * Flag the realistic ways test code bypasses the per-run temporary root:
 * a literal system-temp path, or a direct assignment of the temp
 * environment variables. The mechanism owner is exempt from the assignment
 * rule only; it cites `tmpdir()` like every other test file. Constructed
 * paths such as `join("/", "tmp")` are a known blind spot of this
 * literal-based check.
 */
export function findTempRootBypasses(
    entries: ReadonlyArray<{ path: string; contents: string }>,
): readonly TempRootBypassFinding[] {
    const findings: TempRootBypassFinding[] = [];
    for (const { path, contents } of entries) {
        const lines = contents.split("\n");
        lines.forEach((text, index) => {
            if (TEMP_PATH_LITERAL.test(text))
                findings.push({
                    path,
                    line: index + 1,
                    rule: "literal-temp-path",
                    message:
                        "Test code must create temporary files under tmpdir(), which the test run owns and removes; a literal system temp path bypasses the per-run root",
                });
            if (path !== MECHANISM_OWNER && TEMP_ENV_ASSIGNMENT.test(text))
                findings.push({
                    path,
                    line: index + 1,
                    rule: "temp-env-assignment",
                    message:
                        "Test code must not repoint TMPDIR/TEMP/TMP; src/__tests__/setup/test-temp-root.ts owns the per-run root",
                });
        });
    }
    return findings;
}

/** Flag test scripts that force the temp environment back to a shared directory. */
export function findPackageScriptBypasses(
    scripts: Readonly<Record<string, string>>,
): readonly TempRootBypassFinding[] {
    const findings: TempRootBypassFinding[] = [];
    for (const [name, command] of Object.entries(scripts)) {
        if (!name.startsWith("test") || !SCRIPT_TEMP_ENV.test(command))
            continue;
        findings.push({
            path: "package.json",
            line: 1,
            rule: "script-temp-env",
            message: `Script "${name}" forces TMPDIR/TEMP/TMP; the per-run root owned by the test global setup must decide the temp directory`,
        });
    }
    return findings;
}

function collectTestFiles(
    root: string,
): Array<{ path: string; contents: string }> {
    const entries: Array<{ path: string; contents: string }> = [];
    const walk = (directory: string) => {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            if (entry.name === "node_modules") continue;
            const path = join(directory, entry.name);
            if (entry.isDirectory()) walk(path);
            else if (
                SOURCE_EXTENSIONS.has(path.slice(path.lastIndexOf("."))) &&
                statSync(path).isFile()
            )
                entries.push({
                    path: relative(root, path).replaceAll("\\", "/"),
                    contents: readFileSync(path, "utf8"),
                });
        }
    };
    for (const directory of SCANNED_DIRECTORIES) {
        const absolute = join(root, directory);
        if (existsSync(absolute)) walk(absolute);
    }
    return entries;
}

/** Scan test trees and test scripts for per-run temp-root bypasses under `root`. */
export function checkTestTempRoots(
    root: string,
): readonly TempRootBypassFinding[] {
    const findings = [...findTempRootBypasses(collectTestFiles(root))];
    const manifestPath = join(root, "package.json");
    if (existsSync(manifestPath)) {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
            scripts?: Record<string, string>;
        };
        findings.push(...findPackageScriptBypasses(manifest.scripts ?? {}));
    }
    return findings;
}

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    const findings = checkTestTempRoots(process.cwd());
    for (const finding of findings)
        console.error(
            `${finding.path}:${finding.line} [${finding.rule}] ${finding.message}`,
        );
    if (findings.length) {
        console.error(
            `${findings.length} test temp-root bypass(es) found. Create temporary files only under tmpdir().`,
        );
        process.exitCode = 1;
    } else console.log("Test temp-root checks passed.");
}
