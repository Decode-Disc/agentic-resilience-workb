import type { Route } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { collectPageErrors } from "@/__tests__/helpers/browser-observations";

for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
])
    test(`keeps early typing, caret and layout while loading at ${viewport.width}px`, async ({
        page,
    }) => {
        await page.setViewportSize(viewport);
        const errors = collectPageErrors(page, "console");
        const held: Route[] = [];
        let holding = true;
        await page.route("**/*", (route) => {
            if (holding && route.request().resourceType() === "script")
                held.push(route);
            else void route.continue();
        });
        await page.goto("/workspace/start", { waitUntil: "commit" });
        const field = page.getByRole("textbox", { name: "Research request" });
        const surface = page.locator("[data-slot=composer-surface]");
        await expect(field).toBeVisible();

        await field.click();
        await page.keyboard.type("Who controls workflow?");
        for (let step = 0; step < "workflow?".length; step++)
            await page.keyboard.press("ArrowLeft");
        await page.keyboard.type("the ");
        const loading = await surface.boundingBox();

        holding = false;
        for (const route of held) await route.continue();
        await expect(page.locator("[data-lexical-editor]")).toBeVisible({
            timeout: 30_000,
        });
        await expect(field).toHaveText("Who controls the workflow?");
        await expect(field).toBeFocused();
        expect(await surface.boundingBox()).toEqual(loading);

        await page.keyboard.type("new ");
        await expect(field).toHaveText("Who controls the new workflow?");
        expect(errors).toEqual([]);
    });
