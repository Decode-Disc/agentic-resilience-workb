/** Drops list total and count-by-need siblings so a test can compare the underlying facts. */
export function withoutListTotals(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withoutListTotals);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
            .filter(
                ([key]) =>
                    !key.endsWith("Total") && !key.endsWith("CountByNeed"),
            )
            .map(([key, child]) => [key, withoutListTotals(child)]),
    );
}
