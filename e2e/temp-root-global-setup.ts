import { installTestTempRoot } from "../src/__tests__/setup/test-temp-root.ts";

/** Playwright global setup for configs that deliberately skip the Convex fixture setup: own the per-run temp root only. */
export default function globalSetup() {
    installTestTempRoot();
}
