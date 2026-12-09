import { requestPinnedPublicSource } from "@convex/sourceActions";
import { afterEach, vi } from "vitest";

vi.mock("@convex/sourceActions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@convex/sourceActions")>()),
    requestPinnedPublicSource: vi.fn(async () => {
        throw new Error("Unmocked pinned publisher request in offline test");
    }),
}));

afterEach(() => {
    vi.mocked(requestPinnedPublicSource).mockReset();
});
