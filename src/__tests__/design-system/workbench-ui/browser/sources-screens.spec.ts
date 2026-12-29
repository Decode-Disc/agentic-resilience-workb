import { expect, type Page, test } from "@playwright/test";
import {
    collectPageErrors,
    documentFitsViewport,
} from "@/__tests__/helpers/browser-observations";

test("the document matrix leads to a selected source in the reader and back", async ({
    page,
}) => {
    const errors = collectPageErrors(page, "console");
    await page.goto("/?layout=sources&screen=matrix&theme=light");
    await expect(
        page.getByRole("heading", {
            name: "Documents, captures and contributions",
        }),
    ).toBeVisible();
    await expect(
        page.getByRole("navigation", { name: "Documents location" }),
    ).toHaveCount(0);

    const call = page.getByRole("button", { name: "Q2 2025 earnings call" });
    await call.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/screen=reader/);
    const location = page.getByRole("navigation", {
        name: "Documents location",
    });
    await expect(location.locator("[aria-current=page]")).toHaveText(
        "Q2 2025 earnings call",
    );
    await expect(
        page.getByText("Our platform recommends where each claim"),
    ).toBeVisible();

    await page
        .getByRole("navigation", { name: "Documents" })
        .getByRole("button", { name: /Form 10-K · FY2025/ })
        .click();
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    await expect(
        page.getByText("Asserted fact", { exact: true }).first(),
    ).toBeVisible();
    await expect(
        page.getByText("Forecast", { exact: true }).first(),
    ).toBeVisible();
    await page.getByRole("button", { name: "Next citation" }).click();
    await expect(
        page.getByRole("status", { name: "Citation position" }),
    ).toHaveText("Citation 2 of 3");

    await location.getByRole("button", { name: "Documents" }).click();
    await expect(page).toHaveURL(/screen=matrix/);
    await expect(
        page.getByRole("button", { name: "Form 10-K · FY2025" }),
    ).toHaveAttribute("aria-current", "true");
    await page.goBack();
    await expect(page).toHaveURL(/screen=reader/);
    expect(errors).toEqual([]);
});

/** The full question shown while pointing at or focusing a question button. */
const questionTip = (page: Page) =>
    page.locator('[data-slot="tooltip-content"]');

