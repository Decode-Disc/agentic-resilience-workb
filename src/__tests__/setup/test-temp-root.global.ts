import type { TestProject } from "vitest/node";
import {
    clearTestTempRoot,
    installTestTempRoot,
    teardownTestTempRoot,
} from "./test-temp-root";

declare module "vitest" {
    export interface ProvidedContext {
        testTempRoot: string;
    }
}

/**
 * Vitest entry point for the per-run temporary root: install before workers
 * start so they inherit the redirected TMPDIR, clear the contents on a
 * watch-mode rerun (mirroring the native-profile store), and remove the root
 * when the run ends.
 */
export default function setup(project: TestProject) {
    const root = installTestTempRoot();
    project.provide("testTempRoot", root);
    project.onTestsRerun(() => clearTestTempRoot());
    return () => teardownTestTempRoot();
}
