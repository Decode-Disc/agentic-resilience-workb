import { expect, test } from "@playwright/test";
import {
    changeResearchScope,
    reviewResearchProgram,
} from "@/__tests__/helpers/research-program";

for (const { width, theme } of [
    { width: 1440, theme: "light" },
    { width: 390, theme: "dark" },
]) {
    test(`scope clarification stays separate from research questions ${width}`, async ({
        page,
    }) => {
        await page.setViewportSize({
            width,
            height: width === 390 ? 844 : 1000,
        });
        await page.goto(`/?layout=start&screen=framing&theme=${theme}`);
        await reviewResearchProgram(page);
        await expect(
            page.getByRole("button", {
                name: "Add research question",
                exact: true,
            }),
        ).toBeVisible();
        await page.screenshot({
            path: `/tmp/framing-scope-after-${width}.png`,
        });
        const plan = page.getByRole("region", { name: "Research framing" });
        await expect(
            plan.getByRole("group", { name: "Activity", exact: true }),
        ).toHaveCount(0);
        if (width === 390)
            await page
                .getByRole("button", { name: "Research context", exact: true })
                .click();
        await changeResearchScope(page);
        await expect(
            page.getByRole("region", { name: "Clarify research context" }),
        ).toBeVisible();
        if (width === 1440)
            await expect(
                page.getByRole("region", { name: "Scope", exact: true }),
            ).toBeVisible();
        await expect(
            page
                .getByRole("region", { name: "Clarify research context" })
                .getByRole("list", {
                    name: "Research questions",
                    exact: true,
                }),
        ).toHaveCount(0);
        await page
            .getByRole("radio", { name: /Repair network management/ })
            .click();
        await page
            .getByRole("region", { name: "Proposed framing", exact: true })
            .getByRole("button", { name: "Continue", exact: true })
            .click();
        await expect(
            page.getByRole("region", { name: "Clarify research context" }),
        ).toHaveCount(0);
        await reviewResearchProgram(page);
        const questions = page
            .getByRole("region", { name: "Research framing" })
            .getByRole("list", {
                name: "Research questions",
                exact: true,
            });
        await expect(questions).toBeVisible();
        await expect(questions.getByRole("listitem")).toHaveCount(3);
        await expect(questions).toContainText(
            "Who controls access to the repair network?",
        );
        await expect(page).toHaveURL(/screen=framing/);
        if (width === 390)
            await page
                .getByRole("button", { name: "Research context", exact: true })
                .click();
        await expect(
            page.getByRole("region", { name: "Scope", exact: true }),
        ).toContainText("Repair network management");
        await expect(
            page.getByRole("button", { name: "Start research", exact: true }),
        ).toBeEnabled();
    });
}

test("changing scope keeps an analyst-added question and the ordinary draft", async ({
    page,
}) => {
    await page.goto("/?layout=start&screen=framing&theme=dark");
    await page.getByRole("textbox").fill("Keep my ordinary draft.");
    await reviewResearchProgram(page);
    await page
        .getByRole("button", { name: "Add research question", exact: true })
        .click();
    await page
        .getByRole("textbox", { name: "New research question", exact: true })
        .fill("Who can redirect the work?");
    await page
        .getByRole("button", { name: "Add question", exact: true })
        .click();
    await changeResearchScope(page);
    await page
        .getByRole("radio", { name: "Repair network management", exact: true })
        .click();
    await page
        .getByRole("region", { name: "Proposed framing", exact: true })
        .getByRole("button", { name: "Continue", exact: true })
        .click();
    await expect(
        page.getByRole("heading", {
            name: "Who can redirect the work?",
            exact: true,
        }),
    ).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveValue(
        "Keep my ordinary draft.",
    );
});

test("the open context card stays beside the program while entering a question", async ({
    page,
}) => {
    await page.setViewportSize({ width: 1672, height: 1005 });
    await page.goto("/?layout=start&screen=framing&theme=dark");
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
    await expect(
        page.getByRole("region", { name: "Scope", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await reviewResearchProgram(page);
    await page
        .getByRole("button", { name: "Add research question", exact: true })
        .click();
    await expect(
        page.getByRole("textbox", {
            name: "New research question",
            exact: true,
        }),
    ).toBeFocused();
    await expect(
        page.getByRole("region", { name: "Scope", exact: true }),
    ).toBeVisible();
});
