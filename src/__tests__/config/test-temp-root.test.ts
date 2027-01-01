import { spawnSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, inject, test } from "vitest";
import { checkTestTempRoots } from "../../../scripts/check-test-temp-roots.ts";
import {
    installTestTempRoot,
    pruneStaleTestTempRoots,
    TEST_TEMP_ROOT_PREFIX,
    teardownTestTempRoot,
    testTempRootPrefix,
} from "../setup/test-temp-root.ts";

test("the run owns one temp root and every worker resolves tmpdir() inside it", () => {
    expect(basename(tmpdir())).toMatch(new RegExp(`^${TEST_TEMP_ROOT_PREFIX}`));
    expect(tmpdir()).toBe(inject("testTempRoot"));
    expect(existsSync(tmpdir())).toBe(true);
    expect(process.env.TMPDIR).toBe(tmpdir());
    expect(process.env.TEMP).toBe(tmpdir());
    expect(process.env.TMP).toBe(tmpdir());
    const probe = mkdtempSync(join(tmpdir(), "temp-root-probe-"));
    expect(probe.startsWith(`${tmpdir()}/`)).toBe(true);
    rmSync(probe, { recursive: true, force: true });
});

test("the temp-root prefix follows the package name, scoped names included", () => {
    const manifest = JSON.parse(readFileSync("package.json", "utf8"));
    expect(TEST_TEMP_ROOT_PREFIX).toBe(testTempRootPrefix(manifest.name));
    const prefix = testTempRootPrefix("@org/renamed.app");
    expect(prefix).toBe("org-renamed.app-test-");
    const root = mkdtempSync(join(tmpdir(), prefix));
    expect(dirname(root)).toBe(tmpdir());
    rmSync(root, { recursive: true, force: true });
});

test("install and teardown move tmpdir() into a fresh root and remove it", () => {
    const runRoot = tmpdir();
    const root = installTestTempRoot();
    try {
        expect(basename(root)).toMatch(new RegExp(`^${TEST_TEMP_ROOT_PREFIX}`));
        expect(root).not.toBe(runRoot);
        expect(tmpdir()).toBe(root);
        expect(existsSync(join(root, "owner-pid"))).toBe(true);
    } finally {
        teardownTestTempRoot();
    }
    expect(existsSync(root)).toBe(false);
    expect(tmpdir()).toBe(runRoot);
    expect(process.env.TMPDIR).toBe(runRoot);
});

test("teardown fails when the owned root was deleted during the run", () => {
    const runRoot = tmpdir();
    const root = installTestTempRoot();
    rmSync(root, { recursive: true, force: true });
    expect(() => teardownTestTempRoot()).toThrow(/missing at teardown/);
    expect(tmpdir()).toBe(runRoot);
});

test("pruning removes only dead-owner roots of this mechanism", () => {
    const deadChild = spawnSync(process.execPath, ["-e", ""]);
    const deadPid = deadChild.pid;
    expect(deadPid).toBeTypeOf("number");
    const created: string[] = [];
    const makeRoot = (name: string, pid?: number) => {
        const root = mkdtempSync(join(tmpdir(), name));
        created.push(root);
        if (pid !== undefined)
            writeFileSync(join(root, "owner-pid"), `${pid}\n`);
        return root;
    };
    const stale = makeRoot(TEST_TEMP_ROOT_PREFIX, deadPid);
    const live = makeRoot(TEST_TEMP_ROOT_PREFIX, process.pid);
    const ownerless = makeRoot(TEST_TEMP_ROOT_PREFIX);
    const foreign = join(tmpdir(), "keep-me-foreign");
    mkdirSync(foreign, { recursive: true });
    created.push(foreign);
    try {
        expect(pruneStaleTestTempRoots(tmpdir())).toBeGreaterThanOrEqual(1);
        expect(existsSync(stale)).toBe(false);
        expect(existsSync(live)).toBe(true);
        expect(existsSync(ownerless)).toBe(true);
        expect(existsSync(foreign)).toBe(true);
    } finally {
        for (const root of created)
            rmSync(root, { recursive: true, force: true });
    }
});

/** Run the drift guard over a throwaway repository made of the given files. */
function scanFixture(files: Readonly<Record<string, string>>) {
    const fixture = mkdtempSync(join(tmpdir(), "temp-root-guard-fixture-"));
    try {
        for (const [path, text] of Object.entries(files)) {
            mkdirSync(join(fixture, dirname(path)), { recursive: true });
            writeFileSync(join(fixture, path), text);
        }
        return checkTestTempRoots(fixture);
    } finally {
        rmSync(fixture, { recursive: true, force: true });
    }
}

