import { expect, type Page, test } from "@playwright/test";
import { collectPageErrors } from "@/__tests__/helpers/browser-observations";

const log = (page: Page) =>
    page.getByRole("region", { name: "Conversation scroll area" });
const next = (page: Page) =>
    page.getByRole("button", { name: "Next moment" }).click();
const grow = (page: Page) =>
    page.getByRole("button", { name: "Grow the reply" }).click();
/** Distance from the top of the visible thread to the first line of the reply. */
const replyTop = (page: Page) =>
    log(page).evaluate((node) => {
        const reply = node.querySelector(
            '[data-message-id="reply:illustrative-reply"]',
        );
        return reply
            ? reply.getBoundingClientRect().top -
                  node.getBoundingClientRect().top
            : Number.NaN;
    });
const fromEnd = (page: Page) =>
    log(page).evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
    );
async function expectReplyStart(page: Page) {
    await expect.poll(() => replyTop(page)).toBeGreaterThanOrEqual(0);
    await expect.poll(() => replyTop(page)).toBeLessThan(100);
}

for (const width of [390, 1440]) {
    test.describe(`research program arrival at ${width}px`, () => {
        test.use({ viewport: { width, height: width < 640 ? 844 : 900 } });

        test("shows the start of the reply with the program open, and stays there while it grows and settles", async ({
            page,
        }) => {
            const errors = collectPageErrors(page);
            await page.goto(
                "/?layout=start&screen=program-arrival&program=existing&moment=saved",
            );
            await expect(page.getByText(/Updating/)).toBeVisible();
            await expect.poll(() => fromEnd(page)).toBeLessThan(2);

            await next(page);
            await expectReplyStart(page);
            await grow(page);
            await expectReplyStart(page);
            await next(page);
            await expect(page.getByText(/^Worked for/).last()).toBeVisible();
            await expectReplyStart(page);
            expect(errors).toEqual([]);
        });

        test("opens the first program on arrival even when its steps were folded", async ({
            page,
        }) => {
            await page.goto(
                "/?layout=start&screen=program-arrival&moment=saved",
            );
            await page.locator("summary", { hasText: "Hide steps" }).click();
            // Folded, the card still says what is in preparation.
            const title = page.locator("summary > span").first();
            await expect(title).toHaveText("Research program");
            await expect
                .poll(async () => (await title.boundingBox())?.width ?? 0)
                .toBeGreaterThan(80);
            await next(page);
            await expect(
                page.getByRole("list", { name: "Framed questions" }),
            ).toBeVisible();
            await expectReplyStart(page);
        });

        test("leaves a reader who scrolled away where they are", async ({
            page,
        }) => {
            await page.goto(
                "/?layout=start&screen=program-arrival&program=existing&moment=saved",
            );
            await expect.poll(() => fromEnd(page)).toBeLessThan(2);
            await log(page).hover({ position: { x: 20, y: 40 } });
            await page.mouse.wheel(0, -400);
            await expect.poll(() => fromEnd(page)).toBeGreaterThan(300);
            const before = await log(page).evaluate((node) => node.scrollTop);
            await next(page);
            await grow(page);
            await next(page);
            await expect(page.getByText(/^Worked for/).last()).toBeAttached();
            expect(await log(page).evaluate((node) => node.scrollTop)).toBe(
                before,
            );
        });

        test("keeps the end in view for a short reply", async ({ page }) => {
            await page.goto(
                "/?layout=start&screen=program-arrival&program=existing&moment=saved&reply=short",
            );
            await expect.poll(() => fromEnd(page)).toBeLessThan(2);
            await next(page);
            await next(page);
            await expect(page.getByText(/^Worked for/).last()).toBeVisible();
            await expect.poll(() => fromEnd(page)).toBeLessThan(2);
        });

        test("stays at the end once the thread is scrolled there without a gesture", async ({
            page,
        }) => {
            await page.goto(
                "/?layout=start&screen=program-arrival&program=existing&moment=saved",
            );
            await expect.poll(() => fromEnd(page)).toBeLessThan(2);
            await next(page);
            await next(page);
            await expectReplyStart(page);
            // Assistive technology and find-in-page scroll without any pointer, wheel or key event.
            await log(page).evaluate((node) => {
                node.scrollTop = node.scrollHeight;
            });
            await page
                .getByRole("textbox", {
                    name: "Refine the framing in your own words",
                })
                .fill("One\nTwo\nThree\nFour");
            await page.waitForTimeout(300);
            await expect.poll(() => fromEnd(page)).toBeLessThan(2);
        });

        test("follows a new message sent while reading the reply from its start", async ({
            page,
        }) => {
            await page.goto(
                "/?layout=start&screen=program-arrival&program=existing&moment=saved",
            );
            await expect.poll(() => fromEnd(page)).toBeLessThan(2);
            await next(page);
            await next(page);
            await expectReplyStart(page);
            const message = page.getByRole("textbox", {
                name: "Refine the framing in your own words",
            });
            await message.fill("Which source says who sets the rules?");
            await page.keyboard.press("Enter");
            await expect(
                log(page).getByText("Which source says who sets the rules?"),
            ).toBeVisible();
            await expect.poll(() => fromEnd(page)).toBeLessThan(2);
        });
    });
}
