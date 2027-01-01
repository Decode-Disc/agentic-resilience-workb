import {
    existsSync,
    lstatSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A scoped package name contains `@` and `/`, which cannot appear in a directory name prefix. */
export function testTempRootPrefix(packageName: string): string {
    return `${packageName.replace(/^@/, "").replace(/[^\w.-]/g, "-")}-test-`;
}

/** Named after the project so run roots are attributable in the system temp directory. */
export const TEST_TEMP_ROOT_PREFIX = testTempRootPrefix(
    JSON.parse(
        readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    ).name,
);
const OWNER_FILE = "owner-pid";
const TEMP_ENV_VARS = ["TMPDIR", "TEMP", "TMP"] as const;

type ActiveRoot = {
    root: string;
    previousEnv: Partial<Record<(typeof TEMP_ENV_VARS)[number], string>>;
};

/**
 * Vitest runs global setup once per project in the same process but reloads
 * this module between projects, so the active root lives on `globalThis`:
 * a second setup in the same process reuses the root instead of nesting one
 * inside it, and the matching repeated teardown is a no-op.
 */
const STATE_KEY = Symbol.for(
    "agentic-resilience-workbench.testTempRoot.active",
);
type TempRootState = { active?: ActiveRoot };
function tempRootState(): TempRootState {
    const store = globalThis as Record<symbol, TempRootState | undefined>;
    store[STATE_KEY] ??= {};
    return store[STATE_KEY] as TempRootState;
}

function isProcessAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
}

/**
 * Remove roots left by interrupted runs: only directories directly under
 * `parentDir` whose name carries this mechanism's prefix and whose recorded
 * owner PID is no longer alive. Roots with a missing or invalid owner file
 * (for example a run created a moment ago, before it recorded its PID) and
 * roots owned by live processes are never touched.
 */
export function pruneStaleTestTempRoots(parentDir: string = tmpdir()): number {
    let entries: string[];
    try {
        entries = readdirSync(parentDir);
    } catch {
        return 0;
    }
    let removed = 0;
    for (const entry of entries) {
        if (!entry.startsWith(TEST_TEMP_ROOT_PREFIX)) continue;
        const root = join(parentDir, entry);
        if (!lstatSync(root).isDirectory()) continue;
        let pidText: string;
        try {
            pidText = readFileSync(join(root, OWNER_FILE), "utf8");
        } catch {
            continue;
        }
        const pid = Number.parseInt(pidText.trim(), 10);
        if (
            !Number.isInteger(pid) ||
            pid <= 0 ||
            pid === process.pid ||
            isProcessAlive(pid)
        )
            continue;
        rmSync(root, { recursive: true, force: true });
        removed += 1;
    }
    return removed;
}

/**
 * Create the one temporary root owned by this test run, prune roots left by
 * interrupted runs, and point TMPDIR/TEMP/TMP at the new root so every
 * `tmpdir()` call and spawned child lands inside it. The root's owner PID is
 * recorded before the environment changes, so a concurrent run starting at
 * the same moment sees a live owner and leaves this root alone.
 */
export function installTestTempRoot(): string {
    const state = tempRootState();
    if (state.active) return state.active.root;
    const parent = tmpdir();
    pruneStaleTestTempRoots(parent);
    const root = mkdtempSync(join(parent, TEST_TEMP_ROOT_PREFIX));
    writeFileSync(join(root, OWNER_FILE), `${process.pid}\n`);
    const previousEnv: ActiveRoot["previousEnv"] = {};
    for (const name of TEMP_ENV_VARS) {
        previousEnv[name] = process.env[name];
        process.env[name] = root;
    }
    state.active = { root, previousEnv };
    return root;
}

/** Empty the active root for a watch-mode rerun, keeping its owner record. */
export function clearTestTempRoot(): void {
    const { active } = tempRootState();
    if (!active) return;
    for (const entry of readdirSync(active.root))
        if (entry !== OWNER_FILE)
            rmSync(join(active.root, entry), {
                recursive: true,
                force: true,
            });
}

/**
 * Remove the active root and restore the environment captured at install.
 * A root that is missing at teardown fails the run, so a test that deleted
 * the run-owned root cannot pass silently. Paths that bypass the root are
 * the static guard's job (`scripts/check-test-temp-roots.ts`).
 */
export function teardownTestTempRoot(): void {
    const state = tempRootState();
    if (!state.active) return;
    const { root, previousEnv } = state.active;
    state.active = undefined;
    const existed = existsSync(root);
    rmSync(root, { recursive: true, force: true });
    for (const name of TEMP_ENV_VARS) {
        const previous = previousEnv[name];
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
    }
    if (!existed)
        throw new Error(
            `Test temp root ${root} was missing at teardown; the run no longer owns its temporary directory`,
        );
}

export function activeTestTempRoot(): string | undefined {
    return tempRootState().active?.root;
}
