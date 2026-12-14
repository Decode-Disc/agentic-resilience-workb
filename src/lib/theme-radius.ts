/**
 * A component-owned corner size drawn with the active theme's roundness, for radii set from
 * script (inline styles, Motion targets). Same expression as the `radius-<px>` utility in
 * src/assets/styles/theme-contract.css.
 */
export function themeRadius(pixels: number): string {
    return `calc(${pixels}px * var(--radius-scale))`;
}
