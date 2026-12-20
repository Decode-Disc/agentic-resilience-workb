import { join } from "node:path";
import { tmpdir } from "node:os";
import { collectPageErrors } from "@/__tests__/helpers/browser-observations";
import { expect, type Locator, test } from "@playwright/test";

for (const width of [1440, 390]) {
    test(`activity motion follows execution, visibility and reduced motion at ${width}px`, async ({
        page,
    }) => {
        const errors = collectPageErrors(page);
        await page.setViewportSize({ width, height: 600 });
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.goto("/?component=AgentActivity&theme=dark");
        const mission = page.getByRole("region", {
            name: "Source researcher · Source preparation",
            exact: true,
        });
        const status = mission.getByRole("status", {
            name: "Source researcher mission status",
            exact: true,
        });
        await status.scrollIntoViewIfNeeded();
        await expect(status).toHaveText("Working");
        await expect.poll(() => runningLoops(status)).toBeGreaterThan(0);
        await page.screenshot({
            path: join(tmpdir(), `working-shimmer-${width}.png`),
        });

        const selectState = async (name: string) => {
            await page
                .getByRole("combobox", { name: "Illustrative work state" })
                .click();
            await page.getByRole("option", { name, exact: true }).click();
        };
        await selectState("Paused");
        await expect(status).toHaveText("Paused");
        await expect.poll(() => runningLoops(status)).toBe(0);
        await selectState("Working");
        await status.scrollIntoViewIfNeeded();
        await expect.poll(() => runningLoops(status)).toBeGreaterThan(0);
        await mission
            .getByRole("button", {
                name: "Inspect Source researcher mission: Source preparation",
                exact: true,
            })
            .click();
        const earlier = mission.getByRole("button", {
            name: "Earlier recorded activity · 200 operations",
            exact: true,
        });
        // The mission panel animates open, clipping the disclosure and growing the page; scroll again until it is fully shown.
        await expect(async () => {
            await earlier.scrollIntoViewIfNeeded();
            await expect(earlier).toBeInViewport({ ratio: 1, timeout: 100 });
        }).toPass();
        await earlier.click();
        await expect(earlier).toHaveAttribute("aria-expanded", "true");
        await page
            .getByText(
                "Recorded inputs and outcomes remain separate from an analytical conclusion.",
                { exact: true },
            )
            .scrollIntoViewIfNeeded();
        await expect
            .poll(async () => (await status.boundingBox())?.y ?? Infinity)
            .toBeLessThan(0);
        await expect.poll(() => runningLoops(status)).toBe(0);
        await status.scrollIntoViewIfNeeded();
        await expect.poll(() => runningLoops(status)).toBeGreaterThan(0);

        await page.emulateMedia({ reducedMotion: "reduce" });
        await expect(status).toHaveText("Working");
        await expect.poll(() => runningLoops(status)).toBe(0);
        await page.screenshot({
            path: join(tmpdir(), `activity-motion-${width}.png`),
        });
        expect(errors).toEqual([]);
    });
}

async function runningLoops(region: Locator) {
    return region.evaluate(
        (node) =>
            node
                .getAnimations({ subtree: true })
                .filter(
                    (animation) =>
                        animation.playState === "running" &&
                        animation.effect?.getTiming().iterations === Infinity,
                ).length,
    );
}
