import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { API } from "typescript/unstable/sync";
import {
    checkModelContracts,
    checkOperationNamesInSource,
    checkRefusalCodesInSource,
    operationNamesFromSource,
} from "../../../scripts/check-model-contracts.ts";
import { authoredContent } from "../../../scripts/sync-agent-skills.ts";

const OPERATION_NAMES = [
    "read_in_context",
    "acquire_document",
    "submit_completion",
    "read",
];

/** Parse synthetic snippets through the TypeScript sync API, mirroring the guard's own project loading. */
function withSources(snippets, run) {
    const root = mkdtempSync(join(tmpdir(), "check-model-contracts-"));
    const api = new API({ cwd: root });
    try {
        writeFileSync(
            join(root, "tsconfig.json"),
            JSON.stringify({
                compilerOptions: {
                    target: "ESNext",
                    module: "ESNext",
                    allowJs: true,
                },
                include: ["**/*.ts"],
            }),
        );
        const paths = new Map();
        for (const [name, text] of Object.entries(snippets)) {
            const path = join(root, `${name}.ts`);
            mkdirSync(join(root), { recursive: true });
            writeFileSync(path, text);
            paths.set(name, path);
        }
        const snapshot = api.updateSnapshot({ openFiles: [...paths.values()] });
        const sources = new Map();
        for (const [name, path] of paths) {
            const source = snapshot
                .getDefaultProjectForFile(path)
                ?.program.getSourceFile(path);
            assert.ok(source, `cannot parse synthetic ${name}.ts`);
            sources.set(name, source);
        }
        return run(sources);
    } finally {
        api.close();
        rmSync(root, { recursive: true, force: true });
    }
}

test("canonical operation names are read from operationNames.ts through the AST", () => {
    withSources(
        {
            operationNames: [
                'export const READ_IN_CONTEXT = "read_in_context" as const;',
                'export const SKILL_READ = "read" as const;',
                'export const SUBMIT_COMPLETION_TOOL = "submit_completion" as const;',
                "export const OPERATION_NAME_VALUES = [READ_IN_CONTEXT, SKILL_READ, SUBMIT_COMPLETION_TOOL] as const;",
            ].join("\n"),
        },
        (sources) => {
            assert.deepEqual(
                operationNamesFromSource(sources.get("operationNames")),
                ["read_in_context", "read", "submit_completion"],
            );
        },
    );
});

test("rule 1 rejects hand-written operation names in model-visible strings", () => {
    withSources(
        {
            snakeCase: 'export const text = "Call read_in_context now";',
            submitCompletion:
                'export const text = "Finish with submit_completion alone";',
            backtickRead:
                'export const text = "Use the `read` tool carefully";',
            readTool: 'export const text = "Use the read tool to open it";',
            templateChunk:
                // biome-ignore lint/suspicious/noTemplateCurlyInString: synthetic source text under test
                'export const x = "value"; export const text = `Call ${x} read_in_context now`;',
        },
        (sources) => {
            const findingsFor = (name) =>
                checkOperationNamesInSource(
                    sources.get(name),
                    `${name}.ts`,
                    OPERATION_NAMES,
                );
            for (const [name, operation] of [
                ["snakeCase", "read_in_context"],
                ["submitCompletion", "submit_completion"],
                ["templateChunk", "read_in_context"],
            ]) {
                const findings = findingsFor(name);
                assert.equal(findings.length, 1, name);
                assert.equal(findings[0].file, `${name}.ts`);
                assert.equal(findings[0].line, 1);
                assert.equal(findings[0].rule, "hand-written-operation-name");
                assert.match(findings[0].message, new RegExp(operation));
            }
            for (const name of ["backtickRead", "readTool"]) {
                const findings = findingsFor(name);
                assert.equal(findings.length, 1, name);
                assert.match(findings[0].message, /read/);
            }
        },
    );
});

