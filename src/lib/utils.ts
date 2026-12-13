import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge, validators } from "tailwind-merge";

/**
 * Tailwind merge that knows the design system's corners: the themes' named radii
 * (`rounded-control`, `rounded-t-popup`, ...) and the `radius-<px>` utility
 * (src/assets/styles/theme-contract.css), which sets every corner like `rounded-*`.
 */
const mergeClasses = extendTailwindMerge({
    extend: {
        theme: { radius: [(value: string) => /^[a-z][a-z-]*$/.test(value)] },
        classGroups: { rounded: [{ radius: [validators.isInteger] }] },
    },
});

export function cn(...inputs: ClassValue[]) {
    return mergeClasses(clsx(inputs));
}
