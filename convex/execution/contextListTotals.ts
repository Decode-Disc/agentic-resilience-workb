/**
 * Code-computed totals for the lists an agent reads in its current state.
 *
 * A model should never have to count rows to state how many there are, and a
 * new list must not depend on its author remembering to add a count. This
 * projection walks `domain` and `activeWork` (or a flat domain snapshot) and
 * adds `<listName>Total` beside every list, plus `<listName>CountByNeed` when
 * its rows name the needs they relate to. It never descends into a list's rows,
 * so passages, dates evidence and other row-internal arrays stay untouched.
 *
 * A producer that shortens a list owns its true total: a stated `<listName>Total`
 * (a number, or `null` when the true total is unknown) is preserved, and no
 * count by need is derived from a shortened list.
 */

/** Rows related to no need are counted under this reserved key. */
const NO_NEED_COUNT_KEY = "noNeed";

const NEED_ID_FIELDS = ["foundForNeedIds", "needIds"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Counts rows per related need; a row related to several needs counts once for
 * each, so the counts may add up to more than the number of rows. Returns
 * undefined when no row carries a need field, since there is nothing to count.
 */
function countByNeed(
    rows: readonly unknown[],
): Record<string, number> | undefined {
    let carriesNeeds = false;
    const counts: Record<string, number> = {};
    let withoutNeed = 0;
    for (const row of rows) {
        if (!isRecord(row)) continue;
        const needs = new Set<string>();
        for (const field of NEED_ID_FIELDS) {
            const value = row[field];
            if (!Array.isArray(value)) continue;
            carriesNeeds = true;
            for (const need of value)
                if (typeof need === "string") needs.add(need);
        }
        if (!needs.size) withoutNeed++;
        for (const need of needs) counts[need] = (counts[need] ?? 0) + 1;
    }
    if (!carriesNeeds) return undefined;
    counts[NO_NEED_COUNT_KEY] = withoutNeed;
    return counts;
}

function decorate(record: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = { ...record };
    for (const [name, value] of Object.entries(record)) {
        if (Array.isArray(value)) {
            if (`${name}Total` in record) continue;
            result[`${name}Total`] = value.length;
            const counts = countByNeed(value);
            if (counts && !(`${name}CountByNeed` in record))
                result[`${name}CountByNeed`] = counts;
            continue;
        }
        if (isRecord(value)) result[name] = decorate(value);
    }
    return result;
}

/** Returns a copy of an agent state or domain snapshot with code-computed list totals. */
export function withContextListTotals<T extends Record<string, unknown>>(
    context: T,
): T {
    if (isRecord(context.domain)) {
        return {
            ...context,
            domain: decorate(context.domain),
            ...(isRecord(context.activeWork)
                ? { activeWork: decorate(context.activeWork) }
                : {}),
        };
    }
    return decorate(context) as T;
}
