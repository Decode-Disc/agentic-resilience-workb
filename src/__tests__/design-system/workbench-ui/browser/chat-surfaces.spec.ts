import { expect, type Page, test } from "@playwright/test";
import { collectPageErrors } from "@/__tests__/helpers/browser-observations";
import {
    openFirstQuestion,
    reviewResearchProgram,
} from "@/__tests__/helpers/research-program";

/** Opens the illustrative framing program at a viewport, with the context card closed so the dock sits beside the conversation. */
async function openProgramBesideConversation(
    page: Page,
    viewport: { width: number; height: number },
) {
    await page.setViewportSize(viewport);
    await page.goto("/?layout=start&screen=framing&theme=light");
    await page
        .getByRole("button", { name: "Close research context", exact: true })
        .click();
    await reviewResearchProgram(page);
}

test("the framing dock receives pointer input beside conversation work in a short viewport", async ({
    page,
}) => {
    await page.setViewportSize({ width: 1440, height: 440 });
    await page.goto("/?layout=start&screen=framing&theme=dark");
    await page
        .getByRole("button", { name: "Close research context", exact: true })
        .click();
    await reviewResearchProgram(page);
    await openFirstQuestion(page);
    const edit = page.getByRole("button", {
        name: "Edit question",
        exact: true,
    });
    await edit.scrollIntoViewIfNeeded();
    expect(
        await edit.evaluate((button) => {
            const bounds = button.getBoundingClientRect();
            return (
                document
                    .elementFromPoint(
                        bounds.x + bounds.width / 2,
                        bounds.y + bounds.height / 2,
                    )
                    ?.closest("button") === button
            );
        }),
    ).toBe(true);
    await edit.click();
    await expect(
        page.getByRole("textbox", {
            name: "Edit framed question",
            exact: true,
        }),
    ).toBeFocused();
});

test("context navigation stays usable while details scroll under the close action", async ({
    page,
}) => {
    const errors = collectPageErrors(page);
    await page.setViewportSize({ width: 390, height: 360 });
    await page.goto("/?layout=start&screen=framing&theme=light");
    const trigger = page.getByRole("button", {
        name: "Research context",
        exact: true,
    });
    await trigger.click();
    const details = page.getByRole("region", {
        name: "Research context details",
        exact: true,
    });
    const close = page.getByRole("button", {
        name: "Close research context",
        exact: true,
    });
    const card = page.getByRole("dialog").filter({ has: close });
    const showSources = details.getByRole("button", {
        name: "Show documents",
        exact: true,
    });
    await showSources.focus();
    await page.keyboard.press("Enter");
    await expect(showSources).toHaveAttribute("aria-expanded", "true");
    await expect(showSources).toBeFocused();
    await expect
        .poll(() =>
            details.evaluate((node) => node.scrollHeight > node.clientHeight),
        )
        .toBe(true);
    const before = await close.boundingBox();
    const cardBefore = await card.boundingBox();
    await details.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
    });
    const after = await close.boundingBox();
    const cardAfter = await card.boundingBox();
    if (!before || !after || !cardBefore || !cardAfter)
        throw new Error("Missing context geometry");
    expect(
        Math.abs(before.y - cardBefore.y - (after.y - cardAfter.y)),
    ).toBeLessThan(1);
    await expect(close).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(errors).toEqual([]);
});

test("the analyst drags the question panel taller without covering the latest conversation", async ({
    page,
}) => {
    await openProgramBesideConversation(page, { width: 1280, height: 760 });
    await openFirstQuestion(page);
    const body = page.locator('[data-slot="conversation-pending-body"]');
    const grip = page.getByRole("separator", {
        name: "Resize proposed research program",
    });
    const height = async () => (await body.boundingBox())?.height ?? 0;
    const full = await height();
    const drag = async (distance: number) => {
        const bounds = await grip.boundingBox();
        if (!bounds) throw new Error("Missing resize grip");
        const x = bounds.x + bounds.width / 2;
        const y = bounds.y + bounds.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y - distance, { steps: 6 });
        await page.mouse.up();
    };
    // Dragging down shortens the questions, which then scroll.
    await drag(-80);
    await expect.poll(height).toBeLessThan(full - 60);
    expect(
        await body.evaluate((node) => node.scrollHeight > node.clientHeight),
    ).toBe(true);
    // Dragging far upward restores them, keeping a strip of the conversation visible above the dock.
    await drag(800);
    await expect.poll(height).toBeGreaterThan(full - 60);
    const dock = await page
        .locator('[data-slot="conversation-thread-dock"]')
        .boundingBox();
    const thread = await page
        .locator('[data-slot="conversation-thread-body"]')
        .boundingBox();
    if (!dock || !thread) throw new Error("Missing conversation geometry");
    // The dock always leaves a readable strip: a fifth of the height, less its own bottom margin.
    expect(dock.y - thread.y).toBeGreaterThanOrEqual(90);
    await expect(grip).toHaveAttribute(
        "aria-valuenow",
        String(Math.round(await height())),
    );
});

test("on a short screen the questions scroll as one area under the wheel, with no resize handle", async ({
    page,
}) => {
    // Short enough that the questions overflow even beside the folded conversation composer.
    await openProgramBesideConversation(page, { width: 1280, height: 540 });
    const program = page.locator('[data-slot="conversation-pending-panel"]');
    await expect(
        program.getByRole("separator", { name: /^Resize / }),
    ).toHaveCount(0);
    const scrollers = () =>
        program.evaluate(
            (panel) =>
                [panel, ...panel.querySelectorAll("*")].filter((node) => {
                    const { overflowY } = getComputedStyle(node);
                    return (
                        (overflowY === "auto" || overflowY === "scroll") &&
                        node.scrollHeight > node.clientHeight
                    );
                }).length,
        );
    expect(await scrollers()).toBe(1);
    const row = await program
        .getByRole("list", { name: "Framed questions", exact: true })
        .getByRole("button")
        .nth(1)
        .boundingBox();
    if (!row) throw new Error("Missing question row");
    const details = program.locator(
        '[data-slot="conversation-pending-details"]',
    );
    await page.mouse.move(row.x + 40, row.y + row.height / 2);
    await page.mouse.wheel(0, 200);
    await expect
        .poll(() => details.evaluate((node) => node.scrollTop))
        .toBeGreaterThan(0);
});