test("rule 1 allows interpolated constants, English prose, literal validators, definitions, and discriminant comparisons", () => {
    withSources(
        {
            interpolated:
                // biome-ignore lint/suspicious/noTemplateCurlyInString: synthetic source text under test
                'declare const READ_IN_CONTEXT: "read_in_context"; export const text = `Read it with ${READ_IN_CONTEXT}`;',
            prose: 'export const text = "Read the document carefully";',
            validators:
                'declare const v: { literal(x: string): unknown }; declare const z: { literal(x: string): unknown }; export const a = v.literal("read_in_context"); export const b = z.literal("read_in_context");',
            definition:
                'declare function defineOperation(name: string, def: unknown): unknown; export const op = defineOperation("read_in_context", {});',
            discriminants:
                'declare const name: string; export const same = name === "read_in_context"; export const different = name !== "acquire_document"; export function classify(x: string) { switch (x) { case "read_in_context": return 1; default: return 0; } }',
            moduleAndPropertyNames:
                'import "./read_in_context"; export const tool = { "acquire_document": 1 };',
        },
        (sources) => {
            for (const name of sources.keys())
                assert.deepEqual(
                    checkOperationNamesInSource(
                        sources.get(name),
                        `${name}.ts`,
                        OPERATION_NAMES,
                    ),
                    [],
                    name,
                );
        },
    );
});

test("rule 2 rejects hardcoded refusal codes at OperationOutcome sites", () => {
    withSources(
        {
            objectLiteral:
                'export const out = { kind: "refused", code: "framing_fixed" };',
            unavailableLiteral:
                'export const out = { kind: "unavailable", code: "missing_configuration" };',
            buildCall:
                'declare function buildOperationRefusal(kind: string, code: string): unknown; export const out = buildOperationRefusal("unavailable", "not_authorized");',
        },
        (sources) => {
            const findingsFor = (name) =>
                checkRefusalCodesInSource(sources.get(name), `${name}.ts`);
            const object = findingsFor("objectLiteral");
            assert.equal(object.length, 1);
            assert.equal(object[0].rule, "hardcoded-refusal-code");
            assert.match(object[0].message, /framing_fixed/);
            assert.match(
                findingsFor("unavailableLiteral")[0].message,
                /missing_configuration/,
            );
            const build = findingsFor("buildCall");
            assert.equal(build.length, 1);
            assert.match(build[0].message, /not_authorized/);
        },
    );
});

test("rule 2 allows catalog helpers, dynamic codes, type literals, and the completion envelope", () => {
    withSources(
        {
            catalogHelper:
                'declare const commonRefusals: { refused(code: string): unknown }; export const out = commonRefusals.refused("not_authorized");',
            dynamicCode:
                'declare const dynamicCode: string; declare function buildOperationRefusal(kind: string, code: string): unknown; export const out = { kind: "refused", code: dynamicCode }; export const other = buildOperationRefusal("refused", dynamicCode);',
            typeLiteral:
                'export type Out = { kind: "refused"; code: "framing_fixed" };',
            otherKind:
                'export const out = { kind: "success", code: "framing_fixed" };',
            completionEnvelope:
                'declare function renderCompletionToolOutcome(outcome: unknown): string; export const text = renderCompletionToolOutcome({ kind: "refused", code: "completion_correction_required" });',
        },
        (sources) => {
            for (const name of sources.keys())
                assert.deepEqual(
                    checkRefusalCodesInSource(sources.get(name), `${name}.ts`),
                    [],
                    name,
                );
        },
    );
});

