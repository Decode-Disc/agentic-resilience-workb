import { join } from "node:path";
import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

/** Uses the explicitly started local stack and preserves its invitation configuration. */
export default defineConfig({
    ...base,
    use: { ...base.use, channel: "chrome" },
    testMatch: "retrieval-approval.spec.ts",
    // No Convex fixture setup (the stack is started explicitly), but the run still owns its temp root.
    globalSetup: "./e2e/temp-root-global-setup.ts",
    globalTeardown: "./e2e/temp-root-global-teardown.ts",
    webServer: undefined,
    outputDir: join(base.outputDir ?? ".local-runtime/playwright", "retrieval"),
    reporter: [["list"]],
    retries: 0,
});
