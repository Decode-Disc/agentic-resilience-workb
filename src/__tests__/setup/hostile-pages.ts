import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { MAX_APPROVED_SOURCE_BYTES } from "@convex/resourcePolicy";

/** `count` distinct attribute names, as one tag of a hostile page would carry. */
export const attributes = (count: number) =>
    Array.from({ length: count }, (_, i) => `a${i}`).join(" ");

/** A page of the largest accepted size, made of `unit` repeated between `open` and `close`. */
export function fullSizePage(open: string, unit: string, close: string) {
    const room = MAX_APPROVED_SOURCE_BYTES - open.length - close.length;
    return open + unit.repeat(Math.floor(room / unit.length)) + close;
}

/** Loads the production module with plain Node, which strips the types but resolves no alias. */
const reader = `
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
const [root, page] = process.argv.slice(1);
registerHooks({
    resolve(specifier, context, next) {
        if (specifier.startsWith("@convex/"))
            return next(new URL("convex/" + specifier.slice(8) + ".ts", root).href, context);
        if (specifier.startsWith(".") && !/\\.[a-z]+$/.test(specifier))
            return next(specifier + ".ts", context);
        return next(specifier, context);
    },
});
const { extractObservedDestinations } = await import(
    new URL("convex/integrations/evidenceNormalization.ts", root).href
);
const links = extractObservedDestinations(readFileSync(page, "utf8"), "https://example.com/");
process.stdout.write(JSON.stringify(links.map(({ url, label }) => ({ url, label }))));
`;

/**
 * Reads the links of one page in a Node process of its own, whose JavaScript heap
 * is capped at `heapMebibytes`. Rejects when reading the page does not fit in it.
 */
export async function linksReadInCappedHeap(
    page: string,
    heapMebibytes: number,
): Promise<Array<{ url: string; label?: string }>> {
    const directory = await mkdtemp(join(tmpdir(), "hostile-page-"));
    try {
        const file = join(directory, "page.html");
        await writeFile(file, page);
        const { stdout } = await promisify(execFile)(process.execPath, [
            `--max-old-space-size=${heapMebibytes}`,
            "--input-type=module",
            "--eval",
            reader,
            new URL("../../../", import.meta.url).href,
            file,
        ]);
        return JSON.parse(stdout);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}
