import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import { expect, test, vi } from "vitest";

restoreTestGlobalsAfterEach();

const originalKey = process.env.OPENROUTER_API_KEY;

test("a transport case installs stubbed timers, env and globals", () => {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    vi.stubGlobal("transportIsolationMarker", 1);
    expect(vi.isFakeTimers()).toBe(true);
    expect(process.env.OPENROUTER_API_KEY).toBe("test-only-key");
});

test("the shared cleanup restores timers, env and globals for the next case", () => {
    expect(vi.isFakeTimers()).toBe(false);
    expect(process.env.OPENROUTER_API_KEY).toBe(originalKey);
    expect(
        (globalThis as { transportIsolationMarker?: number })
            .transportIsolationMarker,
    ).toBeUndefined();
});
