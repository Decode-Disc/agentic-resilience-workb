import type { Page } from "@playwright/test";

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
