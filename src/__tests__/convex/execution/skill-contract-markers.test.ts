import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { buildMissionContext } from "@convex/execution/context";
import { operationResultSchema } from "@convex/execution/operationResults";
import { convexToZod } from "convex-helpers/server/zod4";
import { assert, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { seedWorkbench, startWorkbenchTurn } from "@/__tests__/setup/workbench";
import {
    type ContractMarker,
    contractMarkers,
} from "../../../../scripts/sync-agent-skills";

const SKILLS = {
    "workbench-framing": "workbench_v1",
    "source-preparation": "sources_v1",
} as const;
type Skill = keyof typeof SKILLS;

let framingState: unknown;
beforeAll(async () => {
    const f = await seedWorkbench(true);
    const active = await startWorkbenchTurn(f, true);
    const context = await f.t.run((ctx) =>
        buildMissionContext(ctx, active.missionId, 1),
    );
    assert(context.kind === "ready", JSON.stringify(context));
    framingState = JSON.parse(context.inputJson).domain;
});

type Schema = z.core.JSONSchema.JSONSchema;

/** Every object or value schema reachable without naming a property. */
function alternatives(schema: Schema, root: Schema): Schema[] {
    const definitions = (root.definitions ?? {}) as Record<string, unknown>;
    const nested = [
        ...(schema.anyOf ?? []),
        ...(schema.oneOf ?? []),
        ...(schema.allOf ?? []),
        ...(schema.items && !Array.isArray(schema.items) ? [schema.items] : []),
        ...(schema.$ref
            ? [definitions[schema.$ref.split("/").at(-1) ?? ""]]
            : []),
    ].filter((item) => typeof item === "object");
    return [
        schema,
        ...nested.flatMap((item) => alternatives(item as Schema, root)),
    ];
}

function schemaNames(root: Schema, { path, value }: ContractMarker) {
    let reached = alternatives(root, root);
    for (const name of path)
        reached = reached.flatMap((schema) => {
            const property = schema.properties?.[name];
            return typeof property === "object"
                ? alternatives(property, root)
                : [];
        });
    return value === undefined
        ? reached.length > 0
        : reached.some(
              (schema) =>
                  schema.const === value || schema.enum?.includes(value),
          );
}

function stateNames(state: unknown, { path, value }: ContractMarker) {
    let reached = state;
    for (const name of path) {
        if (!reached || typeof reached !== "object" || !(name in reached))
            return false;
        reached = (reached as Record<string, unknown>)[name];
    }
    return value === undefined;
}

/** Whether the agent bound to the skill meets this name at exactly this place. */
function isKnown(skill: Skill, marker: ContractMarker) {
    if (marker.source === "state")
        return (
            skill === "workbench-framing" && stateNames(framingState, marker)
        );
    const definition = getAgentDefinition(SKILLS[skill]);
    const operation = definition.operations[marker.operation ?? ""];
    if (!operation) return false;
    const projected =
        definition.modelOperation?.(
            marker.operation ?? "",
            operation,
            undefined,
        ) ?? operation;
    return schemaNames(
        marker.source === "result"
            ? (operationResultSchema(
                  projected.resultValidator ?? operation.resultValidator,
              ) as Schema)
            : z.toJSONSchema(
                  projected.inputZodSchema ??
                      convexToZod(projected.inputValidator),
                  { target: "draft-7", unrepresentable: "any", io: "input" },
              ),
        marker,
    );
}

function authoredMarkers() {
    return readdirSync("agent-skills", { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .flatMap((entry) => {
            const path = join(entry.parentPath, entry.name);
            const directory = relative("agent-skills", path).split("/")[0];
            // A shared reference is read by both agents, so its names must hold for each.
            const skills = Object.keys(SKILLS).filter(
                (skill) => directory === "references" || directory === skill,
            ) as Skill[];
            return contractMarkers(readFileSync(path, "utf8")).flatMap(
                (marker) => skills.map((skill) => ({ path, skill, marker })),
            );
        });
}

test("every contract name in a skill exists where its marker says", () => {
    const markers = authoredMarkers();
    expect(markers.length).toBeGreaterThan(0);
    expect(
        markers
            .filter(({ skill, marker }) => !isKnown(skill, marker))
            .map(({ path, marker }) => `${path}: ${marker.text}`),
    ).toEqual([]);
});

test.each([
    [
        "a field that only the analyst's screen receives",
        "{{state:researchStart.questionCapacity}}",
    ],
    [
        "a field that exists in another part of the state",
        "{{state:research.questionCapacity}}",
    ],
    [
        "a field of another operation",
        "{{input:search_public_context.candidateIds}}",
    ],
    [
        "a field at another level of the same operation",
        "{{input:adjust_framing.content.candidateIds}}",
    ],
    [
        "a returned field presented as an input",
        "{{input:read_in_context.nextReference}}",
    ],
    [
        "an unknown value of a known field",
        "{{input:adjust_framing.eventBasis.kind=announced}}",
    ],
])("%s is not accepted", (_case, text) => {
    const [marker] = contractMarkers(text);
    assert(marker);
    expect(isKnown("workbench-framing", marker)).toBe(false);
});
