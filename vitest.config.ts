import { availableParallelism } from "node:os";
import viteReact from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
    resolve: { tsconfigPaths: true },
    plugins: [viteReact()],
    test: {
        exclude: [...configDefaults.exclude, "src/__tests__/live/**"],
        isolate: true,
        // More workers than processors only makes each test slower, up to its timeout: private-repository runners have two.
        maxWorkers: Math.min(4, availableParallelism()),
        // Concurrent UI, CLI and workflow integration tests exceed Vitest's 5s default.
        testTimeout: 15_000,
        globalSetup: [
            "./src/__tests__/setup/test-temp-root.global.ts",
            "./src/__tests__/setup/native-profile-store.global.ts",
        ],
        projects: [
            {
                extends: true,
                test: {
                    name: "node",
                    environment: "node",
                    include: ["src/__tests__/**/*.test.ts"],
                    setupFiles: [
                        "./src/__tests__/setup/offline-network.ts",
                        "./src/__tests__/setup/sec-identification.ts",
                        "./src/__tests__/setup/fake-timer-context.ts",
                    ],
                },
            },
            {
                extends: true,
                test: {
                    name: "jsdom",
                    environment: "jsdom",
                    // Browser storage belongs to jsdom, not Node's optional disk-backed globals.
                    execArgv: ["--no-experimental-webstorage"],
                    include: ["src/__tests__/**/*.test.tsx"],
                    setupFiles: [
                        "./src/__tests__/setup/offline-network.ts",
                        "./src/__tests__/setup/sec-identification.ts",
                        "./src/__tests__/setup/fake-timer-context.ts",
                        "./src/__tests__/setup/dom-geometry.ts",
                        "./src/__tests__/setup/cleanup.ts",
                    ],
                },
            },
        ],
    },
});