test("the drift guard flags literal, constructed, env-read and non-tmpdir mkdtemp bypasses, not tmpdir() use", () => {
    // Fixture text is built dynamically so this file does not itself trip the guard.
    const tmp = "tmp";
    const envName = "TMPDIR";
    const findings = scanFixture({
        "package.json": JSON.stringify({
            scripts: {
                "test:unit": `${envName}=/${tmp} vitest run`,
                "test:protocol": "node --test",
            },
        }),
        "src/__tests__/leak.ts": [
            'import { mkdtempSync } from "node:fs";',
            'import { join } from "node:path";',
            `export const a = mkdtempSync(join("/", "${tmp}", "leak-"));`,
            `export const b = mkdtempSync(\`/${tmp}/leak-\`);`,
            `export const c = process.env.${envName} ?? "x";`,
            `export const d = "/" + "${tmp}" + "/leak-";`,
            `export const e = "/${tmp}/leak-";`,
        ].join("\n"),
        "src/__tests__/fine.ts": [
            'import { mkdtempSync } from "node:fs";',
            'import { tmpdir } from "node:os";',
            'import { join } from "node:path";',
            'const base = join(tmpdir(), "x-");',
            "export const ok = mkdtempSync(base);",
            'export const ok2 = mkdtempSync(join(base, "y-"));',
            "let grown = base;",
            'grown = join(grown, "z-");',
            "export const ok3 = mkdtempSync(grown);",
            "const fixture = { root: base };",
            'export const ok4 = mkdtempSync(join(fixture.root, "w-"));',
            'function makeFixture() { const root = join(tmpdir(), "f-"); return { root }; }',
            "const made = makeFixture();",
            'export const ok5 = mkdtempSync(join(made.root, "v-"));',
        ].join("\n"),
        "src/__tests__/setup/test-temp-root.ts": `process.env.${envName} = "owned";`,
    });
    const rules = new Set(findings.map((finding) => finding.rule));
    expect(rules).toContain("literal-temp-path");
    expect(rules).toContain("constructed-temp-path");
    expect(rules).toContain("temp-env-access");
    expect(rules).toContain("mkdtemp-base-not-tmpdir");
    expect(rules).toContain("script-temp-env");
    expect(
        findings.filter((finding) => finding.path.endsWith("fine.ts")),
    ).toEqual([]);
    expect(
        findings.filter((finding) =>
            finding.path.endsWith("setup/test-temp-root.ts"),
        ),
    ).toEqual([]);
});

test("the drift guard derives a base only when every value its binding can hold in the file comes from tmpdir()", () => {
    const findings = scanFixture({
        "src/__tests__/shadow.ts": [
            'import { mkdtempSync } from "node:fs";',
            'import { tmpdir } from "node:os";',
            'import { join } from "node:path";',
            'import { shared } from "./elsewhere";',
            'function a() { const base = join(tmpdir(), "x-"); return mkdtempSync(base); }',
            "function b() { const base = process.cwd(); return mkdtempSync(base); }",
            'let moved = join(tmpdir(), "y-");',
            "moved = process.cwd();",
            "export const c = mkdtempSync(moved);",
            'function d(dir: string) { return mkdtempSync(join(dir, "z-")); }',
            'const dir = join(tmpdir(), "d-");',
            'const owned = { root: join(tmpdir(), "r-") };',
            'export const e = mkdtempSync(join(shared.root, "w-"));',
            "function foreign() { const root = process.cwd(); return { root }; }",
            "const other = foreign();",
            'export const g = mkdtempSync(join(other.root, "u-"));',
            'const box = { root: join(tmpdir(), "b-") };',
            "const alias = box;",
            "alias.root = process.cwd();",
            'export const h = mkdtempSync(join(box.root, "t-"));',
            'function inner() { const tmpdir = () => process.cwd(); return mkdtempSync(join(tmpdir(), "s-")); }',
            "export { a, b, d, dir, inner, owned };",
        ].join("\n"),
    });
    expect(
        findings
            .filter((finding) => finding.rule === "mkdtemp-base-not-tmpdir")
            .map((finding) => finding.line),
    ).toEqual([6, 9, 10, 13, 16, 20, 21]);
});
