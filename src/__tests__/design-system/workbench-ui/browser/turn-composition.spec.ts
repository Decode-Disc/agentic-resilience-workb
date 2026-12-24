import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
    collectPageErrors,
    documentFitsViewport,
} from "@/__tests__/helpers/browser-observations";
import {
    editFirstQuestion,
    reviewResearchProgram,
} from "@/__tests__/helpers/research-program";

const liveStatus = (page: Page) =>
    page.getByRole("status", { name: "Research partner response status" });

for (const width of [1440, 390])
    for (const theme of ["light", "dark"]) {
        test(`turn composition ${theme} ${width}`, async ({ page }) => {
            const errors = collectPageErrors(page);
            await page.setViewportSize({ width, height: 1000 });
            await page.emulateMedia({
                reducedMotion: width === 1440 ? "no-preference" : "reduce",
            });
            // Keep native animation and JavaScript time on the same browser clock.
            await page.goto(`/?layout=start&screen=framing&theme=${theme}`);
            await page
                .getByRole("button", { name: "Preview tools", exact: true })
                .click();
            await page
                .getByRole("button", { name: "Work then reply", exact: true })
                .click();
            await page.keyboard.press("Escape");
            await expect(liveStatus(page)).toHaveText(
                "Read the retained investor presentation",
            );
            await expect(
                page.getByRole("heading", {
                    name: "Replacing software is not replacing coordination",
                    exact: true,
                }),
            ).toBeVisible({ timeout: test.info().timeout });
            const group = page.getByRole("button", {
                name: "Inspect work for this reply",
            });
            // The work folds when the answer is complete, not when it starts.
            await expect(group).toBeVisible({ timeout: test.info().timeout });
            await expect(group).toHaveAttribute("aria-expanded", "false");
            await expect(
                page.getByRole("columnheader", { name: "What to test" }),
            ).toBeVisible();
            await group.click();
            await expect(
                page.getByText(
                    "I'll compare the retained material on integrations and coordination.",
                    { exact: true },
                ),
            ).toBeVisible();
            await expect(
                page.getByRole("columnheader", { name: "What to test" }),
            ).toBeVisible();
            const note = page.getByRole("note", {
                name: "Research partner progress note",
            });
            await expect(note).toBeVisible();
            await expect(note.getByRole("button")).toHaveCount(0);
            const answer = page.getByRole("heading", {
                name: "Replacing software is not replacing coordination",
                exact: true,
            });
            await expect
                .poll(() =>
                    note.evaluate((element) => {
                        let opacity = 1;
                        for (
                            let node: HTMLElement | null =
                                element as HTMLElement;
                            node;
                            node = node.parentElement
                        )
                            opacity *= Number(getComputedStyle(node).opacity);
                        return opacity;
                    }),
                )
                .toBeGreaterThan(0);
            await page.screenshot({
                path: join(tmpdir(), `work-log-after-${theme}-${width}.png`),
            });
            await group.click();
            await expect(group).toHaveAttribute("aria-expanded", "false");
            await expect(note).toBeHidden();
            await answer.scrollIntoViewIfNeeded();
            await expect(answer).toBeInViewport({ ratio: 1 });
            const answerTable = page.getByRole("columnheader", {
                name: "What to test",
            });
            await answerTable.scrollIntoViewIfNeeded();
            await expect(answerTable).toBeInViewport({ ratio: 1 });
            await page.screenshot({
                path: join(tmpdir(), `work-log-folded-${theme}-${width}.png`),
            });
            await group.click();
            const operation = page.getByRole("button", {
                name: "Inspect Read the retained investor presentation",
                exact: true,
            });
            await operation.focus();
            await page.keyboard.press("Enter");
            await expect(
                page.getByText(
                    "Illustrative reading: coordination and network participation.",
                    { exact: true },
                ),
            ).toBeVisible();
            expect(await page.evaluate(documentFitsViewport)).toBe(true);
            expect(errors).toEqual([]);
        });
    }
