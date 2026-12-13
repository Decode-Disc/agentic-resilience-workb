import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";

test("the real architecture checker rejects aliases, protected writes and private receipts", async () => {
    const { checkExecutionBoundaries } = await import(
        /* @vite-ignore */ pathToFileURL(
            resolve("scripts/check-execution-boundaries.ts"),
        ).href
    );
    const root = mkdtempSync(join(tmpdir(), "execution-boundaries-"));
    const cases: Record<string, string> = {
        imported:
            'import { recordResult as write } from "@convex/execution/operations"; export const x = write;',
        generated:
            'import { internal as executor } from "@convex/_generated/api"; const op = executor.execution.operations; const write = op.recordResult; export const x = write;',
        shadowed:
            'import { internal as api } from "@convex/_generated/api"; export function bad() { const target = api.execution.operations; return target.recordResult; } export function ordinary() { const target = { recordResult: "ordinary" }; return target.recordResult; }',
        namespace:
            'import * as executor from "@convex/execution/operations"; export const x = executor["recordResult"];',
        accounting:
            'export function x(ctx: unknown, id: unknown) { return ctx.db.patch(id, { progressKeys: ["fake"], noProgressTurns: 0 }); }',
        recovery:
            "export function x(ctx: unknown, id: unknown) { return ctx.db.patch(id, { recoveryRead: undefined }); }",
        hiddenWrite:
            "export function x(ctx: unknown, id: unknown) { const update = { historyRead: {} }; const save = ctx.db.patch; return save(id, update); }",
        receipt:
            'export const execute = () => ({ outcome: {kind:"success",valueJson:"{}"}, historyRead: {version:1,fragmentIds:[]} });',
        computed:
            "export function x(ctx: unknown, id: unknown, key: string) { return ctx.db.patch(id, {[key]:0}); }",
        directTable:
            'export function x(ctx: unknown) { return ctx.db.insert("agentOperationRequests", {status:"completed"}); }',
        retainedTextStage:
            'import { stageRetainedText as save } from "@convex/execution/retainedText"; export const x = save;',
        retainedTextWrite:
            'export function x(ctx: unknown) { return ctx.db.insert("retainedTextFragments", {textId:"foreign",index:0,content:"forged"}); }',
        providerReceiptOwner:
            'import { internal } from "@convex/_generated/api"; export const receipt = internal.execution.providerCallReceipts.requestBilling;',
        localExecutorOwner:
            'import { internal } from "@convex/_generated/api"; export const execute = internal.execution.operations.executeLocal;',
        misplacedRuntime:
            'import { x } from "./allowed"; "use node"; export const value = x;',
        parenthesizedRuntime: '("use node"); export const value = 1;',
    };
    try {
        mkdirSync(join(root, "convex/domain"), { recursive: true });
        writeFileSync(
            join(root, "tsconfig.json"),
            JSON.stringify({
                compilerOptions: {
                    target: "ESNext",
                    module: "ESNext",
                    skipLibCheck: true,
                },
                include: ["convex/**/*.ts"],
            }),
        );
        for (const [name, code] of Object.entries(cases))
            writeFileSync(join(root, `convex/domain/${name}.ts`), code);
        writeFileSync(
            join(root, "convex/domain/allowed.ts"),
            '"use node"; import type { Doc } from "@convex/_generated/dataModel"; import { retainOperationEffect } from "@convex/execution/operations"; export const x = retainOperationEffect; export const read = (ctx:unknown) => ctx.db.get("id");',
        );
        const findings = checkExecutionBoundaries(root);
        const expectedRules: Record<string, string[]> = {
            imported: ["executor-owner"],
            generated: ["executor-owner", "plain-module-internal-ref"],
            shadowed: ["executor-owner"],
            namespace: ["executor-owner"],
            accounting: ["field-owner"],
            recovery: ["field-owner"],
            hiddenWrite: ["private-receipt", "field-owner"],
            receipt: ["private-receipt"],
            computed: ["unresolved-write"],
            directTable: ["table-owner"],
            retainedTextStage: ["executor-owner"],
            retainedTextWrite: ["table-owner"],
            providerReceiptOwner: [
                "executor-owner",
                "plain-module-internal-ref",
            ],
            localExecutorOwner: ["executor-owner", "plain-module-internal-ref"],
            misplacedRuntime: ["runtime-directive"],
            parenthesizedRuntime: ["runtime-directive"],
        };
        for (const name of Object.keys(cases)) {
            const actual = findings.filter(
                (finding: { file: string }) =>
                    finding.file === `convex/domain/${name}.ts`,
            );
            expect(actual, name).not.toHaveLength(0);
            expect(
                new Set(
                    actual.map((finding: { rule: string }) => finding.rule),
                ),
                name,
            ).toEqual(new Set(expectedRules[name]));
            expect(
                actual.every((finding: { line: number }) => finding.line === 1),
                name,
            ).toBe(true);
        }
        expect(
            findings.filter((f: { file: string }) =>
                f.file.endsWith("allowed.ts"),
            ),
        ).toEqual([]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("execution import tiers distinguish heavy dependencies, runtime Zod, and type imports", async () => {
    const { checkExecutionBoundaries } = await import(
        /* @vite-ignore */ pathToFileURL(
            resolve("scripts/check-execution-boundaries.ts"),
        ).href
    );
    const root = mkdtempSync(join(tmpdir(), "execution-imports-"));
    try {
        mkdirSync(join(root, "convex/execution"), { recursive: true });
        writeFileSync(join(root, "tsconfig.json"), "{}");
        writeFileSync(
            join(root, "convex/execution/piStore.ts"),
            'export { value } from "./bridge"; import type { ZodType } from "zod";',
        );
        writeFileSync(
            join(root, "convex/execution/bridge.ts"),
            'export { type ZodType, z as value } from "zod";',
        );
        writeFileSync(
            join(root, "convex/execution/operations.ts"),
            'import "./tier2"; import { z } from "zod"; export const runtime = z;',
        );
        writeFileSync(
            join(root, "convex/execution/tier2.ts"),
            'export { Type } from "@earendil-works/pi-ai"; import type { Doc } from "@convex/schema";',
        );
        writeFileSync(
            join(root, "convex/execution/piControlReads.ts"),
            'import { v } from "convex/values"; import { format } from "date-fns"; export const ok = [v, format];',
        );
        writeFileSync(
            join(root, "convex/execution/piControl.ts"),
            'import value = require("./bridge"); import("./missing"); import(String(value));',
        );
        expect(checkExecutionBoundaries(root)).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    file: "convex/execution/piStore.ts",
                    rule: "execution-import",
                    message: expect.stringMatching(/bridge.*zod/),
                }),
                expect.objectContaining({
                    file: "convex/execution/operations.ts",
                    rule: "execution-import",
                    message: expect.stringMatching(/tier2.*pi-ai/),
                }),
                expect.objectContaining({
                    file: "convex/execution/piControlReads.ts",
                    rule: "execution-import",
                    message: expect.stringMatching(/date-fns/),
                }),
                expect.objectContaining({
                    file: "convex/execution/piControl.ts",
                    rule: "execution-import",
                    message: expect.stringMatching(/import equals/),
                }),
                expect.objectContaining({
                    file: "convex/execution/piControl.ts",
                    rule: "execution-import",
                    message: expect.stringMatching(/unresolved.*missing/),
                }),
                expect.objectContaining({
                    file: "convex/execution/piControl.ts",
                    rule: "execution-import",
                    message: expect.stringMatching(/non-literal/),
                }),
            ]),
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a plain Convex module cannot export an internal-derived const", async () => {
    const { checkExecutionBoundaries } = await import(
        /* @vite-ignore */ pathToFileURL(
            resolve("scripts/check-execution-boundaries.ts"),
        ).href
    );
    const root = mkdtempSync(join(tmpdir(), "plain-module-api-"));
    const cases: Record<string, string> = {
        direct: 'import { internal } from "@convex/_generated/api"; export const ref = internal.evidenceWorkflow.run;',
        aliased:
            'import { internal as executor } from "@convex/_generated/api"; const target = executor.evidenceWorkflow; export const ref = target.run;',
        nested: 'import { internal } from "@convex/_generated/api"; export const refs = { run: internal.evidenceWorkflow.run };',
        typed: 'import { internal } from "@convex/_generated/api"; export const ref: typeof internal.evidenceWorkflow.run = undefined as never;',
        registered:
            'import { internal } from "@convex/_generated/api"; import { internalMutation } from "./_generated/server"; export const ref = internal.evidenceWorkflow.run; export const run = internalMutation({ args: {}, handler: async () => { await Promise.resolve(internal.evidenceWorkflow.run); } });',
        bodyOnly:
            'import { internal } from "@convex/_generated/api"; export function read() { return internal.evidenceWorkflow.run; }',
        localValue:
            'import { internal } from "@convex/_generated/api"; const local = { run: "ordinary" }; export const ref = local.run;',
    };
    const forbidden = new Set(["direct", "aliased", "nested", "typed"]);
    try {
        mkdirSync(join(root, "convex"), { recursive: true });
        writeFileSync(join(root, "tsconfig.json"), "{}");
        for (const [name, code] of Object.entries(cases))
            writeFileSync(join(root, `convex/${name}.ts`), code);
        const findings = checkExecutionBoundaries(root).filter(
            (finding: { rule: string }) =>
                finding.rule === "plain-module-internal-ref",
        );
        for (const name of Object.keys(cases)) {
            const actual = findings.filter(
                (finding: { file: string }) =>
                    finding.file === `convex/${name}.ts`,
            );
            expect(actual.length > 0, name).toBe(forbidden.has(name));
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("the extracted adoption owner keeps exactly its moved execution allowances", async () => {
    const { checkExecutionBoundaries } = await import(
        /* @vite-ignore */ pathToFileURL(
            resolve("scripts/check-execution-boundaries.ts"),
        ).href
    );
    const root = mkdtempSync(join(tmpdir(), "adoption-allowances-"));
    const body = `import { internal } from "@convex/_generated/api";
export function adopt(ctx: unknown, id: unknown) {
    const request = internal.execution.operations.persistOperationRequest;
    return {
        request,
        updated: ctx.db.patch(id, { noProgressTurns: 1, recoveryRead: undefined, lastSettledInvocationId: "id" }),
    };
}`;
    try {
        mkdirSync(join(root, "convex/execution"), { recursive: true });
        writeFileSync(join(root, "tsconfig.json"), "{}");
        writeFileSync(
            join(root, "convex/execution/invocationResponseAdoption.ts"),
            body,
        );
        writeFileSync(join(root, "convex/execution/unrelatedSibling.ts"), body);
        writeFileSync(
            join(root, "convex/execution/invocationLifecycle.ts"),
            'import { adopt } from "./invocationResponseAdoption"; export const run = adopt;',
        );
        const findings = checkExecutionBoundaries(root);
        const owner = findings.filter(
            (finding: { file: string }) =>
                finding.file ===
                "convex/execution/invocationResponseAdoption.ts",
        );
        expect(owner.map(({ rule }: { rule: string }) => rule)).not.toContain(
            "executor-owner",
        );
        expect(owner.map(({ rule }: { rule: string }) => rule)).not.toContain(
            "field-owner",
        );
        const sibling = findings.filter(
            (finding: { file: string }) =>
                finding.file === "convex/execution/unrelatedSibling.ts",
        );
        expect(
            new Set(sibling.map(({ rule }: { rule: string }) => rule)),
        ).toEqual(new Set(["executor-owner", "field-owner"]));
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("Tier 2 traversal reaches a heavy dependency behind the adoption owner", async () => {
    const { checkExecutionBoundaries } = await import(
        /* @vite-ignore */ pathToFileURL(
            resolve("scripts/check-execution-boundaries.ts"),
        ).href
    );
    const root = mkdtempSync(join(tmpdir(), "adoption-tier2-"));
    try {
        mkdirSync(join(root, "convex/execution"), { recursive: true });
        writeFileSync(join(root, "tsconfig.json"), "{}");
        writeFileSync(
            join(root, "convex/execution/invocationLifecycle.ts"),
            'import { adopt } from "./invocationResponseAdoption"; export const run = adopt;',
        );
        writeFileSync(
            join(root, "convex/execution/invocationResponseAdoption.ts"),
            'export { value } from "./heavyBridge";',
        );
        writeFileSync(
            join(root, "convex/execution/heavyBridge.ts"),
            'export { value } from "@earendil-works/pi-ai";',
        );
        expect(checkExecutionBoundaries(root)).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    file: "convex/execution/invocationLifecycle.ts",
                    rule: "execution-import",
                    message: expect.stringMatching(
                        /invocationResponseAdoption.*heavyBridge.*pi-ai/,
                    ),
                }),
            ]),
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
