/**
 * Typed refusal catalog factory. Pure module: no imports, safe for Tier 1
 * hot paths. Each owner (engine, documentary, Workbench, Sources, validation
 * fixtures) defines one closed catalog; codes are pairwise disjoint across
 * owners so every refusal/unavailable code has exactly one diagnostic.
 */

/** `temporary`: a later attempt may succeed. `permanent`: this call's input or state must change. `permanent_for_reference`: retrying this exact reference will not succeed, but other references may. */
export type RefusalNature =
    | "temporary"
    | "permanent"
    | "permanent_for_reference";

export type RefusalKind = "refused" | "unavailable";

export type RefusalEntry = {
    readonly defaultKind: RefusalKind;
    readonly nature: RefusalNature;
    readonly diagnostic: string;
};

export type RefusalOutcome<Kind extends RefusalKind, Code extends string> = {
    kind: Kind;
    code: Code;
} & Record<string, unknown>;

export type RefusalCatalog<Entries extends Record<string, RefusalEntry>> = {
    readonly entries: Entries;
    readonly codes: readonly (keyof Entries & string)[];
    has(code: string): code is keyof Entries & string;
    diagnostic(code: string): string | undefined;
    entry(code: string): RefusalEntry | undefined;
    outcome<K extends keyof Entries & string>(
        code: K,
        extra?: Record<string, unknown>,
    ): RefusalOutcome<Entries[K]["defaultKind"], K>;
    unavailable<K extends keyof Entries & string>(
        code: K,
        extra?: Record<string, unknown>,
    ): RefusalOutcome<"unavailable", K>;
    refused<K extends keyof Entries & string>(
        code: K,
        extra?: Record<string, unknown>,
    ): RefusalOutcome<"refused", K>;
};

/** Extracts the literal refusal code union owned by a catalog. */
export type RefusalCatalogCode<C> =
    C extends RefusalCatalog<infer Entries> ? keyof Entries & string : never;

/** Builds a closed, typed refusal catalog from literal entries. */
export function defineRefusalCatalog<
    const Entries extends Record<string, RefusalEntry>,
>(entries: Entries): RefusalCatalog<Entries> {
    const frozen = Object.freeze({ ...entries }) as Entries;
    const codes = Object.freeze(
        Object.keys(frozen),
    ) as readonly (keyof Entries & string)[];
    const codeSet = new Set<string>(codes);
    const has = (code: string): code is keyof Entries & string =>
        codeSet.has(code);
    const entry = (code: string): RefusalEntry | undefined =>
        has(code) ? frozen[code] : undefined;
    return {
        entries: frozen,
        codes,
        has,
        entry,
        diagnostic(code: string): string | undefined {
            return entry(code)?.diagnostic;
        },
        outcome<K extends keyof Entries & string>(
            code: K,
            extra?: Record<string, unknown>,
        ): RefusalOutcome<Entries[K]["defaultKind"], K> {
            const spec = frozen[code] as Entries[K];
            return {
                kind: spec.defaultKind,
                code,
                ...extra,
            } as RefusalOutcome<Entries[K]["defaultKind"], K>;
        },
        unavailable<K extends keyof Entries & string>(
            code: K,
            extra?: Record<string, unknown>,
        ): RefusalOutcome<"unavailable", K> {
            return {
                kind: "unavailable" as const,
                code,
                ...extra,
            } as RefusalOutcome<"unavailable", K>;
        },
        refused<K extends keyof Entries & string>(
            code: K,
            extra?: Record<string, unknown>,
        ): RefusalOutcome<"refused", K> {
            return {
                kind: "refused" as const,
                code,
                ...extra,
            } as RefusalOutcome<"refused", K>;
        },
    };
}
