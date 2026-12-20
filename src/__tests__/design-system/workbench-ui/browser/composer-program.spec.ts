import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "@playwright/test";
import {
    collectPageErrors,
    documentFitsViewport,
} from "@/__tests__/helpers/browser-observations";
import { openFirstQuestion } from "@/__tests__/helpers/research-program";

for (const width of [1440, 390])
    for (const theme of ["light", "dark"])
        test(`attached program and compact composer ${theme} ${width}`, async ({
            page,
        }) => {
            const errors = collectPageErrors(page);
            await page.setViewportSize({
                width,
                height: width === 390 ? 844 : 1000,
            });
            await page.emulateMedia({
                reducedMotion: width === 390 ? "reduce" : "no-preference",
            });
            await page.goto(
                `/?component=Composer&program=empty&theme=${theme}`,
            );
            const input = page.getByRole("textbox", {
                name: "Message",
                exact: true,
            });
            const program = page.getByRole("region", {
                name: "Proposed framing",
                exact: true,
            });
            await expect(
                program.getByText("No questions yet", { exact: true }),
            ).toBeVisible();
            await expect(
                program.getByRole("button", {
                    name: "Start research",
                    exact: true,
                }),
            ).toHaveCount(0);
            await expect(
                page.getByRole("button", {
                    name: "Composer tools",
                    exact: true,
                }),
            ).toBeVisible();
            await input.scrollIntoViewIfNeeded();
            await page.screenshot({
                path: join(
                    tmpdir(),
                    `composer-program-empty-${theme}-${width}.png`,
                ),
            });
            await program
                .getByRole("button", {
                    name: "Add framed question",
                    exact: true,
                })
                .click();
            await page
                .getByRole("textbox", {
                    name: "New framed question",
                    exact: true,
                })
                .fill(
                    "Does CCC control coordination, or supply replaceable modules?",
                );
            await page
                .getByRole("button", { name: "Add question", exact: true })
                .click();
            await openFirstQuestion(program);
            const question = program.getByRole("heading", {
                name: "Does CCC control coordination, or supply replaceable modules?",
                exact: true,
            });
            await expect(question).toBeVisible();
            await expect(
                program.getByRole("button", {
                    name: "Start research",
                    exact: true,
                }),
            ).toBeVisible();
            await input.scrollIntoViewIfNeeded();
            await page.screenshot({
                path: join(
                    tmpdir(),
                    `composer-program-ready-${theme}-${width}.png`,
                ),
            });
            await input.fill("Focus on who sets the rules of the workflow.");
            await expect(question).toBeVisible();
            await expect(
                page.getByRole("button", {
                    name: "Research partner model and effort",
                    exact: true,
                }),
            ).toBeVisible();
            const tools = page.getByRole("button", {
                name: "Composer tools",
                exact: true,
            });
            await tools.click();
            const menu = page.getByRole("menu", {
                name: "Composer tools",
                exact: true,
            });
            await expect(menu).toBeVisible();
            await expect(menu).toBeFocused();
            await expect(input).toHaveValue(
                "Focus on who sets the rules of the workflow.",
            );
            await menu.press("Escape");
            await expect(menu).toBeHidden();
            await expect(tools).toHaveAttribute("aria-expanded", "false");
            await expect(tools).toBeFocused();
            await input.focus();
            await expect(input).toBeFocused();
            await expect(input).toHaveValue(
                "Focus on who sets the rules of the workflow.",
            );
            await page.screenshot({
                path: join(
                    tmpdir(),
                    `composer-program-focused-${theme}-${width}.png`,
                ),
            });
            expect(await page.evaluate(documentFitsViewport)).toBe(true);
            expect(errors).toEqual([]);
        });
