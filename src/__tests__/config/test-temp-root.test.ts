import { spawnSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, inject, test } from "vitest";
import {
    findPackageScriptBypasses,
    findTempRootBypasses,
} from "../../../scripts/check-test-temp-roots.ts";
import {
    installTestTempRoot,
    pruneStaleTestTempRoots,
    TEST_TEMP_ROOT_PREFIX,
    teardownTestTempRoot,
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

test("the drift guard flags literal temp paths and forced temp env, not tmpdir() use", () => {
    // Built dynamically so this fixture does not itself trip the guard.
    const literalPath = `/${"tmp"}/leak-`;
    const assignment = `process.env.${"TMPDIR"} = "${literalPath}"`;
    const findings = findTempRootBypasses([
        { path: "src/__tests__/leak.test.ts", contents: assignment },
        {
            path: "src/__tests__/fine.test.ts",
            contents: 'const d = mkdtempSync(join(tmpdir(), "fine-"));',
        },
        {
            path: "src/__tests__/setup/test-temp-root.ts",
            contents: assignment.replace(literalPath, "root"),
        },
    ]);
    expect(findings.map((finding) => finding.rule)).toEqual([
        "literal-temp-path",
        "temp-env-assignment",
    ]);
    expect(
        findings.every(
            (finding) => finding.path === "src/__tests__/leak.test.ts",
        ),
    ).toBe(true);
    expect(
        findPackageScriptBypasses({
            "test:unit": `TMPDIR=${literalPath} vitest run`,
            "test:protocol": "node --test",
        }).map((finding) => finding.message),
    ).toEqual([expect.stringContaining('"test:unit"')]);
});
