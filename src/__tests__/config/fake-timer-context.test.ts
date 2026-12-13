import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, expect, test, vi } from "vitest";

const realSetTimeout = globalThis.setTimeout;
afterEach(() => {
    vi.useRealTimers();
});

test.each([
    "setTimeout",
    "setInterval",
] as const)("a faked %s callback keeps the async context that scheduled it", (timer) => {
    const storage = new AsyncLocalStorage<string>();
    const seen: unknown[] = [];
    vi.useFakeTimers();
    storage.run("scheduler", () =>
        globalThis[timer](
            (argument: string) => seen.push([storage.getStore(), argument]),
            10,
            "argument",
        ),
    );
    storage.run("clock", () => vi.advanceTimersByTime(10));
    expect(seen).toEqual([["scheduler", "argument"]]);
});

test("faking the clock again or only in part leaves no altered timer behind", () => {
    vi.useFakeTimers();
    vi.useFakeTimers({ toFake: ["Date"] });
    expect(globalThis.setTimeout).toBe(realSetTimeout);
    vi.useFakeTimers();
    expect(globalThis.setTimeout).not.toBe(realSetTimeout);
    vi.useRealTimers();
    expect(globalThis.setTimeout).toBe(realSetTimeout);
});
