import { expect, test } from "@playwright/test";
import {
    collectPageErrors,
    documentFitsViewport,
} from "@/__tests__/helpers/browser-observations";
import {
    changeResearchScope,
    editFirstQuestion,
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
        const errors = collectPageErrors(page);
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
        await expect.poll(() => page.evaluate(documentFitsViewport)).toBe(true);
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
        await editFirstQuestion(page);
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
    await editFirstQuestion(page);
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
    await expect.poll(() => page.evaluate(documentFitsViewport)).toBe(true);
});

test("event choices open over the program card and stay reachable on a short phone", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 667 });
    await page.goto("/?layout=start&screen=framing-citations&theme=light");
    const row = page.getByRole("button", { name: /\+1 question on/ });
    await row.click();
    const choices = page.getByRole("dialog", {
        name: /Which one did you mean/,
    });
    await expect(choices).toBeVisible();
    await expect(choices.getByRole("radio").first()).toBeFocused();
    const card = await page
        .locator('[data-slot="conversation-pending-panel"]')
        .boundingBox();
    const layer = await choices.boundingBox();
    if (!card || !layer) throw new Error("Missing framing surface");
    // The readings stay within the program card instead of covering the page.
    expect(layer.x).toBeGreaterThanOrEqual(card.x - 1);
    expect(layer.x + layer.width).toBeLessThanOrEqual(card.x + card.width + 1);
    await expect(
        choices.getByRole("button", { name: /Tell the Research partner/ }),
    ).toBeInViewport({ ratio: 1 });
    await expect(
        page.getByRole("textbox", {
            name: "Refine the framing in your own words",
        }),
    ).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(choices).toHaveCount(0);
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport({ ratio: 1 });
});

test("tapping outside the event choices closes them", async ({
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
        const choices = page.getByRole("dialog", {
            name: /Which one did you mean/,
        });
        await expect(choices).toBeVisible();
        const card = await page
            .locator('[data-slot="conversation-pending-panel"]')
            .boundingBox();
        const sheet = await choices.boundingBox();
        if (!card || !sheet) throw new Error("Missing program card");
        // The conversation above the card dismisses the readings without choosing. On a short screen the
        // readings may rise above the shortened card, so the tap lands above whichever is higher.
        await page.touchscreen.tap(
            card.x + card.width / 2,
            Math.min(card.y, sheet.y) - 24,
        );
        await expect(choices).toHaveCount(0);
        await expect(
            page.getByRole("button", { name: /\+1 question on/ }),
        ).toBeInViewport({ ratio: 1 });
    } finally {
        await page.close();
    }
});

test("the shared event and suggestion action are reachable by scrolling the program on a narrow phone", async ({
    page,
}) => {
    await page.setViewportSize({ width: 320, height: 667 });
    await page.goto(
        "/?layout=start&screen=framing-shared-citations&theme=light",
    );
    const trigger = page.getByRole("button", { name: /questions on/i });
    const suggest = page.getByRole("button", {
        name: "Suggest research questions",
    });
    await expect(trigger).toBeVisible();
    const box = await page
        .locator('[data-slot="conversation-pending-panel"]')
        .boundingBox();
    if (!box) throw new Error("Missing program");
    await page.mouse.move(
        Math.max(5, box.x + box.width / 2),
        Math.min(540, Math.max(15, box.y + 80)),
    );
    await page.mouse.wheel(0, 440);
    await expect(suggest).toBeInViewport();
    await page.mouse.wheel(0, 120);
    await expect(trigger).toBeInViewport();
    await expect.poll(() => page.evaluate(documentFitsViewport)).toBe(true);
});

test("tapping the folded composer opens it for writing without triggering the tool that takes the field's place", async ({
    browser,
    baseURL,
}) => {
    const page = await browser.newPage({
        baseURL,
        viewport: { width: 390, height: 780 },
        hasTouch: true,
        isMobile: true,
    });
    try {
        const errors = collectPageErrors(page);
        await page.goto("/?layout=start&screen=framing&theme=light");
        const field = page.getByRole("textbox", {
            name: "Refine the framing in your own words",
            exact: true,
        });
        const surface = page.locator(
            '[data-slot="conversation-composer"] [data-slot="composer-surface"]',
        );
        await expect(surface).toHaveAttribute("data-folded", "true");
        const box = await field.boundingBox();
        if (!box) throw new Error("Missing composer field");
        await page.touchscreen.tap(box.x + 40, box.y + box.height / 2);
        await expect(surface).not.toHaveAttribute("data-folded");
        await expect(field).toBeFocused();
        await expect(page.getByRole("menu")).toHaveCount(0);
        expect(errors).toEqual([]);
    } finally {
        await page.close();
    }
});
