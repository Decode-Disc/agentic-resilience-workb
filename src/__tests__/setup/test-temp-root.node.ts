import { installTestTempRoot, teardownTestTempRoot } from "./test-temp-root.ts";

/** Node test runner entry point (`--test-global-setup`) for the per-run temporary root. */
export function globalSetup(): void {
    installTestTempRoot();
}

export function globalTeardown(): void {
    teardownTestTempRoot();
}
