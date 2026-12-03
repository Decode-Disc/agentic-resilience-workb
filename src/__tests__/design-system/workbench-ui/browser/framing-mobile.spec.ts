import { expect, test } from "@playwright/test";
import {
    changeResearchScope,
    reviewResearchProgram,
} from "@/__tests__/helpers/research-program";

test("mobile framing leaves the context closed and preserves the reader's choice on resize", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?layout=start&screen=framing&theme=light");
    const context = page.getByRole("button", {
        name: "Research context",
        exact: true,
    });
    await expect(context).toHaveAttribute("aria-expanded", "false");
    await expect(
        page.getByRole("button", { name: "Start research", exact: true }),
    ).toBeInViewport();
    await expect(
        page.getByRole("textbox", {
            name: "Refine the framing in your own words",
            exact: true,
        }),
    ).toBeInViewport();
    await context.click();
    await expect(
        page.getByRole("region", { name: "Scope", exact: true }),
    ).toBeVisible();
    await page
        .getByRole("button", { name: "Close research context", exact: true })
        .click();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(context).toHaveAttribute("aria-expanded", "false");
    await page.reload();
    await expect(context).toHaveAttribute("aria-expanded", "true");
});

for (const viewport of [
    { width: 320, height: 740 },
    { width: 390, height: 650 },
]) {
    test(`framing keeps the program and composer inside the conversation ${viewport.width}x${viewport.height}`, async ({
        page,
    }) => {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.setViewportSize(viewport);
        await page.goto("/?layout=start&screen=framing&theme=light");
        const close = page.getByRole("button", {
            name: "Close research context",
            exact: true,
        });
        if (await close.isVisible()) await close.click();
        const thread = page.getByRole("region", {
            name: "Framing conversation",
            exact: true,
        });
        const program = page.getByRole("region", {
            name: "Proposed framing",
            exact: true,
        });
        const assertContained = async () => {
            await expect
                .poll(async () => {
                    const bounds = await program.boundingBox();
                    const host = await thread.boundingBox();
                    return bounds && host
                        ? bounds.y >= host.y &&
                              bounds.y + bounds.height <= host.y + host.height
                        : false;
                })
                .toBe(true);
        };
        await expect
            .poll(() =>
                page.evaluate(
                    () => document.documentElement.scrollWidth <= innerWidth,
                ),
            )
            .toBe(true);
        await assertContained();
        const response = thread.getByText(
            "I can help frame this research before it starts.",
            { exact: true },
        );
        await response.click({ trial: true });
        const input = page.getByRole("textbox");
        await expect(input).toBeInViewport();
        await expect(
            page.getByRole("button", { name: "Start research", exact: true }),
        ).toBeInViewport();
        await reviewResearchProgram(page);
        await page
            .getByRole("button", { name: "Edit question", exact: true })
            .click();
        await expect(
            page.getByRole("textbox", {
                name: "Edit research question",
                exact: true,
            }),
        ).toBeFocused();
        await assertContained();
        await expect(
            page.getByRole("button", { name: "Save question", exact: true }),
        ).toBeInViewport();
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await assertContained();
        await page
            .getByRole("button", { name: "Research context", exact: true })
            .click();
        await changeResearchScope(page);
        await expect(
            page.getByRole("region", {
                name: "Clarify research context",
                exact: true,
            }),
        ).toBeVisible();
        await assertContained();
        await expect(
            page.getByRole("button", { name: "Continue", exact: true }),
        ).toBeInViewport();
        expect(errors).toEqual([]);
    });
}

