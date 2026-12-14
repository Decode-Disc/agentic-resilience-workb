import { spawnSync } from "node:child_process";
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";

const root = process.cwd();
const assertionChains = `declare const input: unknown;
declare function inspect(value: unknown): unknown;
export const direct = input as unknown as string;
export const parenthesized = (input as unknown) as string;
export const angle = <string><unknown>input;
export const mixed = (<unknown>input) as string;
export const reverse = <string>(input as unknown);
export const deep = (((input as unknown))) as string;
export const single = input as string;
export const nested = inspect(input as string) as string;
export const constant = ({ value: 1 } as const) as const;
export const deepConstant = ((({ value: 1 } as const))) as const;
`;

function lintFixture(parent: string, input: string) {
    // Biome stdin emits source instead of plugin diagnostics. An isolated config
    // copy preserves real overrides without creating loadable Convex modules.
    const directory = mkdtempSync(join(tmpdir(), "biome-admission-"));
    const config = JSON.parse(readFileSync(join(root, "biome.json"), "utf8"));
    config.vcs.enabled = false;
    for (const override of config.overrides)
        if (override.plugins)
            override.plugins = override.plugins.map((path: string) =>
                join(root, path),
            );
    const file = join(
        directory,
        parent.endsWith(".ts") ? parent : `${parent}/fixture.ts`,
    );
    try {
        writeFileSync(join(directory, "biome.json"), JSON.stringify(config));
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, input);
        const result = spawnSync(
            join(root, "node_modules/.bin/biome"),
            ["lint", file, "--reporter=json", "--max-diagnostics=none"],
            { cwd: directory, encoding: "utf8" },
        );
        if (result.error) throw result.error;
        const report: {
            diagnostics: Array<{
                category: string;
                severity: string;
                location: { start: { line: number } };
            }>;
        } = JSON.parse(result.stdout);
        return {
            status: result.status,
            diagnostics: report.diagnostics.filter(
                (item) => item.category === "plugin",
            ),
        };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

test("reports the same assertion chains as errors in application code and warnings in tests", () => {
    const production = lintFixture("src", assertionChains);
    const tests = lintFixture("src/__tests__", assertionChains);
    expect(production.status).toBe(1);
    expect(tests.status).toBe(0);
    expect(
        production.diagnostics.map((item) => [
            item.location.start.line,
            item.severity,
        ]),
    ).toEqual([3, 4, 5, 6, 7, 8].map((line) => [line, "error"]));
    expect(
        tests.diagnostics.map((item) => [
            item.location.start.line,
            item.severity,
        ]),
    ).toEqual([3, 4, 5, 6, 7, 8].map((line) => [line, "warning"]));
});

const definitionVersions = `declare function getAgentDefinition(id: string, version?: number): { version: number };
declare function expect(value: unknown): Record<string, (expected: unknown) => void>;
declare const currentVersions: Record<string, number>;
declare const version: number;
expect(getAgentDefinition("workbench_v1").version).toBe(21);
expect(getAgentDefinition("sources_v1")).toMatchObject({ version: 10 });
const current = getAgentDefinition("workbench_v1");
expect(current.version).toEqual(21);
for (const id of ["sources_v1"]) { const resolved = getAgentDefinition(id); expect(resolved.version).toStrictEqual(11); }
expect(getAgentDefinition("workbench_v1", version).version).toBe(21);
const pinned = getAgentDefinition("sources_v1", 10);
expect(pinned).toMatchObject({ version: 10 });
expect(getAgentDefinition("workbench_v1").version).toBe(currentVersions.workbench_v1);
expect(getAgentDefinition("workbench_v1").version).toBeGreaterThan(8);
const mission = { definitionVersion: 5, version: 5 };
expect(mission.version).toBe(5);
`;

test("tests cannot assert or pin the current agent definition version as a literal; stored-record stamps may read the registry", () => {
    const result = lintFixture("src/__tests__", definitionVersions);
    expect(result.status).toBe(1);
    expect(
        result.diagnostics.map((item) => [
            item.location.start.line,
            item.severity,
        ]),
    ).toEqual([5, 6, 8, 9, 10, 11].map((line) => [line, "error"]));
});

const visitorLookups = `declare const db: { query(table: string): { withIndex(name: string, range?: unknown): unknown } };
export const direct = db.query("visitors").withIndex("by_auth_user_id", () => null);
export const multiline = db
    .query("visitors")
    .withIndex("by_auth_user_id", () => null);
const indexName = "by_auth_user_id";
export const computed = db.query("visitors").withIndex(indexName, () => null);
export const contexts = db.query("browserTestContexts").withIndex("by_auth_user_id_and_status", () => null);
`;

test("literal visitor indexes are flagged outside the admission owner; computed names are not", () => {
    expect(
        lintFixture("convex/runWorkspace.ts", visitorLookups).diagnostics,
    ).toEqual([]);
    const result = lintFixture("convex/visitors.ts", visitorLookups);
    expect(
        lintFixture("convex/invitations.ts", visitorLookups).diagnostics.map(
            (item) => [item.location.start.line, item.severity],
        ),
    ).toEqual([
        [2, "error"],
        [3, "error"],
    ]);
    expect(result.status).toBe(1);
    expect(
        result.diagnostics.map((item) => [
            item.location.start.line,
            item.severity,
        ]),
    ).toEqual([
        [2, "error"],
        [3, "error"],
    ]);
    expect(lintFixture("src/__tests__", visitorLookups).diagnostics).toEqual(
        [],
    );
});
