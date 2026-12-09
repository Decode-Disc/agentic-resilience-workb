import type { LookupAddress, LookupAllOptions } from "node:dns";
import { lookup } from "node:dns/promises";
import { vi } from "vitest";

// Resolve fixture hosts locally while allowing each test to control the pinned transport.
vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    const lookup = vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]);
    return { ...actual, default: { ...actual, lookup }, lookup };
});

/** The fixture DNS mock, typed by the `all: true` overload that pinned transports call. */
export const pinnedLookup =
    vi.mocked<
        (
            hostname: string,
            options: LookupAllOptions,
        ) => Promise<LookupAddress[]>
    >(lookup);
