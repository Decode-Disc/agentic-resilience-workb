import { afterEach, vi } from "vitest";

/** Stable company identity shared by the native-interface suites. */
export const nvidia = {
    cik: "1045810",
    legalName: "NVIDIA Corporation",
    ticker: "NVDA",
    exchange: "NASDAQ",
};

/** Restore timers, environment and globals after each native-interface case. */
export function registerNativeInterfaceCleanup() {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });
}
