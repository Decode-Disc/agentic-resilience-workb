import type { Page } from "@playwright/test";

/** Covers each theme and each layout once; no workbench behavior depends on a specific theme and width pairing. */
export const themeViewports = [
    { width: 1440, theme: "light" },
    { width: 390, theme: "dark" },
] as const;

export function collectPageErrors(page: Page, include?: "console") {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    if (include === "console")
        page.on("console", (message) => {
            if (message.type() === "error") errors.push(message.text());
        });
    return errors;
}

/** Passed to page.evaluate so the dimensions are read in the browser. */
export function documentFitsViewport() {
    return document.documentElement.scrollWidth <= window.innerWidth;
}
