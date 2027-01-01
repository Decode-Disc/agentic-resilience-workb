import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { expect, test } from "vitest";
import { routeTree } from "@/routeTree.gen";

test("the bare workspace address leads to the start page, which opens the visitor's session", async () => {
    const router = createRouter({
        routeTree,
        // The redirect resolves before any route reads the Convex clients.
        context: {} as never,
        history: createMemoryHistory({ initialEntries: ["/workspace"] }),
    });

    await router.load();

    expect(router.state.location.pathname).toBe("/workspace/start");
});
