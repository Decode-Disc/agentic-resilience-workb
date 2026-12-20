import { teardownTestTempRoot } from "../src/__tests__/setup/test-temp-root.ts";

/** Playwright global teardown paired with `temp-root-global-setup.ts`: remove the per-run temp root (failing if it vanished). */
export default function globalTeardown() {
    teardownTestTempRoot();
}
