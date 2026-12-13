import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";

test("the hot-path ceiling counts what Convex loads for a module", async () => {
    const { oversizedBundles } = await import(
        /* @vite-ignore */ pathToFileURL(
            resolve("scripts/check-hot-path-bundles.ts"),
        ).href
    );
    const root = mkdtempSync(join(tmpdir(), "hot-path-bundles-"));
    const padding = "x".repeat(4_000);
    const write = (name: string, code: string) =>
        writeFileSync(join(root, "convex", `${name}.ts`), code);
    const small = "convex/small.ts";
    const check = (max: number) => oversizedBundles(root, [small], max);
    try {
        mkdirSync(join(root, "convex"));
        write(
            "shared",
            `export const heavy = "${padding}"; export const light = 1;`,
        );
        write(
            "small",
            `/* ${padding} */ import { light } from "@convex/shared"; export const value = light; export const load = () => import("./lazy");`,
        );
        write("lazy", `export const later = "${padding}";`);
        write(
            "node",
            `"use node"; import fs from "node:fs"; export const x = [fs, "${padding}"];`,
        );
        const [{ bytes: shared }] = await check(0);
        // Convex splits by file, so a module loads everything any other module keeps alive in a file it shares.
        expect(shared).toBeGreaterThan(4_000);
        expect(shared).toBeLessThan(6_000);
        expect(await check(shared)).toEqual([]);
        expect(await check(shared - 1)).toEqual([
            { file: small, bytes: shared },
        ]);

        write("small", "export const value = 1;");
        const [{ bytes: alone }] = await check(0);
        expect(alone).toBeLessThan(500);

        await expect(
            oversizedBundles(root, ["convex/renamed.ts"], 2_000),
        ).rejects.toThrow(/renamed/);
        write("broken", 'export { missing } from "./absent";');
        await expect(check(2_000)).rejects.toThrow(/absent/);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
