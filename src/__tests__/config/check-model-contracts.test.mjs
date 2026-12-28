import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { API } from "typescript/unstable/sync";
import {
    checkErrorConstructorsInSource,
    checkModelContracts,
    checkOperationNamesInSource,
    checkRefusalCodesInSource,
    checkStructuredOutputContractInSource,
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
        const checkers = new Map();
        for (const [name, path] of paths) {
            const project = snapshot.getDefaultProjectForFile(path);
            const source = project?.program.getSourceFile(path);
            assert.ok(source, `cannot parse synthetic ${name}.ts`);
            sources.set(name, source);
            if (project) checkers.set(name, project.checker);
        }
        return run(sources, checkers);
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

test("authoredContent resolves contract field markers and rejects raw technical names", () => {
    const sets = {
        root: "/authored",
        bound: new Map([["workbench-framing", new Set(["adjust_framing"])]]),
        shared: new Set(),
        all: new Set(["adjust_framing", "read_in_context"]),
        fieldNames: new Set(["public"]),
    };
    const render = (content) =>
        authoredContent(content, "/authored/workbench-framing/SKILL.md", sets);
    assert.equal(
        render(
            "`{{state:framing.questionCapacity}}`, `{{input:adjust_framing.content.questions.candidateIds}}`, `{{input:adjust_framing.eventBasis.kind=unresolved_event}}`",
        ),
        "`questionCapacity`, `candidateIds`, `unresolved_event`",
    );
    for (const malformed of [
        "{{state:framing.questionCapacity}",
        "{{state:questionCapacity.}}",
        "{{field:questionCapacity}}",
        "{{input:adjust_framing}}",
    ])
        assert.throws(() => render(malformed), /Malformed/, malformed);
    assert.throws(
        () => render("{{result:read_in_context.nextReference}}"),
        /not a registered operation/,
    );
    for (const raw of [
        "within questionCapacity",
        "under unresolved_event",
        "a `public` basis",
    ])
        assert.throws(() => render(raw), /raw contract name/, raw);
    for (const prose of ["a public basis", "Question `ordering`"])
        assert.equal(render(prose), prose);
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

test("rule 3 rejects unchecked error-code casts, aliased imports, literal/template persistedExecutionError codes, and raw ConvexError outside owners", () => {
    withSources(
        {
            castExecutionError:
                "type ExecutionErrorCode = string; declare const raw: string; declare function executionError(code: ExecutionErrorCode): Error; export const e = executionError(raw as ExecutionErrorCode);",
            castBuildRefusal:
                'type CatalogRefusalCode = string; declare const raw: string; declare function buildOperationRefusal(kind: string, code: CatalogRefusalCode): unknown; export const r = buildOperationRefusal("refused", raw as CatalogRefusalCode);',
            castNever:
                "declare const raw: string; declare function sourcePreparationError(code: string): Error; export const e = sourcePreparationError(raw as never);",
            castChained:
                'declare const raw: string; declare function executionError(code: string): Error; export const e = executionError(raw as unknown as "stale_execution");',
            castAngleBracket:
                "type ExecutionErrorCode = string; declare const raw: string; declare function executionError(code: ExecutionErrorCode): Error; export const e = executionError(<ExecutionErrorCode>raw);",
            castLocalVar:
                "type ExecutionErrorCode = string; declare const raw: string; declare function executionError(code: ExecutionErrorCode): Error; const code = raw as ExecutionErrorCode; export const e = executionError(code);",
            aliasedImportCast:
                'import { executionError as executionFailure } from "@convex/execution/errors"; declare const raw: string; export const e = executionFailure(raw as "stale_execution");',
            literalPersisted:
                'declare function persistedExecutionError(code: string | undefined, fallback: string): Error; export const e = persistedExecutionError("uncatalogued_code", "mission_blocked");',
            templatePersisted:
                // biome-ignore lint/suspicious/noTemplateCurlyInString: synthetic source text under test
                'declare const status: string; declare function persistedExecutionError(code: string | undefined, fallback: string): Error; export const e = persistedExecutionError(`mission_${status}`, "mission_blocked");',
            fallbackCastPersisted:
                'declare const raw: string | undefined; declare function persistedExecutionError(code: string | undefined, fallback: string): Error; export const e = persistedExecutionError(raw, raw as "mission_blocked");',
            rawConvexError:
                'declare class ConvexError extends Error { constructor(data: unknown); } export const e = new ConvexError({ code: "uncatalogued_code" });',
            rawNonObjectConvexError:
                'declare class ConvexError extends Error { constructor(data: unknown); } export const e = new ConvexError("uncatalogued_code");',
            aliasedConvexError:
                'import { ConvexError as CE } from "convex/values"; export const e = new CE({ code: "uncatalogued_code" });',
            allowedOwner:
                'declare class ConvexError extends Error { constructor(data: unknown); } export const e = new ConvexError({ code: "mission_blocked" });',
            allowedDynamicPersisted:
                'declare const raw: string | undefined; declare function persistedExecutionError(code: string | undefined, fallback: string): Error; export const e = persistedExecutionError(raw, "mission_blocked");',
            allowedAsConst:
                'declare function executionError(code: string): Error; export const e = executionError("stale_execution" as const);',
        },
        (sources) => {
            for (const name of [
                "castExecutionError",
                "castBuildRefusal",
                "castNever",
                "castChained",
                "castAngleBracket",
                "castLocalVar",
                "aliasedImportCast",
                "fallbackCastPersisted",
            ]) {
                assert.equal(
                    checkErrorConstructorsInSource(
                        sources.get(name),
                        "convex/domain/foo.ts",
                    )[0]?.rule,
                    "unchecked-error-code-cast",
                    name,
                );
            }
            for (const name of ["literalPersisted", "templatePersisted"]) {
                assert.equal(
                    checkErrorConstructorsInSource(
                        sources.get(name),
                        "convex/domain/foo.ts",
                    )[0]?.rule,
                    "persisted-error-literal-code",
                    name,
                );
            }
            for (const name of [
                "rawConvexError",
                "rawNonObjectConvexError",
                "aliasedConvexError",
            ]) {
                assert.equal(
                    checkErrorConstructorsInSource(
                        sources.get(name),
                        "convex/domain/foo.ts",
                    )[0]?.rule,
                    "raw-convex-error-code",
                    name,
                );
            }
            assert.deepEqual(
                checkErrorConstructorsInSource(
                    sources.get("allowedOwner"),
                    "convex/execution/errors.ts",
                ),
                [],
            );
            assert.deepEqual(
                checkErrorConstructorsInSource(
                    sources.get("allowedDynamicPersisted"),
                    "convex/domain/foo.ts",
                ),
                [],
            );
            assert.deepEqual(
                checkErrorConstructorsInSource(
                    sources.get("allowedAsConst"),
                    "convex/domain/foo.ts",
                ),
                [],
            );
        },
    );
});

test("rule 3 does not flag a clean same-name local in another function for a cast-bound local elsewhere", () => {
    withSources(
        {
            crossFunction: [
                "type ExecutionErrorCode = string;",
                "declare const raw: string;",
                "declare function executionError(code: ExecutionErrorCode): Error;",
                "export function fromCast() { const code = raw as ExecutionErrorCode; return executionError(code); }",
                'export function fromClean() { const code: ExecutionErrorCode = "stale_execution"; return executionError(code); }',
            ].join("\n"),
            ternaryCondition: [
                "declare const raw: string;",
                "declare function executionError(code: string): Error;",
                "const flag = raw as unknown as boolean;",
                'export const e = executionError(flag ? "stale_execution" : "not_authorized");',
            ].join("\n"),
            ternaryBranch: [
                "type ExecutionErrorCode = string;",
                "declare const raw: string;",
                "declare function executionError(code: ExecutionErrorCode): Error;",
                "declare const flag: boolean;",
                'const code = raw as ExecutionErrorCode; export const e = executionError(flag ? code : "not_authorized");',
            ].join("\n"),
            propertyAccessName: [
                "type ExecutionErrorCode = string;",
                "declare const raw: string;",
                "declare function executionError(code: ExecutionErrorCode): Error;",
                "declare const holder: { code: ExecutionErrorCode };",
                "const code = raw as ExecutionErrorCode; export const e = executionError(holder.code);",
            ].join("\n"),
        },
        (sources, checkers) => {
            for (const useChecker of [false, true]) {
                const label = useChecker ? "checker" : "lexical";
                const checkerFor = (name) =>
                    useChecker ? checkers.get(name) : undefined;
                const cross = checkErrorConstructorsInSource(
                    sources.get("crossFunction"),
                    "convex/domain/foo.ts",
                    checkerFor("crossFunction"),
                );
                assert.equal(cross.length, 1, `crossFunction/${label}`);
                assert.equal(
                    cross[0].rule,
                    "unchecked-error-code-cast",
                    `crossFunction/${label}`,
                );
                assert.equal(cross[0].line, 4, `crossFunction/${label}`);
                assert.deepEqual(
                    checkErrorConstructorsInSource(
                        sources.get("ternaryCondition"),
                        "convex/domain/foo.ts",
                        checkerFor("ternaryCondition"),
                    ),
                    [],
                    `ternaryCondition/${label}`,
                );
                const branch = checkErrorConstructorsInSource(
                    sources.get("ternaryBranch"),
                    "convex/domain/foo.ts",
                    checkerFor("ternaryBranch"),
                );
                assert.equal(branch.length, 1, `ternaryBranch/${label}`);
                assert.equal(
                    branch[0].rule,
                    "unchecked-error-code-cast",
                    `ternaryBranch/${label}`,
                );
                assert.deepEqual(
                    checkErrorConstructorsInSource(
                        sources.get("propertyAccessName"),
                        "convex/domain/foo.ts",
                        checkerFor("propertyAccessName"),
                    ),
                    [],
                    `propertyAccessName/${label}`,
                );
            }
        },
    );
});

test("rule 3 flags literal codes behind ?? and || in persistedExecutionError", () => {
    withSources(
        {
            nullishLiteral:
                'declare const raw: string | undefined; declare function persistedExecutionError(code: string | undefined, fallback: string): Error; export const e = persistedExecutionError(raw ?? "uncatalogued_code", "mission_blocked");',
            orLiteral:
                'declare const raw: string; declare function persistedExecutionError(code: string | undefined, fallback: string): Error; export const e = persistedExecutionError(raw || "uncatalogued_code", "mission_blocked");',
            nullishDynamic:
                'declare const raw: string | undefined; declare const fallbackCode: string; declare function persistedExecutionError(code: string | undefined, fallback: string): Error; export const e = persistedExecutionError(raw ?? fallbackCode, "mission_blocked");',
        },
        (sources) => {
            for (const name of ["nullishLiteral", "orLiteral"]) {
                const findings = checkErrorConstructorsInSource(
                    sources.get(name),
                    "convex/domain/foo.ts",
                );
                assert.equal(findings.length, 1, name);
                assert.equal(
                    findings[0].rule,
                    "persisted-error-literal-code",
                    name,
                );
                assert.match(findings[0].message, /uncatalogued_code/, name);
            }
            assert.deepEqual(
                checkErrorConstructorsInSource(
                    sources.get("nullishDynamic"),
                    "convex/domain/foo.ts",
                ),
                [],
            );
        },
    );
});

test("checkModelContracts flags a defineRefusalCatalog file missing from refusalCodes.ts imports", () => {
    const root = mkdtempSync(join(tmpdir(), "check-model-contracts-catalog-"));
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
                "export const OPERATION_NAME_VALUES = [READ_IN_CONTEXT] as const;",
            ].join("\n"),
        );
        write(
            "convex/domain/seenRefusals.ts",
            "declare function defineRefusalCatalog(entries: Record<string, unknown>): unknown; export const seenCatalog = defineRefusalCatalog({});",
        );
        write(
            "convex/domain/missingRefusals.ts",
            "declare function defineRefusalCatalog(entries: Record<string, unknown>): unknown; export const missingCatalog = defineRefusalCatalog({});",
        );
        write(
            "convex/execution/refusalCodes.ts",
            [
                'import type { seenCatalog } from "@convex/domain/seenRefusals";',
                "export type SeenCatalog = typeof seenCatalog;",
            ].join("\n"),
        );
        const findings = checkModelContracts(root);
        const missing = findings.filter(
            (finding) => finding.rule === "missing-refusal-catalog-import",
        );
        assert.equal(missing.length, 1, JSON.stringify(findings));
        assert.equal(missing[0].file, "convex/execution/refusalCodes.ts");
        assert.match(missing[0].message, /convex\/domain\/missingRefusals\.ts/);
        assert.ok(
            !missing.some((finding) => /seenRefusals/.test(finding.message)),
            JSON.stringify(missing),
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("structured-output entry points require the shared response-contract middleware", () => {
    withSources(
        {
            unpaired:
                'import { generateText, Output } from "ai"; export const run = () => generateText({ output: Output.object({ schema: {} }) });',
            renamed:
                'import { generateObject as structured } from "ai"; export { structured };',
            namespace:
                'import * as ai from "ai"; export const run = ai.generateText;',
            paired: [
                'import { Output } from "ai";',
                'import { responseContractMiddleware } from "../convex/integrations/responseContract.ts";',
                "export const parts = [Output, responseContractMiddleware];",
            ].join("\n"),
            typeOnly:
                'import type { Output } from "ai"; export type Shape = Output;',
            unrelated:
                'import { generateText, tool } from "ai"; export const parts = [generateText, tool];',
        },
        (sources) => {
            const findingsFor = (name) =>
                checkStructuredOutputContractInSource(
                    sources.get(name),
                    `scripts/${name}.ts`,
                ).map(({ rule, line, message }) => ({
                    rule,
                    line,
                    entryPoint: message.split(" from ")[0],
                }));
            const rule = "structured-output-without-response-contract";
            assert.deepEqual(findingsFor("unpaired"), [
                { rule, line: 1, entryPoint: "Output" },
            ]);
            assert.deepEqual(findingsFor("renamed"), [
                { rule, line: 1, entryPoint: "generateObject" },
            ]);
            assert.deepEqual(findingsFor("namespace"), [
                { rule, line: 1, entryPoint: "* as ai" },
            ]);
            assert.deepEqual(findingsFor("paired"), []);
            assert.deepEqual(findingsFor("typeOnly"), []);
            assert.deepEqual(findingsFor("unrelated"), []);
        },
    );
});