test("the handed-off Sources result in Progress maps documentary needs to the questions they serve", async ({
    page,
}) => {
    const errors = collectPageErrors(page, "console");
    await page.goto("/?layout=start&screen=handoff&theme=light");
    const needs = page.getByRole("table", { name: "Documentary needs" });
    await expect(
        needs.getByRole("rowheader", {
            name: /Switching terms between platforms/,
        }),
    ).toBeVisible();
    // Sources prepares material; it does not judge whether a question is answered.
    await expect(page.getByText("Covered", { exact: true })).toHaveCount(0);
    await expect(
        page.getByRole("group", { name: "Preparation view" }),
    ).toHaveCount(0);

    const q3 = needs.getByRole("button", { name: /^Q3/ });
    await q3.click();
    await expect(q3).toHaveAttribute("aria-pressed", "true");
    const lens = page.getByRole("status").filter({ hasText: "Q3" });
    await expect(lens).toContainText("Could core platforms replace it?");
    await expect(lens).toContainText("3 documentary needs");
    // The needs Q3 relies on come first.
    const firstRows = needs.locator("tbody tr").locator("th");
    await expect(firstRows.nth(0)).toContainText(
        /Switching terms|investor-day|Third-party access/,
    );
    await expect(firstRows.nth(2)).toContainText(
        /Switching terms|investor-day|Third-party access/,
    );
    await q3.click();
    await expect(q3).toHaveAttribute("aria-pressed", "false");
    await expect(firstRows.nth(0)).toContainText("Where the platform sits");
    await q3.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(q3).toBeFocused();
    await expect(q3).toHaveAttribute("aria-pressed", "false");
    // The tip of the question just left closes, so one remains.
    await expect(questionTip(page)).toHaveCount(1);
    await expect(questionTip(page)).toContainText(
        "Could core platforms replace it?",
    );

    // A need's documents open beside its whole outcome, so the contradiction stays readable.
    const documents = needs.getByRole("button", { name: /^3 documents/ });
    await documents.click();
    const list = page.getByRole("dialog", {
        name: "Who sets assignment rules",
    });
    await expect(list.getByRole("button")).toHaveCount(3);
    const flag = await needs
        .getByRole("cell")
        .getByText("1 contradicted")
        .boundingBox();
    const listBox = await list.boundingBox();
    if (!flag || !listBox) throw new Error("Outcome or documents missing");
    expect(
        listBox.y >= flag.y + flag.height ||
            listBox.y + listBox.height <= flag.y,
    ).toBe(true);
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(documents).toBeFocused();

    const run = page.getByRole("button", { name: "How preparation ran" });
    await run.click();
    await expect(
        page
            .getByRole("dialog", { name: "How preparation ran" })
            .getByRole("heading", { name: "Collect documents" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(run).toBeFocused();
    expect(errors).toEqual([]);
});

test("the Sources result's needs stay readable on a phone", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?layout=start&screen=handoff&theme=dark");
    const needs = page.getByRole("table", { name: "Documentary needs" });
    const question = needs.getByRole("button", { name: /^Q4/ });
    await question.click();
    await expect(question).toHaveAttribute("aria-pressed", "true");
    await expect(
        page
            .getByRole("status")
            .filter({ hasText: "Could an agent bypass it?" }),
    ).toBeVisible();
    expect(await page.evaluate(documentFitsViewport)).toBe(true);
});

test("pointing at a question leaves its button under the pointer on a narrow screen", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?layout=start&screen=handoff&theme=dark");
    const question = page
        .getByRole("table", { name: "Documentary needs" })
        .getByRole("button", { name: /^Q4/ });
    await question.scrollIntoViewIfNeeded();
    await question.hover();
    const positions = await question.evaluate(async (button) => {
        const tops = new Set<number>();
        for (let frame = 0; frame < 30; frame += 1) {
            await new Promise(requestAnimationFrame);
            tops.add(Math.round(button.getBoundingClientRect().top));
        }
        return [...tops];
    });
    expect(positions).toHaveLength(1);
    // The full question stays readable without selecting it.
    await expect(questionTip(page)).toContainText("Could an agent bypass it?");
    await expect(question).toHaveAttribute("aria-pressed", "false");
});

test("matrix filters combine, show their choice and clear together", async ({
    page,
}) => {
    await page.goto("/?layout=sources&screen=matrix&theme=light");
    const count = page.getByRole("status").filter({ hasText: "documents" });
    await expect(count).toHaveText("13 of 13 documents");
    await page
        .getByRole("button", { name: "Helps answer", exact: true })
        .click();
    await page
        .getByRole("menuitemradio", {
            name: /^Q2 · What would make an insurer/,
        })
        .click();
    await expect(count).toHaveText("3 of 13 documents");
    // An applied question is named by its short label.
    await expect(
        page.getByRole("button", { name: /^Helps answer.*Q2$/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: "To check", exact: true }).click();
    await page.getByRole("menuitemradio", { name: /^Contradicted/ }).click();
    await expect(count).toHaveText("1 of 13 documents");
    await expect(
        page.getByRole("button", { name: "Q2 2025 earnings call" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(count).toHaveText("13 of 13 documents");
    await expect(
        page.getByRole("button", { name: "Clear filters" }),
    ).toHaveCount(0);

    const search = page.getByRole("searchbox", { name: "Search documents" });
    await search.fill("nothing like this");
    await expect(page.getByText("No document matches")).toBeVisible();
    await page.getByRole("button", { name: "Show all documents" }).click();
    await expect(count).toHaveText("13 of 13 documents");
    await expect(search).toHaveValue("");
});

test("the source filter narrows to a group, then to a finer source", async ({
    page,
}) => {
    await page.goto("/?layout=sources&screen=matrix&theme=light");
    const count = page.getByRole("status").filter({ hasText: "documents" });
    await page.getByRole("button", { name: "Source", exact: true }).focus();
    await page.keyboard.press("Enter");
    const group = page.getByRole("menuitem", {
        name: /^News and other sources/,
    });
    await expect(group).toBeVisible();
    await group.focus();
    await page.keyboard.press("ArrowRight");
    await page.getByRole("menuitemradio", { name: /^All/ }).last().click();
    await expect(count).toHaveText("6 of 13 documents");

    // The keyboard reaches the finer sources through the submenu.
    await page.getByRole("button", { name: /^Source.*News and other/ }).focus();
    await page.keyboard.press("Enter");
    await group.focus();
    await page.keyboard.press("ArrowRight");
    const news = page.getByRole("menuitemradio", { name: /^News/ });
    await expect(news).toBeVisible();
    await news.focus();
    await page.keyboard.press("Enter");
    await expect(count).toHaveText("3 of 13 documents");
    await expect(page.getByRole("menu")).toHaveCount(0);
});

test("a question tag explains itself without opening the document", async ({
    page,
}) => {
    await page.goto("/?layout=sources&screen=matrix&theme=light");
    await page
        .getByRole("row")
        .filter({ hasText: "Form 10-K · FY2025" })
        .getByRole("button", { name: /^Q1:/ })
        .click();
    const tip = page
        .getByRole("dialog")
        .filter({ hasText: "Who decides where a damaged car is repaired?" });
    await expect(tip).toBeVisible();
    await tip.click();
    await expect(page).toHaveURL(/screen=matrix/);
});

test("every document field stays readable as a table on a phone", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?layout=sources&screen=matrix&theme=light");
    const table = page.getByRole("table", { name: "Document matrix" });
    await expect(table.getByRole("columnheader")).toHaveText([
        "Document",
        "Contributions",
        "Helps answer",
        "Selection",
    ]);
    const row = table.getByRole("row").filter({ hasText: "Investor day 2025" });
    await expect(row.getByRole("cell")).toHaveCount(4);
    for (const field of [
        row.getByRole("button", { name: "Investor day 2025" }),
        row.getByText("Company statement"),
        row.getByText(/Excerpt only/),
        row.getByText("3 contributions"),
        row.getByRole("button", { name: /^Q2:/ }),
        row.getByText("Retained", { exact: true }),
    ]) {
        await field.scrollIntoViewIfNeeded();
        await expect(field).toBeInViewport({ ratio: 1 });
    }
    expect(await page.evaluate(documentFitsViewport)).toBe(true);
});

test("matrix pages through every source and keeps the current source in view", async ({
    page,
}) => {
    await page.goto("/?layout=sources&screen=matrix&theme=light");
    const table = page.getByRole("table", { name: "Document matrix" });
    await expect(table.locator("tbody tr")).toHaveCount(10);
    await expect(page.getByText("1–10 of 13")).toBeVisible();
    const pages = page.getByRole("navigation", {
        name: "Document matrix pages",
    });
    await pages.getByRole("button", { name: "Go to next page" }).click();
    await expect(page.getByText("11–13 of 13")).toBeVisible();
    const opened = page.getByRole("button", {
        name: "Survey of independent repair shops",
    });
    await opened.click();
    await expect(page).toHaveURL(/screen=reader/);
    await page.goBack();
    await expect(page.getByText("11–13 of 13")).toBeVisible();
    await expect(opened).toHaveAttribute("aria-current", "true");
});

test.describe("on a touch screen", () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

    test("the source cards stay folded until asked for", async ({ page }) => {
        await page.goto("/?layout=sources&screen=matrix&theme=light");
        const cards = page.getByRole("list", {
            name: "Documents by kind of source",
        });
        await expect(cards).toBeHidden();
        const toggle = page.getByRole("button", { name: /^Sources consulted/ });
        await expect(toggle).toContainText("5 of 13 retained");
        await toggle.tap();
        await expect(cards).toBeVisible();
        await toggle.tap();
        await expect(cards).toBeHidden();
    });

    test("a finer source opens beside its group within the screen", async ({
        page,
    }) => {
        await page.goto("/?layout=sources&screen=matrix&theme=light");
        await page.getByRole("button", { name: "Source", exact: true }).tap();
        await page
            .getByRole("menuitem", { name: /^News and other sources/ })
            .tap();
        const unknown = page.getByRole("menuitemradio", {
            name: /^Producer not known/,
        });
        await expect(unknown).toBeInViewport({ ratio: 1 });
        await unknown.tap();
        await expect(
            page.getByRole("status").filter({ hasText: "documents" }),
        ).toHaveText("3 of 13 documents");
    });

    test("needs map marks explain themselves with a tap", async ({ page }) => {
        await page.goto("/?layout=start&screen=handoff&theme=light");
        await page
            .getByRole("button", {
                name: "Serves Q3: Searched, nothing usable",
            })
            .tap();
        const tip = page.getByRole("dialog").filter({
            hasText: "Could core platforms replace it?",
        });
        await expect(tip).toContainText("Searched, nothing usable");
        // The row already names the need; the tip adds only what the mark means.
        await expect(tip).not.toContainText(
            "Switching terms between platforms",
        );
    });

    test("the source drawer closes from its header", async ({ page }) => {
        await page.goto("/?layout=sources&screen=reader&theme=light");
        await page
            .getByRole("navigation", { name: "Documents" })
            .getByRole("button", { name: /Form 10-K · FY2025/ })
            .tap();
        const drawer = page.getByRole("dialog", { name: "Form 10-K · FY2025" });
        const close = drawer.getByRole("button", { name: "Close document" });
        // Both measurements must share a frame while the drawer is moving.
        const { closeCentre, titleBox } = await close.evaluate((button) => {
            const title = button.closest("header")?.querySelector("h2");
            if (!title) throw new Error("Drawer header missing");
            const box = button.getBoundingClientRect();
            const titleRect = title.getBoundingClientRect();
            return {
                closeCentre: box.y + box.height / 2,
                titleBox: { y: titleRect.y, height: titleRect.height },
            };
        });
        // The close action shares the title line instead of adding a row.
        expect(closeCentre).toBeGreaterThanOrEqual(titleBox.y - 8);
        expect(closeCentre).toBeLessThanOrEqual(
            titleBox.y + titleBox.height + 8,
        );
        await close.tap();
        await expect(drawer).toHaveCount(0);
    });
});

test("a conflict in the source list opens straight on that conflict", async ({
    page,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/?layout=sources&screen=reader&theme=light");
    const list = page.getByRole("navigation", {
        name: "Documents",
        exact: true,
    });
    await list.getByRole("button", { name: /Calls and investor/ }).click();
    await list
        .getByRole("button", {
            name: /^Go to the contradiction in Q2 2025 earnings call/,
        })
        .click();
    const reader = page.getByRole("region", { name: "Q2 2025 earnings call" });
    await expect(
        reader.getByRole("status", { name: "Citation position" }),
    ).toHaveText("Contradicted · Citation 1 of 1");
});

test("the notebook steps through citations, opens their notes and narrows by question", async ({
    page,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/?layout=sources&screen=reader&theme=light");
    const reader = page.getByRole("region", { name: "Form 10-K · FY2025" });
    const position = reader.getByRole("status", { name: "Citation position" });
    await expect(position).toHaveText("Citation 1 of 3");
    // Wide screens show notes in the margin by default.
    await expect(
        reader.getByText("Insurers configure workflows connecting them"),
    ).toBeVisible();
    await reader.getByRole("button", { name: "Show all notes" }).click();
    await expect(
        reader.getByText("Insurers configure workflows connecting them"),
    ).toHaveCount(0);

    await reader.getByRole("button", { name: "Next citation" }).click();
    await expect(position).toHaveText("Citation 2 of 3");
    // The focused citation's note opens even while the others are hidden.
    await expect(
        reader.getByText("Insurers set assignment rules inside the platform."),
    ).toBeVisible();
    await expect(
        reader.getByRole("button", { name: /^Citation 2/ }),
    ).toBeFocused();
    const note = reader.locator("[data-note]");
    await expect(note).toHaveCount(1);
    const passage = note.locator("..").locator("[data-passage-id]");
    await expect
        .poll(async () => {
            const [noteBox, passageBox, readerBox] = await Promise.all([
                note.boundingBox(),
                passage.boundingBox(),
                reader.boundingBox(),
            ]);
            return !!(
                noteBox &&
                passageBox &&
                readerBox &&
                noteBox.x >= passageBox.x + passageBox.width &&
                noteBox.x + noteBox.width <= readerBox.x + readerBox.width &&
                noteBox.y < passageBox.y + passageBox.height &&
                noteBox.y + noteBox.height > passageBox.y
            );
        })
        .toBe(true);
    await page.keyboard.press("j");
    await expect(position).toHaveText("Citation 3 of 3");

    await reader
        .getByRole("group", { name: "Filter by question" })
        .getByRole("button", { name: /^Q1/ })
        .click();
    await expect(position).toHaveText("Q1 · Citation 1 of 2");
    await expect(reader).toContainText("Does CCC control coordination?");
});

test("narrow reader lists sources and opens the document in a drawer", async ({
    page,
}) => {
    const errors = collectPageErrors(page, "console");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?layout=sources&screen=reader&theme=dark");
    const item = page
        .getByRole("navigation", { name: "Documents", exact: true })
        .getByRole("button", { name: /Form 10-K · FY2025/ });
    await item.click();
    const drawer = page.getByRole("dialog", { name: "Form 10-K · FY2025" });
    await expect(drawer).toBeVisible();
    // Notes open on demand below the margin width.
    await expect(
        drawer.getByText("Insurers configure workflows connecting them"),
    ).toHaveCount(0);
    await drawer
        .getByRole("button", { name: /^Show note for citation 1/ })
        .click();
    await expect(
        drawer.getByText("Insurers configure workflows connecting them"),
    ).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(item).toBeFocused();
    expect(await page.evaluate(documentFitsViewport)).toBe(true);
    expect(errors).toEqual([]);
});

test("medium reader keeps the list beside the document without a drawer, inside one viewport", async ({
    page,
}) => {
    const errors = collectPageErrors(page, "console");
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto("/?layout=sources&screen=reader&theme=light");
    const list = page.getByRole("navigation", {
        name: "Documents",
        exact: true,
    });
    await list.getByRole("button", { name: /Calls and investor/ }).click();
    await list.getByRole("button", { name: /^Q2 2025 earnings call/ }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const reader = page.getByRole("region", { name: "Q2 2025 earnings call" });
    await expect(reader).toBeVisible();
    const [listBox, readerBox] = await Promise.all([
        list.boundingBox(),
        reader.boundingBox(),
    ]);
    if (!listBox || !readerBox) throw new Error("Reader panes missing");
    expect(readerBox.x).toBeGreaterThan(listBox.x + listBox.width);
    // The page does not grow with the document: both panes fit the viewport.
    expect(readerBox.y + readerBox.height).toBeLessThanOrEqual(800);
    expect(await page.evaluate(documentFitsViewport)).toBe(true);
    expect(errors).toEqual([]);
});

test("inventory dock restores focus and unconnected actions say so", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?layout=sources&screen=reader&theme=dark");
    const dock = page.getByRole("button", { name: "Open inventory" });
    await dock.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(dock).toBeFocused();

    await page
        .getByRole("navigation", { name: "Documents" })
        .getByRole("button", { name: /Form 10-K/ })
        .click();
    const drawer = page.getByRole("dialog", { name: "Form 10-K · FY2025" });
    await drawer
        .getByRole("button", { name: "Follow up", exact: true })
        .click();
    await page
        .getByRole("menuitem", { name: "Request a targeted check" })
        .click();
    await expect(page.locator("output")).toHaveText(
        "Not connected in this preview · no check was requested",
    );
});
