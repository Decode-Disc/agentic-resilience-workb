import { AsyncLocalStorage } from "node:async_hooks";
import { vi } from "vitest";

/**
 * Node runs a timer's callback in the async context that scheduled it; fake timers run it in whichever context moves the clock.
 * Without this, a worker's own timer loses its convexTest instance when a test's `vi.waitFor` happens to advance time.
 */
const timers = ["setTimeout", "setInterval"] as const;
const real = timers.map((name) => globalThis[name]);
const useFakeTimers = vi.useFakeTimers.bind(vi);
vi.useFakeTimers = (config) => {
    useFakeTimers(config);
    timers.forEach((name, index) => {
        const fake = globalThis[name] as typeof setTimeout;
        if (fake === real[index]) return;
        globalThis[name] = Object.assign(
            (callback: () => void, ...rest: [number?]) =>
                fake(AsyncLocalStorage.bind(callback), ...rest),
            fake,
        ) as never;
    });
    return vi;
};
