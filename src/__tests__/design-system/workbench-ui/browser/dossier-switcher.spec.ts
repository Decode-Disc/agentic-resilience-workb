import { join } from "node:path";
import { tmpdir } from "node:os";
import {
    collectPageErrors,
    documentFitsViewport,
} from "@/__tests__/helpers/browser-observations";
import { expect, test } from "@playwright/test";

for (const width of [1440, 390])
    for (const theme of ["light", "dark"])
        test(`dossier selection ${width} ${theme}`, async ({ page }) => {
            await page.setViewportSize({ width, height: 900 });
            const errors = collectPageErrors(page);
            await page.goto(`/?component=DossierSwitcher&theme=${theme}`);
            const trigger = page.getByRole("button", {
                name: "Switch research dossier",
                exact: true,
            });
            await expect(trigger).toContainText("In progress");
            await trigger.click();
            const search = page.getByRole("textbox", {
                name: "Find a dossier",
                exact: true,
            });
            await search.click({ trial: true });
            await expect(
                page.getByTestId("smooth-dropdown-menu"),
            ).toBeInViewport({ ratio: 1 });
            await search.fill("service");
            await expect(page.getByRole("option")).toHaveCount(2);
            await page
                .getByRole("option", { name: /IT service request/ })
                .click();
            await expect(trigger).toContainText("IT service request");
            await expect(trigger).toContainText("Framing");
            await trigger.click();
            await page.keyboard.press("Escape");
            await expect(trigger).toBeFocused();
            await page.screenshot({
                path: join(tmpdir(), `dossier-switcher-${width}-${theme}.png`),
            });
            expect(await page.evaluate(documentFitsViewport)).toBe(true);
            expect(errors).toEqual([]);
        });
