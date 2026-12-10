import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
    export interface ProvidedContext {
        nativeProfileStore: string;
    }
}

/**
 * One directory per test run where `installModel` retains prepared native profiles, addressed by
 * their content keys, so test files reuse them through production's `readProfiles` path instead
 * of preparing them again. The code cannot change during a run, so the profiles cannot go stale;
 * a watch-mode rerun after an edit starts from an empty directory.
 */
export default function setup(project: TestProject) {
    const store = mkdtempSync(join(tmpdir(), "native-profiles-"));
    project.provide("nativeProfileStore", store);
    project.onTestsRerun(() => {
        rmSync(store, { recursive: true, force: true });
        mkdirSync(store);
    });
    return () => rmSync(store, { recursive: true, force: true });
}
