import { conversationValidationDefinition } from "@convex/domain/conversationValidation";
import {
    diagnosticForDocumentary,
    documentaryRefusals,
} from "@convex/domain/documentaryRefusals";
import { executionValidationDefinition } from "@convex/domain/executionValidationAgent";
import { savedMaterialInspectionDefinition } from "@convex/domain/savedMaterialInspection";
import { sourcesDefinition } from "@convex/domain/sourcesAgent";
import { sourcesRefusals } from "@convex/domain/sourcesRefusals";
import { validationRefusals } from "@convex/domain/validationRefusals";
import { workbenchDefinition } from "@convex/domain/workbenchAgent";
import { workbenchRefusals } from "@convex/domain/workbenchRefusals";
import {
    type AgentDefinition,
    isAdmittedRefusalCode,
    modelOperationOutcome,
} from "@convex/execution/agentDefinition";
import { commonRefusals } from "@convex/execution/commonRefusals";
import { AUTHORITY_FAILURE_CODES } from "@convex/execution/errors";
import {
    type AgentOperationDefinition,
    defineOperation,
    operationsRegistry,
} from "@convex/execution/executionProtocol";
import { INTERNAL_EXECUTION_CODES } from "@convex/execution/internalExecutionCodes";
import * as operationNames from "@convex/execution/operationNames";
import {
    ACQUIRE_DOCUMENT,
    READ_IN_CONTEXT,
    SKILL_READ,
    SUBMIT_COMPLETION_TOOL,
} from "@convex/execution/operationNames";
import type { RefusalCatalog } from "@convex/execution/refusalCatalog";
import { describe, expect, it } from "vitest";
import { renderedRequestId } from "@/__tests__/setup/rendered-request";

const catalogs: readonly {
    name: string;
    catalog: RefusalCatalog<Record<string, never>>;
}[] = [
    { name: "common", catalog: commonRefusals },
    { name: "documentary", catalog: documentaryRefusals },
    { name: "workbench", catalog: workbenchRefusals },
    { name: "sources", catalog: sourcesRefusals },
    { name: "validation", catalog: validationRefusals },
] as unknown as typeof catalogs;

const GENERIC_FALLBACK =
    "This result cannot advance the mission. Inspect recorded state and the reported prerequisite before choosing another action.";