test("question actions stay in the program and keep the ordinary draft", async ({
    page,
}) => {
    await page.goto("/?layout=start&screen=framing&theme=dark");
    const input = page.getByRole("textbox", {
        name: "Refine the framing in your own words",
        exact: true,
    });
    await input.fill("Keep my unsent message.");
    await reviewResearchProgram(page);
    await page
        .getByRole("button", { name: "Add framed question", exact: true })
        .click();
    const question = page.getByRole("textbox", {
        name: "New framed question",
        exact: true,
    });
    await expect(question).toBeFocused();
    await expect(input).toHaveValue("Keep my unsent message.");
    await expect(
        page.getByRole("button", { name: "Start research", exact: true }),
    ).toBeDisabled();
    await question.fill("Can agents alter pricing power?");
    await page
        .getByRole("button", { name: "Add question", exact: true })
        .click();
    await expect(
        page.getByRole("heading", { name: "Can agents alter pricing power?" }),
    ).toBeVisible();
    await expect(input).toHaveValue("Keep my unsent message.");
    await reviewResearchProgram(page);
    await page
        .getByRole("button", { name: "Edit question", exact: true })
        .click();
    const editor = page.getByRole("textbox", {
        name: "Edit framed question",
        exact: true,
    });
    await expect(editor).toHaveValue("Can agents alter pricing power?");
    await expect(
        page.getByRole("textbox", {
            name: "Refine the framing in your own words",
            exact: true,
        }),
    ).toHaveValue("Keep my unsent message.");
    await editor.fill("Who can change pricing?");
    await page
        .getByRole("button", { name: "Save question", exact: true })
        .click();
    await expect(
        page.getByRole("heading", { name: "Who can change pricing?" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^5 / })).toHaveAttribute(
        "aria-expanded",
        "true",
    );
    await reviewResearchProgram(page);
    await page
        .getByRole("button", { name: "Edit question", exact: true })
        .click();
    await editor.fill("Discard this edit");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(
        page.getByRole("heading", { name: "Who can change pricing?" }),
    ).toBeVisible();
});

test("stopping a turn retains its partial answer after reload", async ({
    page,
}) => {
    const time = new Date("2026-10-31T12:00:00Z");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(time.getTime() + 60_000));
    await page.goto("/?layout=start&screen=framing&theme=dark");
    await page
        .getByRole("button", { name: "Preview tools", exact: true })
        .click();
    await page.clock.runFor(300);
    await page
        .getByRole("button", { name: "Work then reply", exact: true })
        .click();
    await page.keyboard.press("Escape");
    await page.clock.runFor(2500);
    await page
        .getByRole("button", { name: "Stop generation", exact: true })
        .click();
    await expect(
        page.getByRole("button", { name: "Inspect work for this reply" }),
    ).toContainText("Stopped after");
    await expect(
        page
            .getByText(
                "Response interrupted. The partial reply remains available.",
            )
            .first(),
    ).toBeVisible();
    const partial = await page
        .locator("[data-slot=conversation-turn] [data-slot=message-content]")
        .last()
        .textContent();
    await page.reload();
    await expect(
        page.getByRole("button", { name: "Inspect work for this reply" }),
    ).toContainText("Stopped after");
    expect(
        await page
            .locator(
                "[data-slot=conversation-turn] [data-slot=message-content]",
            )
            .last()
            .textContent(),
    ).toBe(partial);
});

test("preview tools advance and finish the same turn explicitly", async ({
    page,
}) => {
    const time = new Date("2026-10-31T12:00:00Z");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(time.getTime() + 60_000));
    await page.goto("/?layout=start&screen=framing&theme=dark");
    await page
        .getByRole("button", { name: "Preview tools", exact: true })
        .click();
    await page.clock.runFor(300);
    await page
        .getByRole("button", { name: "Work then reply", exact: true })
        .click();
    await page.keyboard.press("Escape");
    await page
        .getByRole("button", { name: "Preview tools", exact: true })
        .click();
    await page.clock.runFor(300);
    await page
        .getByRole("button", { name: "Advance illustrative turn", exact: true })
        .click();
    await expect(liveStatus(page)).toHaveText("Compare switching dependencies");
    await page
        .getByRole("button", { name: "Finish illustrative turn", exact: true })
        .click();
    await page.keyboard.press("Escape");
    const work = page.getByRole("button", {
        name: "Inspect work for this reply",
    });
    await expect(work).toContainText("Worked for");
    await work.click();
    for (const step of [
        "Read the retained investor presentation",
        "Compare switching dependencies",
    ])
        await expect(page.getByText(step, { exact: true })).toBeVisible();
    await expect(
        page.getByRole("columnheader", { name: "What to test" }),
    ).toBeVisible();
});

