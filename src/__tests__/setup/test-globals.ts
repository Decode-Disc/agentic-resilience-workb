import { afterEach, vi } from "vitest";

export function restoreTestGlobalsAfterEach() {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });
}
