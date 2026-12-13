import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
    listDesignThemes,
    readDesignTheme,
    readStylesheet,
} from "./design-theme.ts";

/*
 * Enforces the design-system contract (src/assets/styles/theme-contract.css):
 * every theme defines the same token set, including every step of Tailwind's
 * material scales, themes hold values only, and component code takes corners,
 * backdrop blur and shadows from the theme instead of literals.
 */

const root = fileURLToPath(new URL("../", import.meta.url));
const CONTRACT = "src/assets/styles/theme-contract.css";
const COMPONENT_ROOTS = [
    "src/components",
    "src/routes",
    "src/assets/styles/workbench-ui",
    "src/styles.css",
];
/** Tailwind namespaces that draw surface material; a theme must own every default step. */
const MATERIAL_NAMESPACES = [
    "radius",
    "blur",
    "shadow",
    "inset-shadow",
    "drop-shadow",
    "text-shadow",
];

type Block = { selector: string; body: string };
/** Token sets every theme must match: @theme values, light (:root) values and dark (.dark) values. */
const TOKEN_GROUPS = ["static", "light", "dark"] as const;
type TokenGroup = (typeof TOKEN_GROUPS)[number];

function topLevelBlocks(css: string): Block[] {
    const blocks: Block[] = [];
    let depth = 0;
    let start = 0;
    let selectorStart = 0;
    for (let index = 0; index < css.length; index++) {
        const character = css[index];
        if (character === "{") {
            if (depth === 0) start = index;
            depth++;
        } else if (character === "}") {
            depth--;
            if (depth === 0) {
                blocks.push({
                    selector: css
                        .slice(selectorStart, start)
                        .replace(/@import[^;]*;/g, "")
                        .trim(),
                    body: css.slice(start + 1, index),
                });
                selectorStart = index + 1;
            }
        } else if (character === ";" && depth === 0) {
            selectorStart = index + 1;
        }
    }
    return blocks;
}

function customProperties(body: string): string[] {
    return [...body.matchAll(/(--[\w-]+)\s*:/g)].map((entry) => entry[1] ?? "");
}

function group(selector: string): TokenGroup | undefined {
    if (selector.startsWith("@theme")) return "static";
    if (selector.split(",").some((part) => part.trim() === ":root"))
        return "light";
    if (selector.split(",").some((part) => part.trim() === ".dark"))
        return "dark";
    return undefined;
}

/**
 * Every default token Tailwind ships in the material namespaces, including deprecated bare
 * names. Bare `--radius` is shadcn's base radius in each theme's :root, so Tailwind's
 * deprecated `rounded` utility, which would read it, is banned from components instead.
 */
function tailwindMaterialTokens(): string[] {
    const themeCss = readFileSync(
        createRequire(resolve(root, "package.json")).resolve(
            "tailwindcss/theme.css",
        ),
        "utf8",
    );
    const namespaces = MATERIAL_NAMESPACES.join("|");
    return [
        ...new Set(
            [
                ...themeCss.matchAll(
                    new RegExp(
                        `^\\s*(--(?:${namespaces})(?:-[\\w]+)?)\\s*:`,
                        "gm",
                    ),
                ),
            ]
                .map((entry) => entry[1] ?? "")
                .filter((token) => token !== "--radius"),
        ),
    ];
}

