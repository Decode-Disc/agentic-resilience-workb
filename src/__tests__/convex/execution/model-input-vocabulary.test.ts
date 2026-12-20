import type { Doc, Id } from "@convex/_generated/dataModel";
import { documentaryRefusals } from "@convex/domain/documentaryRefusals";
import {
    formatResearchSummary,
    sourcesCurrentStop,
} from "@convex/domain/researchState";
import type { ResearchState } from "@convex/domain/researchStateContracts";
import { sourcesRefusals } from "@convex/domain/sourcesRefusals";
import { validationRefusals } from "@convex/domain/validationRefusals";
import { workbenchRefusals } from "@convex/domain/workbenchRefusals";
import type { WorkbenchOperationAdmission } from "@convex/domain/workbenchContracts";
import { registeredAgentDefinitions } from "@convex/execution/agentCatalog";
import { agentToolSchemas } from "@convex/execution/agentDefinition";
import { skillPackage } from "@convex/execution/agentSkills";
import { commonRefusals } from "@convex/execution/commonRefusals";
import type { RefusalCatalog } from "@convex/execution/refusalCatalog";
import { piToolMetadata } from "@convex/integrations/piModelAdapter";
import { assert, describe, expect, test } from "vitest";

type ScannedSurface = { surface: string; text: string };

/** Earlier agent and phase names that must not reach a model; the product name "Workbench" alone stays valid. */
const RETIRED_PATTERNS: readonly RegExp[] = [
    /\bWorkbench Agent\b/g,
    /\bSources Agent\b/g,
    /\bInvestigation Agent\b/g,
    /\bSynthesis Agent\b/g,
    /\bYou are Workbench\b/g,
    /\bWorkbench supplies\b/g,
    /\bSources preparation\b/g,
    /\bSources mission\b/g,
    /\bretained Sources\b/g,
    /\bSources documentaryAssessment\b/g,
    /\bexisting Sources\b/g,
    /\bSources already has\b/g,
    /\btransmitted to Sources\b/g,
    /\bInspect Sources\b/g,
    /\bin Sources\./g,
    /\bThe Sources (?:reached|stopped|needs)\b/g,
    // Documentary control restricts contributions; "objection" belongs to the Investigator's appraisal.
    /\bobjections?\b/gi,
    // Documentary unperformed work is named `unperformed` end to end; the retired key, literal and projection must not reach a model.
    /"unfinished"\s*:/g,
    /"unfinished"(?=[,}\]])/g,
    /needs\[\]\.unfinished\b/g,
    /\.unfinished\b/g,
    /\bunfinishedObligations\b/g,
    // Search results are named `searchResults` end to end. A blanket `"candidates"` key pattern would also match the legitimate event-interpretation `eventBasis.candidates` in framing tool input, so only the retired search-result token literals are guarded here.
    /"kind"\s*:\s*"candidate"/g,
    /"item"\s*:\s*"candidate"/g,
];

function findRetiredVocabulary(surfaces: readonly ScannedSurface[]): string[] {
    const violations: string[] = [];
    for (const { surface, text } of surfaces) {
        for (const pattern of RETIRED_PATTERNS) {
            for (const match of text.matchAll(pattern)) {
                const matched = match[0];
                const start = Math.max(0, (match.index ?? 0) - 40);
                const excerpt = text
                    .slice(start, (match.index ?? 0) + matched.length + 40)
                    .replace(/\s+/g, " ")
                    .trim();
                violations.push(
                    `${surface} :: retired pattern ${pattern.source} :: matched ${JSON.stringify(matched)} :: ...${excerpt}...`,
                );
            }
        }
    }
    return violations;
}

// Only fixedFramingRevisionId is read by the method branches exercised below.
function fabricatedRun(fixedFraming: boolean): Doc<"researchRuns"> {
    return {
        fixedFramingRevisionId: fixedFraming
            ? ("framing-revision-fixture" as Id<"framingRevisions">)
            : undefined,
    } as unknown as Doc<"researchRuns">;
}

