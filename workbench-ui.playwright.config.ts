import { createHash } from "node:crypto";
import { defineConfig } from "@playwright/test";

const port =
    20000 +
    (createHash("sha256").update(process.cwd()).digest().readUInt16BE() %
        20000);
const baseURL = `http://127.0.0.1:${port}`;
const vite = "node node_modules/vite/bin/vite.js";
const config = "--config workbench-ui.vite.config.ts";

export default defineConfig({
    testDir: "./src/__tests__/design-system/workbench-ui/browser",
    outputDir: "test-results/workbench-ui",
    reporter: [
        ["list"],
        [
            "./scripts/playwright-step-summary-reporter.ts",
            { label: "Workbench UI browser tests" },
        ],
    ],
    fullyParallel: false,
    workers: process.env.CI ? 2 : 1,
    retries: 0,
    timeout: 30000,
    use: {
        baseURL,
        deviceScaleFactor: 1,
        contextOptions: { reducedMotion: "reduce" },
        // CI keeps the trace of a failed test so an intermittent failure can be inspected rather than rerun.
        trace: process.env.CI ? "retain-on-failure" : "off",
        launchOptions: process.env.WORKBENCH_UI_BROWSER_PATH
            ? { executablePath: process.env.WORKBENCH_UI_BROWSER_PATH }
            : {},
    },
    globalSetup: "./e2e/temp-root-global-setup.ts",
    globalTeardown: "./e2e/temp-root-global-teardown.ts",
    webServer: {
        command: `${vite} build ${config} && ${vite} preview ${config} --host 127.0.0.1 --port ${port} --strictPort`,
        url: baseURL,
        reuseExistingServer: false,
        timeout: 120000,
    },
});
