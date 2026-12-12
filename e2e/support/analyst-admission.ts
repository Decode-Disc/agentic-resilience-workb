/// <reference types="node" />

import { expect, type Page, type Request } from "@playwright/test";

import { openAdmitted } from "./admission";
import {
    bindBrowserTestContext,
    workerSlotAccessCode,
} from "./browser-workspace";
import { runConvexJson } from "./convex-admin";

const externalImageFixtureRequests = new WeakSet<Request>();

/** Identifies exact requests fulfilled by this fixture, without allowing a host's real network traffic. */
export function isExternalImageFixtureRequest(request: Request) {
    return externalImageFixtureRequests.has(request);
}

/** Uses deterministic external image fixtures before real local authentication and admission. */
export async function admitAnalyst(page: Page): Promise<void> {
    // Dossier URL metadata stays inside the test browser instead of reaching the image proxy.
    await page.route("https://api.poly.io/og**", (route) => {
        externalImageFixtureRequests.add(route.request());
        return route.fulfill({
            headers: { "access-control-allow-origin": "*" },
            json: {
                ok: true,
                imageOk: true,
                imageUrl:
                    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E",
            },
        });
    });
    await page.route("https://www.google.com/s2/favicons**", (route) => {
        externalImageFixtureRequests.add(route.request());
        return route.fulfill({
            contentType: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
        });
    });
    await openAdmitted(page, {
        code: workerSlotAccessCode("analyst").code,
        path: "/workspace/dossiers",
        admitted: page.getByRole("heading", { name: "Dossiers", exact: true }),
    });
    await expect(page).toHaveURL(/\/workspace\/dossiers$/);
    await bindBrowserTestContext(page);
}

export type SeededFraming = {
    runId: string;
    corpusRevisionId: string;
};

/** Seeds a minimal framed browser-test dossier for one bounded fixture key. */
export function seedFraming(
    fixtureKey: string,
    slotKey: string = workerSlotAccessCode("analyst").slotKey,
): Promise<SeededFraming> {
    return runConvexJson<SeededFraming>("e2eFixtures:seedFramingScenario", {
        slotKey,
        fixtureKey,
        company: {
            name: "Reactive Systems Test Company",
            cik: `e2e-${fixtureKey}`,
            ticker: "RXT",
        },
    });
}