function workbenchAdmission(
    toolAvailability: WorkbenchOperationAdmission["toolAvailability"],
): WorkbenchOperationAdmission {
    return { toolAvailability, messageIds: [], settledNeedIds: [] };
}

const REFUSAL_CATALOGS: readonly {
    name: string;
    catalog: RefusalCatalog<Record<string, never>>;
}[] = [
    { name: "common", catalog: commonRefusals },
    { name: "documentary", catalog: documentaryRefusals },
    { name: "workbench", catalog: workbenchRefusals },
    { name: "sources", catalog: sourcesRefusals },
    { name: "validation", catalog: validationRefusals },
] as unknown as typeof REFUSAL_CATALOGS;

function action(
    applicable: boolean,
    reason: string | null,
    actor: ResearchState["actions"]["start"]["actor"] = "analyst_or_authorized_workbench",
): ResearchState["actions"]["start"] {
    return { actor, applicable, reason };
}

function sourcesWith(
    overrides: Partial<NonNullable<ResearchState["sources"]>>,
): NonNullable<ResearchState["sources"]> {
    return {
        preparationId:
            "preparation-fixture" as Id<"sourceSelectionProposalRebuilds">,
        phase: "completed",
        outcome: "complete",
        settledAt: null,
        executionStop: null,
        retainedDocuments: [],
        instructionTreatment: { status: "closed", description: "" },
        ...overrides,
    };
}

function stateWith(overrides: Partial<ResearchState>): ResearchState {
    return {
        phase: "framing",
        status: "idle",
        executionGeneration: 1,
        started: false,
        controlAvailable: false,
        pauseReason: null,
        pauseRequested: false,
        approvals: { pending: [], grants: [] },
        actions: {
            start: action(false, "not_authorized", "analyst_only"),
            pause: action(false, "not_applicable"),
            resume: action(false, "not_applicable"),
            continuePreparation: action(false, "not_applicable"),
            usePrepared: action(false, "not_applicable"),
        },
        sources: null,
        nextCapability: null,
        ...overrides,
    };
}