test("checkModelContracts scans included model-visible files and excludes piControl from rule 2", () => {
    const root = mkdtempSync(join(tmpdir(), "check-model-contracts-tree-"));
    try {
        writeFileSync(
            join(root, "tsconfig.json"),
            JSON.stringify({
                compilerOptions: {
                    target: "ESNext",
                    module: "ESNext",
                    allowJs: true,
                },
                include: ["convex/**/*.ts"],
            }),
        );
        const write = (file, text) => {
            mkdirSync(join(root, file, ".."), { recursive: true });
            writeFileSync(join(root, file), text);
        };
        write(
            "convex/execution/operationNames.ts",
            [
                'export const READ_IN_CONTEXT = "read_in_context" as const;',
                'export const ADJUST_FRAMING = "adjust_framing" as const;',
                "export const OPERATION_NAME_VALUES = [READ_IN_CONTEXT, ADJUST_FRAMING] as const;",
            ].join("\n"),
        );
        write(
            "convex/domain/framingProvenance.ts",
            'export const text = "Call read_in_context now";',
        );
        write(
            "convex/domain/framingChronology.ts",
            'export const text = "Update adjust_framing only if needed";',
        );
        write(
            "convex/execution/piControl.ts",
            'export const out = { kind: "refused", code: "framing_fixed" };',
        );
        write(
            "convex/domain/workbenchAgent.ts",
            'export const out = { kind: "refused", code: "framing_fixed" };',
        );
        const findings = checkModelContracts(root);
        assert.ok(
            findings.some(
                (finding) =>
                    finding.file === "convex/domain/framingProvenance.ts" &&
                    finding.rule === "hand-written-operation-name" &&
                    /read_in_context/.test(finding.message),
            ),
            JSON.stringify(findings),
        );
        assert.ok(
            findings.some(
                (finding) =>
                    finding.file === "convex/domain/framingChronology.ts" &&
                    finding.rule === "hand-written-operation-name" &&
                    /adjust_framing/.test(finding.message),
            ),
            JSON.stringify(findings),
        );
        assert.ok(
            findings.some(
                (finding) =>
                    finding.file === "convex/domain/workbenchAgent.ts" &&
                    finding.rule === "hardcoded-refusal-code",
            ),
            JSON.stringify(findings),
        );
        assert.ok(
            !findings.some(
                (finding) => finding.file === "convex/execution/piControl.ts",
            ),
            JSON.stringify(findings),
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("authoredContent validates markers against bound and shared operations", () => {
    const sets = {
        root: "/authored",
        bound: new Map([
            [
                "workbench-framing",
                new Set(["read_in_context", "adjust_framing"]),
            ],
            [
                "source-preparation",
                new Set(["read_in_context", "acquire_document"]),
            ],
        ]),
        shared: new Set(["read_in_context"]),
        all: new Set(["read_in_context", "adjust_framing", "acquire_document"]),
    };
    const skillPath = "/authored/workbench-framing/SKILL.md";
    assert.throws(
        () =>
            authoredContent("Use {{tool:read_in_context} now", skillPath, sets),
        /Malformed/,
    );
    assert.throws(
        () => authoredContent("Use {{tool:acquire_document}}", skillPath, sets),
        /not a registered operation/,
    );
    assert.throws(
        () =>
            authoredContent(
                "Use {{tool:adjust_framing}}",
                "/authored/references/note.md",
                sets,
            ),
        /not a registered operation/,
    );
    assert.throws(
        () => authoredContent("Call read_in_context now", skillPath, sets),
        /raw operation name read_in_context/,
    );
    assert.equal(
        authoredContent(
            "Use {{tool:read_in_context}} and {{tool:adjust_framing}}",
            skillPath,
            sets,
        ),
        "Use read_in_context and adjust_framing",
    );
});

test("authoredContent rejects raw common and completion operations while allowing English prose 'read'", () => {
    const skillPath = "workbench-framing/SKILL.md";
    assert.throws(
        () => authoredContent("Call submit_completion alone", skillPath),
        /raw operation name submit_completion/,
    );
    assert.throws(
        () => authoredContent("Inspect consult_mission_state first", skillPath),
        /raw operation name consult_mission_state/,
    );
    assert.throws(
        () => authoredContent("Use the `read` tool here", skillPath),
        /raw operation name read/,
    );
    assert.throws(
        () => authoredContent("Use the read tool here", skillPath),
        /raw operation name read/,
    );
    assert.equal(
        authoredContent("Read the document", skillPath),
        "Read the document",
    );
});
