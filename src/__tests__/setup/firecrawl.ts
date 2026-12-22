import { internal } from "@convex/_generated/api";
import { afterEach, vi } from "vitest";
import type { seedSourcesAcquisition } from "@/__tests__/setup/sources-mission";

// The Firecrawl SDK builds its axios transport internally with no injection
// point, so tests replace the `firecrawl` module boundary instead of the socket
// layer; the offline-network guard stays intact.
const hoisted = vi.hoisted(() => {
    const scrape = vi.fn();
    const clientOptions: Array<Record<string, unknown>> = [];
    class FirecrawlClient {
        constructor(options: Record<string, unknown> = {}) {
            clientOptions.push(options);
        }
        scrape(url: string, options: unknown) {
            return scrape(url, options);
        }
    }
    class SdkError extends Error {
        status?: number;
        constructor(message: string, status?: number) {
            super(message);
            this.name = "SdkError";
            this.status = status;
        }
    }
    return { scrape, clientOptions, FirecrawlClient, SdkError };
});

vi.mock("firecrawl", () => ({
    FirecrawlClient: hoisted.FirecrawlClient,
    SdkError: hoisted.SdkError,
}));

export const firecrawlMock = hoisted;

afterEach(() => {
    hoisted.scrape.mockReset();
    hoisted.clientOptions.length = 0;
});

export const firecrawlKey = "fixture-firecrawl-key";

export type SettingsWriter = Awaited<
    ReturnType<typeof seedSourcesAcquisition>
>["t"];

export async function enableFirecrawl(
    f: { t: SettingsWriter },
    access: "basic" | "automatic" = "automatic",
) {
    await f.t.mutation(internal.deploymentSettings.setForTest, {
        settings: {
            webPageReader: { fallback: "firecrawl", firecrawlAccess: access },
        },
    });
}