function researchSummarySurfaces(): ScannedSurface[] {
    const variants: { label: string; state: ResearchState }[] = [
        { label: "completed", state: stateWith({ status: "completed" }) },
        { label: "cancelled", state: stateWith({ status: "cancelled" }) },
        { label: "failed", state: stateWith({ status: "failed" }) },
        { label: "running", state: stateWith({ status: "running" }) },
        {
            label: "running-pause-requested",
            state: stateWith({ status: "running", pauseRequested: true }),
        },
        { label: "paused", state: stateWith({ status: "paused" }) },
        { label: "idle-default", state: stateWith({}) },
        {
            label: "start-applicable",
            state: stateWith({
                actions: {
                    ...stateWith({}).actions,
                    start: action(true, null, "analyst_only"),
                },
            }),
        },
        {
            label: "resume-settlement-requested",
            state: stateWith({
                phase: "discovering_sources",
                actions: {
                    ...stateWith({}).actions,
                    resume: action(false, "sources_settlement_requested"),
                },
            }),
        },
        {
            label: "sources-time-limit",
            state: stateWith({
                phase: "discovering_sources",
                pauseReason: "sources_time_limit",
            }),
        },
        {
            label: "execution-interrupted",
            state: stateWith({
                phase: "discovering_sources",
                pauseReason: "execution_interrupted",
            }),
        },
        {
            label: "source-review-pause",
            state: stateWith({
                phase: "awaiting_source_review",
                pauseReason: "source_review",
            }),
        },
        {
            label: "awaiting-source-review-phase",
            state: stateWith({ phase: "awaiting_source_review" }),
        },
        {
            label: "generic-analyst-decision-pause",
            state: stateWith({
                phase: "discovering_sources",
                pauseReason: "claim_generation_unavailable",
            }),
        },
        {
            label: "investigation-unavailable",
            state: stateWith({
                phase: "sources_prepared",
                nextCapability: "investigation_unavailable",
            }),
        },
        {
            label: "all-next-actions",
            state: stateWith({
                phase: "discovering_sources",
                actions: {
                    start: action(false, "not_authorized", "analyst_only"),
                    pause: action(false, "not_applicable"),
                    resume: action(true, null),
                    continuePreparation: action(true, null),
                    usePrepared: action(true, null),
                },
            }),
        },
    ];
    for (const reason of [
        "sources_configuration_unavailable",
        "sources_need_capacity",
        "analysis_limit_reached",
        "execution_slot_unavailable",
        "framing_fixed",
        "some_other_reason",
    ]) {
        variants.push({
            label: `not-started-block-${reason}`,
            state: stateWith({
                actions: {
                    ...stateWith({}).actions,
                    start: action(false, reason, "analyst_only"),
                },
            }),
        });
    }
    for (const [label, phase, outcome] of [
        ["completed", "completed", "complete"],
        ["completed-with-limits", "completed_with_limits", "partial"],
        ["ended-without-material", "ended_without_material", "blocked"],
    ] as const) {
        variants.push({
            label: `sources-outcome-${label}`,
            state: stateWith({
                phase: "sources_prepared",
                sources: sourcesWith({ phase, outcome }),
            }),
        });
        variants.push({
            label: `sources-outcome-${label}-running`,
            state: stateWith({
                status: "running",
                phase: "sources_prepared",
                sources: sourcesWith({ phase, outcome }),
            }),
        });
    }
    variants.push({
        label: "sources-prepared-idle",
        state: stateWith({
            phase: "sources_prepared",
            sources: sourcesWith({ phase: "waiting", outcome: null }),
        }),
    });
    const surfaces: ScannedSurface[] = variants.map(({ label, state }) => ({
        surface: `research summary ${label}`,
        text: formatResearchSummary(state),
    }));
    for (const blockCode of [
        null,
        "invalid_output",
        "repetition_stop",
        "execution_time_limit",
        "execution_deadline",
        "resource_limit",
        "some_other_code",
    ] as const) {
        const state = stateWith({
            phase: "discovering_sources",
            sources: sourcesWith({
                phase: "failed",
                outcome: null,
                executionStop: {
                    missionId: "mission-fixture" as Id<"agentMissions">,
                    blockCode,
                    invocationId: null,
                },
            }),
        });
        surfaces.push({
            surface: `research summary stop-${blockCode ?? "null"}`,
            text: formatResearchSummary(state),
        });
        surfaces.push({
            surface: `research stop ${blockCode ?? "null"}`,
            text: sourcesCurrentStop(state) ?? "",
        });
    }
    return surfaces;
}

