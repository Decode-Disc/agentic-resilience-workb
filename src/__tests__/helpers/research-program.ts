import type { Locator, Page } from "@playwright/test";

/** Opens optional program review without folding an already-open editor. */
export async function reviewResearchProgram(page: Page) {
    const panel = page.locator('[data-slot="conversation-pending-details"]');
    await panel.waitFor({ state: "attached" });
    if (
        !(await panel.evaluate(
            (node) => node instanceof HTMLDetailsElement && node.open,
        ))
    ) {
        await panel.locator(":scope > summary").click();
    }
}

/** Enters the program inspector before requesting its scope correction. */
export async function changeResearchScope(page: Page) {
    const change = page.getByRole("button", {
        name: "Change scope",
        exact: true,
    });
    if (!(await change.isVisible())) await inspectResearchProgram(page);
    await change.click();
}

/** Opens the research-context card, whose scope actions include View framing and Change scope. */
export async function inspectResearchProgram(page: Page) {
    const context = page.getByRole("button", {
        name: "Research context",
        exact: true,
    });
    if ((await context.getAttribute("aria-expanded")) !== "true")
        await context.click();
}

export async function addResearchQuestion(page: Page, question: string) {
    await page
        .getByRole("button", { name: "Add framed question", exact: true })
        .click();
    await page
        .getByRole("textbox", { name: "New framed question", exact: true })
        .fill(question);
    await page
        .getByRole("button", { name: "Add question", exact: true })
        .click();
}

/** The row of a framed question, which shows its complete wording. */
export function framedQuestion(scope: Page | Locator, wording: string) {
    return scope
        .getByRole("list", { name: "Framed questions", exact: true })
        .getByRole("button", { name: wording });
}

/** Opens the first framed question, which starts folded like every other question. */
export async function openFirstQuestion(scope: Page | Locator) {
    const row = scope
        .getByRole("list", { name: "Framed questions", exact: true })
        .getByRole("button")
        .first();
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
}

/** Opens the program and the first question, then starts editing it. */
export async function editFirstQuestion(page: Page) {
    await reviewResearchProgram(page);
    await openFirstQuestion(page);
    await page
        .getByRole("button", { name: "Edit question", exact: true })
        .click();
}