describe("refusal catalogs", () => {
    it("are pairwise disjoint across all five owners", () => {
        const seen = new Map<string, string>();
        for (const { name, catalog } of catalogs) {
            for (const code of catalog.codes) {
                expect(
                    seen.has(code),
                    `${code} owned by both ${seen.get(code)} and ${name}`,
                ).toBe(false);
                seen.set(code, name);
            }
        }
        expect(seen.size).toBeGreaterThan(80);
    });

    it("keeps internal execution codes strictly disjoint from all refusal catalogs with non-empty reasons", () => {
        const catalogCodes = new Set<string>();
        for (const { catalog } of catalogs) {
            for (const code of catalog.codes) catalogCodes.add(code);
        }
        const internalEntries = Object.entries(INTERNAL_EXECUTION_CODES);
        expect(internalEntries.length).toBeGreaterThan(0);
        for (const [code, reason] of internalEntries) {
            expect(
                catalogCodes.has(code),
                `${code} cannot be both catalogued and internal`,
            ).toBe(false);
            expect(reason.trim().length, code).toBeGreaterThan(10);
        }
    });

    it("gives every entry a valid nature, defaultKind and specific diagnostic", () => {
        for (const { catalog } of catalogs) {
            for (const code of catalog.codes) {
                const entry = catalog.entry(code);
                expect(entry, code).toBeDefined();
                expect([
                    "temporary",
                    "permanent",
                    "permanent_for_reference",
                ]).toContain(entry?.nature);
                expect(["refused", "unavailable"]).toContain(
                    entry?.defaultKind,
                );
                expect(entry?.diagnostic.length).toBeGreaterThan(20);
                expect(entry?.diagnostic).not.toBe(GENERIC_FALLBACK);
                expect(catalog.diagnostic(code)).toBe(entry?.diagnostic);
                expect(catalog.has(code)).toBe(true);
            }
            expect(catalog.has("definitely_not_a_code")).toBe(false);
            expect(catalog.diagnostic("definitely_not_a_code")).toBeUndefined();
        }
    });

    it("scopes source_read_unavailable to the single failing reference", () => {
        const entry = documentaryRefusals.entry("source_read_unavailable");
        expect(entry?.nature).toBe("permanent_for_reference");
        expect(entry?.diagnostic).toContain("single reference");
        expect(entry?.diagnostic).toContain("only to that reference");
    });

    it("keeps no_saved_material neutral in documentary but names acquisition where offered", () => {
        const neutral = documentaryRefusals.diagnostic("no_saved_material");
        expect(neutral).toBeDefined();
        expect(neutral).not.toContain(ACQUIRE_DOCUMENT);
        expect(diagnosticForDocumentary("no_saved_material")).not.toContain(
            ACQUIRE_DOCUMENT,
        );
        expect(
            diagnosticForDocumentary("no_saved_material", {
                acquisition: true,
            }),
        ).toContain(ACQUIRE_DOCUMENT);
        expect(
            diagnosticForDocumentary("no_saved_material", {
                acquisition: true,
            }),
        ).toContain(READ_IN_CONTEXT);
    });

    it("owns version_conflict in common and catalogues terminal preparation budgets as permanent", () => {
        expect(commonRefusals.has("version_conflict")).toBe(true);
        expect(workbenchRefusals.has("version_conflict")).toBe(false);
        expect(commonRefusals.entry("version_conflict")?.nature).toBe(
            "temporary",
        );
        for (const code of [
            "work_budget_exhausted",
            "model_attempt_limit_reached",
        ] as const) {
            expect(documentaryRefusals.has(code), code).toBe(true);
            expect(documentaryRefusals.entry(code)?.nature, code).toBe(
                "permanent",
            );
            expect(documentaryRefusals.entry(code)?.defaultKind, code).toBe(
                "unavailable",
            );
            expect(documentaryRefusals.diagnostic(code), code).toContain(
                "not retryable",
            );
        }
    });

    it("pins a sentinel diagnostic substring for each owner catalog", () => {
        expect(commonRefusals.diagnostic("version_conflict")).toContain(
            "Inspect the current retained state",
        );
        expect(
            documentaryRefusals.diagnostic("work_budget_exhausted"),
        ).toContain("not retryable");
        expect(
            workbenchRefusals.diagnostic("framing_version_conflict"),
        ).toContain("Inspect the current program");
        expect(sourcesRefusals.diagnostic("preparation_completed")).toContain(
            "already completed",
        );
        expect(validationRefusals.diagnostic("invalid_fixture")).toContain(
            "fixture input is invalid",
        );
    });

    it("builds typed outcomes through outcome, unavailable and refused", () => {
        expect(commonRefusals.outcome("research_paused")).toEqual({
            kind: "unavailable",
            code: "research_paused",
        });
        expect(commonRefusals.outcome("version_conflict")).toEqual({
            kind: "refused",
            code: "version_conflict",
        });
        expect(commonRefusals.refused("not_authorized")).toEqual({
            kind: "refused",
            code: "not_authorized",
        });
        expect(
            documentaryRefusals.unavailable("source_read_unavailable"),
        ).toEqual({
            kind: "unavailable",
            code: "source_read_unavailable",
        });
        expect(
            commonRefusals.outcome("invalid_operation_input", {
                issues: [{ path: "x", expected: "y" }],
            }),
        ).toMatchObject({
            kind: "refused",
            code: "invalid_operation_input",
            issues: [{ path: "x", expected: "y" }],
        });
    });

    it("resolves every catalogued code to a specific diagnostic through modelOperationOutcome", () => {
        type Outcome = Parameters<typeof modelOperationOutcome>[2];
        const ownerDefinitions = new Map<string, AgentDefinition>([
            ["common", workbenchDefinition],
            ["documentary", savedMaterialInspectionDefinition],
            ["workbench", workbenchDefinition],
            ["sources", sourcesDefinition],
            ["validation", executionValidationDefinition],
        ]);
        expect(
            conversationValidationDefinition.operationDiagnostic?.(
                "invalid_fixture",
            ),
        ).toBe(validationRefusals.diagnostic("invalid_fixture"));
        for (const { name, catalog } of catalogs) {
            const definition = ownerDefinitions.get(name)!;
            for (const code of catalog.codes) {
                const rendered = JSON.parse(
                    modelOperationOutcome(
                        definition,
                        renderedRequestId,
                        catalog.outcome(code) as Outcome,
                    ),
                ) as { code: string; diagnostic?: string };
                expect(rendered.code, code).toBe(code);
                expect(rendered.diagnostic, code).toBeDefined();
                expect(rendered.diagnostic, code).not.toBe(GENERIC_FALLBACK);
                expect(rendered.diagnostic?.length, code).toBeGreaterThan(20);
                expect(rendered.diagnostic, `${name} ${code}`).toBe(
                    definition.operationDiagnostic?.(code) ??
                        catalog.diagnostic(code),
                );
            }
        }
    });

    it("explains Sources documentary-check input refusals instead of the generic fallback", () => {
        type Outcome = Parameters<typeof modelOperationOutcome>[2];
        const render = (code: string) =>
            JSON.parse(
                modelOperationOutcome(sourcesDefinition, renderedRequestId, {
                    kind: "refused",
                    code,
                } as Outcome),
            ) as { diagnostic?: string };
        for (const code of [
            "documentary_target_invalid",
            "documentary_check_invalid",
            "documentary_need_unknown",
        ]) {
            expect(sourcesRefusals.entry(code as never)?.nature, code).toBe(
                "permanent",
            );
            expect(render(code).diagnostic, code).not.toBe(GENERIC_FALLBACK);
        }
        expect(render("documentary_target_invalid").diagnostic).toContain(
            "exactly",
        );
        expect(render("documentary_target_invalid").diagnostic).toContain(
            "Do not resubmit the same targets",
        );
    });

    it("explains disabled paid public search as configuration, not documentary absence", () => {
        type Outcome = Parameters<typeof modelOperationOutcome>[2];
        const rendered = JSON.parse(
            modelOperationOutcome(workbenchDefinition, renderedRequestId, {
                kind: "unavailable",
                code: "paid_work_disabled",
            } as Outcome),
        ) as { diagnostic?: string };
        expect(rendered.diagnostic).not.toBe(GENERIC_FALLBACK);
        expect(rendered.diagnostic).toContain("not evidence");
        expect(commonRefusals.entry("paid_work_disabled")?.nature).toBe(
            "permanent",
        );
    });

    it("renders per-field repair diagnostics for invalid_operation_input instead of the catalog entry", () => {
        type Outcome = Parameters<typeof modelOperationOutcome>[2];
        const rendered = JSON.parse(
            modelOperationOutcome(workbenchDefinition, renderedRequestId, {
                kind: "refused",
                code: "invalid_operation_input",
                issues: [
                    { path: "needId", expected: "Select an observed needId." },
                ],
            } as Outcome),
        ) as { diagnostic?: string };
        expect(rendered.diagnostic).toBe(
            "Repair needId: Select an observed needId.",
        );
        expect(rendered.diagnostic).not.toBe(
            commonRefusals.diagnostic("invalid_operation_input"),
        );
    });

    it("names acquire_document for no_saved_material only on agents that offer it", () => {
        expect(
            savedMaterialInspectionDefinition.operationDiagnostic?.(
                "no_saved_material",
            ),
        ).not.toContain(ACQUIRE_DOCUMENT);
        expect(
            workbenchDefinition.operationDiagnostic?.("no_saved_material"),
        ).toContain(ACQUIRE_DOCUMENT);
        expect(
            sourcesDefinition.operationDiagnostic?.("no_saved_material"),
        ).toContain(ACQUIRE_DOCUMENT);
    });

    it("renders a specific diagnostic for every dispatch authority failure code", () => {
        type Outcome = Parameters<typeof modelOperationOutcome>[2];
        expect(AUTHORITY_FAILURE_CODES.length).toBeGreaterThan(0);
        for (const code of AUTHORITY_FAILURE_CODES) {
            expect(commonRefusals.has(code), code).toBe(true);
            const rendered = JSON.parse(
                modelOperationOutcome(workbenchDefinition, renderedRequestId, {
                    kind: "refused",
                    code,
                } as Outcome),
            ) as { diagnostic?: string };
            expect(rendered.diagnostic, code).toBeDefined();
            expect(rendered.diagnostic, code).not.toBe(GENERIC_FALLBACK);
        }
    });

    it("admits only common and owning-domain refusal codes per agent definition", () => {
        expect(isAdmittedRefusalCode(sourcesDefinition, "not_authorized")).toBe(
            true,
        );
        expect(
            isAdmittedRefusalCode(
                sourcesDefinition,
                "documentary_target_invalid",
            ),
        ).toBe(true);
        expect(
            isAdmittedRefusalCode(sourcesDefinition, "framing_read_only"),
        ).toBe(false);
        expect(
            isAdmittedRefusalCode(sourcesDefinition, "mission_unavailable"),
        ).toBe(false);
        expect(
            isAdmittedRefusalCode(workbenchDefinition, "framing_read_only"),
        ).toBe(true);
        expect(
            isAdmittedRefusalCode(
                workbenchDefinition,
                "documentary_target_invalid",
            ),
        ).toBe(false);
        expect(
            isAdmittedRefusalCode(
                savedMaterialInspectionDefinition,
                "capture_corrupt",
            ),
        ).toBe(true);
        expect(
            isAdmittedRefusalCode(
                executionValidationDefinition,
                "invalid_fixture",
            ),
        ).toBe(true);
        expect(
            isAdmittedRefusalCode(
                conversationValidationDefinition,
                "stale_instructions",
            ),
        ).toBe(true);
    });

    it("catalogues live discovery and documentary candidate codes in their admitting owners", () => {
        expect(sourcesRefusals.has("discovery_unavailable")).toBe(true);
        expect(
            sourcesRefusals.entry("discovery_unavailable")?.defaultKind,
        ).toBe("unavailable");
        expect(
            sourcesRefusals.diagnostic("discovery_unavailable")?.length,
        ).toBeGreaterThan(20);
        expect(
            isAdmittedRefusalCode(sourcesDefinition, "discovery_unavailable"),
        ).toBe(true);
        expect(sourcesRefusals.has("source_search_result_limit")).toBe(false);
        expect(
            documentaryRefusals.entry("source_search_result_limit"),
        ).toMatchObject({
            defaultKind: "refused",
            nature: "permanent",
        });
        expect(
            documentaryRefusals.diagnostic("source_search_result_limit"),
        ).toContain("search-result limit");
        for (const code of [
            "source_search_result_limit",
            "no_prepared_capture",
            "material_continuation_unavailable",
        ] as const) {
            expect(documentaryRefusals.has(code), code).toBe(true);
            expect(documentaryRefusals.diagnostic(code), code).toBeDefined();
            expect(
                documentaryRefusals.diagnostic(code)?.length,
                code,
            ).toBeGreaterThan(20);
            expect(isAdmittedRefusalCode(workbenchDefinition, code), code).toBe(
                true,
            );
            expect(
                isAdmittedRefusalCode(savedMaterialInspectionDefinition, code),
                code,
            ).toBe(true);
        }
    });
});

describe("operation names and registry", () => {
    it("names every canonical operation exactly once", () => {
        const values = Object.values(operationNames);
        expect(new Set(values).size).toBe(values.length);
        expect(values).toEqual(
            expect.arrayContaining([
                "submit_completion",
                "read",
                ACQUIRE_DOCUMENT,
                READ_IN_CONTEXT,
            ]),
        );
        expect(SUBMIT_COMPLETION_TOOL).toBe("submit_completion");
        expect(SKILL_READ).toBe("read");
    });

    it("binds names through defineOperation and rejects duplicate registry names", () => {
        const def = {} as unknown as AgentOperationDefinition;
        const read = defineOperation(READ_IN_CONTEXT, def);
        const acquire = defineOperation(ACQUIRE_DOCUMENT, def);
        expect(read.name).toBe("read_in_context");
        const registry = operationsRegistry([read, acquire]);
        expect(Object.keys(registry).sort()).toEqual([
            "acquire_document",
            "read_in_context",
        ]);
        expect(() =>
            operationsRegistry([
                defineOperation(READ_IN_CONTEXT, def),
                defineOperation(READ_IN_CONTEXT, def),
            ]),
        ).toThrow();
    });
});