async function collectModelInputSurfaces(): Promise<ScannedSurface[]> {
    const surfaces: ScannedSurface[] = [];
    const seen = new Set<string>();
    const push = (surface: string, text: string | undefined) => {
        if (text === undefined) return;
        const key = `${surface}\n${text}`;
        if (seen.has(key)) return;
        seen.add(key);
        surfaces.push({ surface, text });
    };

    const definitions = registeredAgentDefinitions();
    const catalogDiagnostics = new Map<string, string>();
    for (const { catalog } of REFUSAL_CATALOGS) {
        for (const code of catalog.codes) {
            const diagnostic = catalog.diagnostic(code);
            if (diagnostic !== undefined)
                catalogDiagnostics.set(code, diagnostic);
        }
    }

    for (const definition of definitions) {
        push(
            `definition ${definition.id} instructions`,
            definition.instructions,
        );
        push(
            `definition ${definition.id} compactionInstructions`,
            definition.compactionInstructions,
        );

        if (definition.method) {
            if (definition.id === "workbench_v1") {
                const cases: {
                    label: string;
                    run: Doc<"researchRuns">;
                    admission?: WorkbenchOperationAdmission;
                }[] = [
                    {
                        label: "framing-no-admission",
                        run: fabricatedRun(false),
                    },
                    {
                        label: "post-launch-no-admission",
                        run: fabricatedRun(true),
                    },
                    {
                        label: "correction-no-tools",
                        run: fabricatedRun(false),
                        admission: workbenchAdmission(null),
                    },
                    {
                        label: "source-request-unavailable",
                        run: fabricatedRun(true),
                        admission: workbenchAdmission({
                            single: false,
                            framing: false,
                            approvals: true,
                            sourceRequest: null,
                        }),
                    },
                    {
                        label: "post-launch-modern",
                        run: fabricatedRun(true),
                        admission: workbenchAdmission({
                            single: false,
                            framing: false,
                            approvals: false,
                            sourceRequest: "modern",
                        }),
                    },
                    {
                        label: "framing-initial",
                        run: fabricatedRun(false),
                        admission: workbenchAdmission({
                            single: false,
                            framing: "initial",
                            approvals: false,
                            sourceRequest: null,
                        }),
                    },
                ];
                for (const { label, run, admission } of cases) {
                    push(
                        `definition ${definition.id} method ${label}`,
                        definition.method(run, admission),
                    );
                }
            } else {
                push(
                    `definition ${definition.id} method`,
                    definition.method(fabricatedRun(false)),
                );
            }
        }

        const variants = definition.nativeToolSets?.(definition.operations);
        const sets = variants
            ? variants.map((variant) =>
                  agentToolSchemas(definition, undefined, variant),
              )
            : [agentToolSchemas(definition)];
        const seenTools = new Set<string>();
        for (const [setIndex, operations] of sets.entries()) {
            for (const [name, operation] of Object.entries(operations)) {
                const metadata = await piToolMetadata(name, operation);
                const text = JSON.stringify(metadata);
                const key = `${name}\n${text}`;
                if (seenTools.has(key)) continue;
                seenTools.add(key);
                push(`tool ${definition.id}/${name} variant ${setIndex}`, text);
            }
        }

        if (definition.skills) {
            const { pkg, skill } = skillPackage(definition.skills);
            push(
                `skill catalogue ${pkg.id}/${definition.skills.skillName}`,
                skill.catalogue,
            );
            for (const path of skill.paths) {
                const resource = pkg.resources.find(
                    (item) => item.path === path,
                );
                assert(resource, `skill resource ${path}`);
                push(`skill resource ${path}`, resource.content);
            }
        }

        if (definition.operationDiagnostic) {
            for (const code of catalogDiagnostics.keys()) {
                const diagnostic = definition.operationDiagnostic(code);
                if (
                    diagnostic !== undefined &&
                    diagnostic !== catalogDiagnostics.get(code)
                ) {
                    push(
                        `operationDiagnostic ${definition.id}/${code}`,
                        diagnostic,
                    );
                }
            }
        }
    }

    for (const { name, catalog } of REFUSAL_CATALOGS) {
        for (const code of catalog.codes) {
            push(`refusal ${name}/${code}`, catalog.diagnostic(code));
        }
    }

    for (const surface of researchSummarySurfaces()) {
        push(surface.surface, surface.text);
    }

    return surfaces;
}

describe("model-input vocabulary guard", () => {
    test("rendered model input contains no retired agent or phase names", async () => {
        const surfaces = await collectModelInputSurfaces();
        expect(surfaces.length).toBeGreaterThan(50);
        for (const prefix of [
            "definition ",
            "tool ",
            "skill resource ",
            "refusal ",
            "research summary ",
        ]) {
            expect(
                surfaces.some(({ surface }) => surface.startsWith(prefix)),
                `scanner must collect ${prefix.trim()} surfaces`,
            ).toBe(true);
        }
        const violations = findRetiredVocabulary(surfaces);
        expect(
            violations,
            violations.join("\n") || "no retired names in scanned model input",
        ).toEqual([]);
    });
});