test("a short mobile viewport keeps the question editor inside the conversation and its controls reachable", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?layout=start&screen=framing&theme=dark");
    await reviewResearchProgram(page);
    await page
        .getByRole("button", { name: "Edit question", exact: true })
        .click();
    await page.setViewportSize({ width: 390, height: 500 });
    const thread = page.getByRole("region", {
        name: "Framing conversation",
        exact: true,
    });
    const dock = thread.locator('[data-slot="conversation-thread-dock"]');
    await expect
        .poll(async () => {
            const bounds = await dock.boundingBox();
            const host = await thread.boundingBox();
            return bounds && host
                ? bounds.y >= host.y &&
                      bounds.y + bounds.height <= host.y + host.height
                : false;
        })
        .toBe(true);
    const input = page.getByRole("textbox", {
        name: "Edit research question",
        exact: true,
    });
    await input.fill("Who can change the claims routing rules?");
    await page
        .getByRole("button", { name: "Save question", exact: true })
        .click();
    await expect(
        page.getByRole("region", { name: "Framing summary", exact: true }),
    ).toContainText("Who can change the claims routing rules?");
    await expect(
        page.getByRole("textbox", {
            name: "Refine the framing in your own words",
            exact: true,
        }),
    ).toBeVisible();
    await page
        .getByRole("region", { name: "Proposed framing", exact: true })
        .locator("summary")
        .click();
    await expect(
        page.getByRole("button", { name: "Start research", exact: true }),
    ).toBeInViewport();
});

test("mobile question rows reveal only the requested question without a horizontal strip", async ({
    page,
}) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto("/?layout=start&screen=framing&theme=light");
    await reviewResearchProgram(page);
    const bypass = page.getByRole("button", { name: "4 Bypass", exact: true });
    await bypass.click();
    await expect(bypass).toHaveAttribute("aria-expanded", "true");
    await expect(
        page.getByRole("region", { name: "Framing summary" }),
    ).toContainText("bypass");
    await expect(
        page.getByRole("button", { name: "Start research", exact: true }),
    ).toBeInViewport();
    await expect
        .poll(() =>
            page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
            ),
        )
        .toBe(true);
});

test("wheel scrolling reaches both ends of the expanded event comparison inside the conversation", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 667 });
    await page.goto("/?layout=start&screen=framing-citations&theme=light");
    await page.getByRole("button", { name: /\+1 question on/ }).click();
    const body = page.locator('[data-slot="conversation-pending-body"]');
    const header = page.locator('[data-slot="conversation-header"]');
    const bounds = await body.boundingBox();
    const head = await header.boundingBox();
    if (!bounds || !head) throw new Error("Missing framing surface");
    expect(bounds.y).toBeGreaterThanOrEqual(head.y + head.height);
    await body.hover();
    await page.mouse.wheel(0, -1000);
    const first = page.getByRole("button", { name: /^Q1 / });
    await expect(first).toBeInViewport({ ratio: 1 });
    await page.mouse.wheel(0, 1000);
    await expect(
        page.getByRole("button", { name: /Tell Workbench/ }),
    ).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("textbox")).toBeInViewport({ ratio: 1 });
});

test("a touch swipe can return from the event choices to Q1", async ({
    browser,
    baseURL,
}) => {
    const page = await browser.newPage({
        baseURL,
        viewport: { width: 390, height: 667 },
        hasTouch: true,
        isMobile: true,
    });
    try {
        await page.goto("/?layout=start&screen=framing-citations&theme=light");
        await page.getByRole("button", { name: /\+1 question on/ }).tap();
        const list = page.locator('[data-slot="conversation-pending-body"]');
        const bounds = await list.boundingBox();
        if (!bounds) throw new Error("Missing question list");
        const session = await page.context().newCDPSession(page);
        const x = bounds.x + bounds.width / 2;
        const swipe = async (from: number, to: number) => {
            const y = (fraction: number) => bounds.y + bounds.height * fraction;
            await session.send("Input.dispatchTouchEvent", {
                type: "touchStart",
                touchPoints: [{ x, y: y(from) }],
            });
            for (let step = 1; step <= 8; step++) {
                await session.send("Input.dispatchTouchEvent", {
                    type: "touchMove",
                    touchPoints: [{ x, y: y(from + ((to - from) * step) / 8) }],
                });
            }
            await session.send("Input.dispatchTouchEvent", {
                type: "touchEnd",
                touchPoints: [],
            });
        };
        await swipe(0.9, 0.1);
        await expect(
            page.getByRole("button", { name: /Tell Workbench/ }),
        ).toBeInViewport({ ratio: 1 });
        await swipe(0.1, 0.9);
        await swipe(0.1, 0.9);
        await expect(page.getByRole("button", { name: /^Q1 / })).toBeInViewport(
            { ratio: 1 },
        );
    } finally {
        await page.close();
    }
});