function checkThemes(errors: string[]) {
    const themes = listDesignThemes(root);
    const materialTokens = tailwindMaterialTokens();
    const contractReferences = new Set(
        [
            ...readStylesheet(resolve(root, CONTRACT)).matchAll(
                /var\((--[\w-]+)/g,
            ),
        ].map((entry) => entry[1] ?? ""),
    );
    const sets = new Map<string, Record<TokenGroup, Set<string>>>();
    for (const theme of themes) {
        const groups: Record<TokenGroup, Set<string>> = {
            static: new Set<string>(),
            light: new Set<string>(),
            dark: new Set<string>(),
        };
        for (const block of topLevelBlocks(readDesignTheme(root, theme))) {
            if (block.selector.startsWith("@font-face")) continue;
            const declarations = block.body
                .split(";")
                .map((entry) => entry.trim())
                .filter(Boolean);
            const rules = declarations.filter(
                (entry) => !entry.startsWith("--"),
            );
            if (rules.length > 0) {
                errors.push(
                    `${theme}: "${block.selector}" declares ${rules[0]?.split(":")[0]}; themes hold token values only.`,
                );
            }
            const name = group(block.selector);
            if (name) {
                for (const property of customProperties(block.body))
                    groups[name].add(property);
            }
        }
        const unowned = materialTokens.filter(
            (token) => !groups.static.has(token),
        );
        if (unowned.length > 0) {
            errors.push(
                `${theme}: leaves Tailwind defaults in charge of ${unowned.join(", ")}; define them in its @theme block.`,
            );
        }
        for (const reference of contractReferences) {
            if (!groups.static.has(reference) && !groups.light.has(reference)) {
                errors.push(
                    `${theme}: missing ${reference}, required by the contract.`,
                );
            }
        }
        sets.set(theme, groups);
    }
    for (const name of TOKEN_GROUPS) {
        const union = new Set(
            [...sets.values()].flatMap((groups) => [...groups[name]]),
        );
        for (const [theme, groups] of sets) {
            const missing = [...union].filter(
                (token) => !groups[name].has(token),
            );
            if (missing.length > 0) {
                errors.push(
                    `${theme}: missing ${name} tokens defined by another theme: ${missing.join(", ")}.`,
                );
            }
        }
    }
}

/**
 * Shadow geometry (two to four lengths, space- or underscore-separated as in Tailwind
 * arbitrary values) followed by a literal color. Gradient stops and masks put the color
 * first, so they do not match.
 */
const LITERAL_SHADOW =
    /(?:^|[\s,:"'`(_[])-?\d*\.?\d+(?:px)?(?:[\s_]+-?\d*\.?\d+(?:px)?){1,3}[\s_]+(?:(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(|#[0-9a-fA-F]{3,8}\b)/;

/** The deprecated `rounded` class inside a class string (not a `rounded` prop or variable). */
const BARE_ROUNDED = /["'`][^"'`]*(?<=["'`\s:])rounded(?=["'`\s])[^"'`]*["'`]/;

/** A corner literal is a pill from this size up; smaller corners follow --radius-scale. */
const PILL_RADIUS_PX = 100;

function radiusAdvice(
    pixels: string,
    form: "class" | "css" | "script",
): string {
    if (Number(pixels) >= PILL_RADIUS_PX)
        return `use ${form === "class" ? "rounded-full" : "var(--radius-full)"} for a pill.`;
    if (form === "class")
        return `use radius-${pixels} so the theme sets its roundness.`;
    if (form === "script")
        return `use themeRadius(${pixels}) from @/lib/theme-radius so the theme sets its roundness.`;
    return `write calc(${pixels}px * var(--radius-scale)) so the theme sets its roundness.`;
}

function literalViolations(path: string, text: string): string[] {
    const found: string[] = [];
    const lines = text.split("\n");
    lines.forEach((line, index) => {
        const where = `${path}:${index + 1}`;
        for (const match of line.matchAll(
            /rounded(?:-[a-z]{1,2})?-\[(\d+)px\]/g,
        )) {
            if (Number(match[1]) > 0)
                found.push(
                    `${where} uses ${match[0]}; ${radiusAdvice(match[1] ?? "", "class")}`,
                );
        }
        if (/className=|cn\(|cva\(/.test(text) && BARE_ROUNDED.test(line))
            found.push(
                `${where} uses bare rounded, a fixed Tailwind default; use radius-4 so the theme sets its roundness.`,
            );
        if (path.endsWith(".css")) {
            const radius = line.match(
                /border(?:-[a-z]+)*-radius\s*:([^;]+)/,
            )?.[1];
            const literal = radius
                ?.replace(/\b\d+px\s*\*\s*var\(--radius-scale\)/g, "")
                .match(/\b(\d+)px\b/g)
                ?.find((value) => Number.parseInt(value, 10) > 0);
            if (literal)
                found.push(
                    `${where} sets border-radius ${literal}; ${radiusAdvice(literal.slice(0, -2), "css")}`,
                );
        } else {
            const inline = line.match(
                /borderRadius\s*[:=]\s*\{?\s*["'`]?(\d+)(?:px)?["'`]?\s*[,}]/,
            );
            if (inline && Number(inline[1]) > 0)
                found.push(
                    `${where} sets borderRadius ${inline[1]}; ${radiusAdvice(inline[1] ?? "", "script")}`,
                );
        }
        const shadow = line.match(LITERAL_SHADOW)?.[0];
        if (shadow)
            found.push(
                `${where} draws a shadow with a literal color (${shadow.trim()}); use a theme shadow (shadow-*, drop-shadow-*, text-shadow-* or var(--shadow-*)).`,
            );
        const blur =
            line.match(
                /backdrop-blur-(?:(?:xs|sm|md|lg|xl|2xl|3xl)\b|\[\s*[\d.])/,
            )?.[0] ??
            line.match(
                /backdrop-?filter["']?\s*:\s*["'`]?blur\(\s*[\d.]+/i,
            )?.[0];
        if (blur)
            found.push(
                `${where} uses ${blur}; use a theme blur (glass, bar, veil, overlay).`,
            );
    });
    return found;
}

function checkComponents(errors: string[]) {
    const files = execFileSync(
        "git",
        [
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            ...COMPONENT_ROOTS,
        ],
        {
            cwd: root,
            encoding: "utf8",
        },
    )
        .split("\n")
        .filter((path) => /\.(css|tsx?)$/.test(path));
    for (const path of files) {
        let text: string;
        try {
            text = readFileSync(resolve(root, path), "utf8");
        } catch {
            continue;
        }
        errors.push(...literalViolations(path, text));
    }
}

const errors: string[] = [];
checkThemes(errors);
checkComponents(errors);
if (errors.length > 0) {
    console.error(
        `Design-token contract violations:\n${errors.map((error) => `- ${error}`).join("\n")}`,
    );
    process.exit(1);
}
console.log(
    "Design tokens: themes complete, components free of material literals.",
);