test("failed question submission preserves both drafts and retries once", async ({
    page,
}) => {
    await page.goto("/?layout=start&screen=framing&theme=dark");
    const input = page.getByRole("textbox", {
        name: "Refine the framing in your own words",
        exact: true,
    });
    await input.fill("My unsent conversation draft.");
    await reviewResearchProgram(page);
    await page
        .getByRole("button", { name: "Add framed question", exact: true })
        .click();
    const question = page.getByRole("textbox", {
        name: "New framed question",
        exact: true,
    });
    await question.fill("Who can redirect this workflow?");
    await page
        .getByRole("button", { name: "Preview tools", exact: true })
        .click();
    await page
        .getByRole("button", { name: "Fail next send", exact: true })
        .click();
    await page.keyboard.press("Escape");
    await page
        .getByRole("button", { name: "Add question", exact: true })
        .click();
    const error = page.getByRole("alert");
    await expect(error).toContainText("could not be saved");
    await expect(question).toHaveValue("Who can redirect this workflow?");
    await expect(input).toHaveValue("My unsent conversation draft.");
    await expect(
        page.getByRole("button", { name: "Start research", exact: true }),
    ).toBeDisabled();
    await page
        .getByRole("button", { name: "Add question", exact: true })
        .click();
    await expect(
        page.getByRole("heading", {
            name: "Who can redirect this workflow?",
            exact: true,
        }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^5 / })).toHaveAttribute(
        "aria-expanded",
        "true",
    );
    await expect(input).toHaveValue("My unsent conversation draft.");
    await expect(error).toHaveCount(0);
});

test("question actions open on the first click from a resting composer", async ({
    page,
}) => {
    await page.goto("/?layout=start&screen=framing&theme=dark");
    await reviewResearchProgram(page);
    await page
        .getByRole("button", { name: "Add framed question", exact: true })
        .click();
    await expect(
        page.getByRole("textbox", {
            name: "New framed question",
            exact: true,
        }),
    ).toBeFocused();
    await expect(
        page.getByRole("button", { name: "Add question", exact: true }),
    ).toBeDisabled();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(
        page.getByRole("button", {
            name: "Add framed question",
            exact: true,
        }),
    ).toBeFocused();
    await editFirstQuestion(page);
    await expect(
        page.getByRole("textbox", {
            name: "Edit framed question",
            exact: true,
        }),
    ).toBeFocused();
});

test("a long sent message folds to six lines until the analyst shows all of it", async ({
    page,
}) => {
    const errors = collectPageErrors(page);
    await page.goto("/?layout=start&screen=framing&theme=light");
    const input = page.getByRole("textbox", {
        name: "Refine the framing in your own words",
        exact: true,
    });
    const sentences = Array.from(
        { length: 16 },
        (_, index) =>
            `Constraint ${index + 1}: keep the evidence scoped to the retained filings and say what remains unknown.`,
    );
    await input.fill(sentences.join(" "));
    await input.press("Enter");
    const bubble = page
        .locator('[data-slot="message-content"]')
        .filter({ hasText: "Constraint 1:" });
    await expect(bubble).toBeVisible();
    const text = bubble.locator(":scope > div").first();
    const visibleLines = () =>
        text.evaluate((node) =>
            Math.round(
                node.clientHeight /
                    Number.parseFloat(getComputedStyle(node).lineHeight),
            ),
        );
    const showMore = bubble.getByRole("button", { name: "Show more" });
    await expect(showMore).toHaveAttribute("aria-expanded", "false");
    expect(await visibleLines()).toBe(6);
    await showMore.click();
    await expect(
        bubble.getByRole("button", { name: "Show less" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(await visibleLines()).toBeGreaterThan(6);

    await input.fill("A short refinement.");
    await input.press("Enter");
    const short = page
        .locator('[data-slot="message-content"]')
        .filter({ hasText: "A short refinement." });
    await expect(short).toBeVisible();
    await expect(short.getByRole("button")).toHaveCount(0);
    expect(errors).toEqual([]);
});
