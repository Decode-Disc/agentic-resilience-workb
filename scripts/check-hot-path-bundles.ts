import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TIER1_MUTATION_MODULES } from "./check-execution-boundaries.ts";

/** Convex evaluates a mutation's whole module closure on every call, so its loaded size is latency. */
const HOT_PATH_MAX_BYTES = 340 * 1024;

type Output = {
    bytes: number;
    imports: { path: string; kind: string; external?: boolean }[];
};
type Esbuild = {
    build(options: Record<string, unknown>): Promise<{
        metafile: { outputs: Record<string, Output> };
    }>;
};
/** The bundler Convex deploys with, so the measurement follows the installed Convex version. */
const { build }: Esbuild = createRequire(
    createRequire(import.meta.url).resolve("convex/package.json"),
)("esbuild");

/** Modules Convex runs in its V8 runtime; its Node runtime is bundled apart and never shares a chunk with them. */
function v8Modules(root: string): string[] {
    return readdirSync(join(root, "convex"), { recursive: true })
        .map((path) => String(path).replaceAll("\\", "/"))
        .filter(
            (path) =>
                /^(?!_generated\/)(?:[^.]+)\.ts$/.test(path) &&
                path !== "schema.ts" &&
                !/^["']use node["'];?/m.test(
                    readFileSync(join(root, "convex", path), "utf8"),
                ),
        )
        .map((path) => `convex/${path}`);
}

/** Returns the modules whose loaded JavaScript, including shared chunks, exceeds the ceiling. */
export async function oversizedBundles(
    root: string,
    modules: readonly string[],
    maxBytes: number,
): Promise<{ file: string; bytes: number }[]> {
    const { metafile } = await build({
        absWorkingDir: root,
        entryPoints: v8Modules(root),
        outdir: "out",
        outbase: ".",
        alias: { "@convex": join(root, "convex") },
        external: ["node:*", "async_hooks"],
        // Convex's own deployment settings: file-level splitting decides what each module loads.
        bundle: true,
        splitting: true,
        platform: "browser",
        format: "esm",
        target: "esnext",
        jsx: "automatic",
        conditions: ["convex", "module"],
        minifySyntax: true,
        minifyIdentifiers: true,
        keepNames: true,
        define: { "process.env.NODE_ENV": '"production"' },
        metafile: true,
        write: false,
        logLevel: "silent",
    });
    return modules.flatMap((file) => {
        const entry = `out/${file.replace(/\.ts$/, ".js")}`;
        const pending = [entry];
        const loaded = new Set<string>();
        let bytes = 0;
        for (let path = pending.pop(); path; path = pending.pop()) {
            if (loaded.has(path)) continue;
            loaded.add(path);
            const output = metafile.outputs[path];
            if (!output) throw new Error(`Convex does not bundle ${path}`);
            bytes += output.bytes;
            for (const { path: next, kind, external } of output.imports)
                if (!external && kind === "import-statement")
                    pending.push(next);
        }
        return bytes > maxBytes ? [{ file, bytes }] : [];
    });
}

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    const oversized = await oversizedBundles(
        process.cwd(),
        TIER1_MUTATION_MODULES,
        HOT_PATH_MAX_BYTES,
    );
    for (const { file, bytes } of oversized)
        console.error(
            `${file} loads ${bytes} bytes, above the ${HOT_PATH_MAX_BYTES} byte hot-path ceiling`,
        );
    if (oversized.length) process.exitCode = 1;
    else console.log("Hot-path bundle checks passed.");
}
