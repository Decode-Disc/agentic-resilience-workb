import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Every `*.css` file in this directory is one complete theme for the design-system contract. */
export const DESIGN_THEME_DIRECTORY = "src/assets/styles/themes";
export const DEFAULT_DESIGN_THEME = "evidence-workbench";

export function listDesignThemes(root: string): string[] {
    return readdirSync(resolve(root, DESIGN_THEME_DIRECTORY))
        .filter((file) => file.endsWith(".css"))
        .map((file) => file.slice(0, -".css".length))
        .sort();
}

/**
 * Resolves the theme compiled into the stylesheet. `DESIGN_THEME` selects it at build time;
 * an unknown name fails the build instead of silently falling back.
 */
export function resolveDesignTheme(
    root: string,
    requested = process.env.DESIGN_THEME,
): { name: string; path: string } {
    const name = requested?.trim() || DEFAULT_DESIGN_THEME;
    const themes = listDesignThemes(root);
    if (!themes.includes(name)) {
        throw new Error(
            `Unknown DESIGN_THEME "${name}". Available themes: ${themes.join(", ")}.`,
        );
    }
    return { name, path: join(DESIGN_THEME_DIRECTORY, `${name}.css`) };
}

/** Reads a stylesheet without comments, inlining relative `@import`s; package imports carry no tokens. */
export function readStylesheet(path: string): string {
    const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    return css.replace(/@import\s+"(\.[^"]+)";/g, (_, target: string) =>
        readStylesheet(resolve(dirname(path), target)),
    );
}

/** The complete token source of one theme, including its shared palette and fonts. */
export function readDesignTheme(root: string, name: string): string {
    return readStylesheet(resolve(root, DESIGN_THEME_DIRECTORY, `${name}.css`));
}

/** Vite alias that `src/styles.css` imports as the active theme; every Vite config uses it. */
export function designThemeAlias(root: string): Record<string, string> {
    return { "@design-theme": resolve(root, resolveDesignTheme(root).path) };
}
