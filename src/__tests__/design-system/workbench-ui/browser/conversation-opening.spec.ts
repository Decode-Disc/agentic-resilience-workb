import { expect, test } from "@playwright/test";

for (const width of [390, 1440]) {
    test(`dossier context keeps compact disclosures and usable controls at ${width}px`, async ({
        page,
    }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.goto("/?layout=start&screen=framing&theme=dark");
        const trigger = page.getByRole("button", {
            name: "Research context",
            exact: true,
        });
        if ((await trigger.getAttribute("aria-expanded")) !== "true")
            await trigger.click();
        const context = page.getByRole("dialog", {
            name: "CCCS · Research",
            exact: true,
        });
        await expect(context).toBeVisible();
        await expect(
            context.getByRole("region", { name: "Outputs", exact: true }),
        ).toHaveCount(0);
        await expect(
            context.getByRole("region", {
                name: "Research questions",
                exact: true,
            }),
        ).toBeVisible();
        const showSources = context.getByRole("button", {
            name: "Show documents",
            exact: true,
        });
        await showSources.click();
        await expect(showSources).toHaveAttribute("aria-expanded", "true");
        await expect(
            context.getByRole("button", { name: /^Inspect reference:/ }),
        ).toBeVisible();
        await expect(
            context.getByRole("region", {
                name: "Research questions",
                exact: true,
            }),
        ).toContainText("4 questions");
        await expect(context).toBeInViewport({ ratio: 1 });
        const reference = context.getByRole("button", {
            name: /^Inspect reference:/,
        });
        await reference.scrollIntoViewIfNeeded();
        await expect(reference).toBeInViewport({ ratio: 1 });
        await reference.click({ trial: true });
        const close = context.getByRole("button", {
            name: "Close research context",
        });
        await close.scrollIntoViewIfNeeded();
        await expect(close).toBeInViewport({ ratio: 1 });
        await close.click();
        await expect(trigger).toBeFocused();
        await expect(context).toBeHidden();
    });
}

test("reopening a conversation goes to its latest messages and retains the draft", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?layout=start&screen=launched&theme=dark");
    await page.getByRole("button", { name: "Ask AI", exact: true }).click();
    const input = page.getByRole("textbox", {
        name: "Ask about the documents",
    });
    await input.fill(
        Array.from(
            { length: 45 },
            (_, i) => `Inspect documentary contribution ${i + 1}.`,
        ).join("\n"),
    );
    await page
        .getByRole("button", { name: "Send refinement", exact: true })
        .click();
    await input.fill("Keep this draft.");
    const viewport = page.getByRole("region", {
        name: "Conversation scroll area",
        exact: true,
    });
    await viewport.evaluate((node) => {
        node.scrollTop = 0;
        node.dispatchEvent(new Event("scroll"));
    });
    await page
        .getByRole("button", { name: "Back to progress", exact: true })
        .click();
    await page.getByRole("button", { name: "Ask AI", exact: true }).click();
    await expect(input).toHaveValue("Keep this draft.");
    await expect
        .poll(() =>
            viewport.evaluate(
                (node) =>
                    node.scrollHeight - node.clientHeight - node.scrollTop,
            ),
        )
        .toBeLessThanOrEqual(2);
});
