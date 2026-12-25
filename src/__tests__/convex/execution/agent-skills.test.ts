import { internal } from "@convex/_generated/api";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import {
    getAgentDefinition,
    registeredAgentDefinitions,
} from "@convex/execution/agentCatalog";
import { modelOperationOutcome } from "@convex/execution/agentDefinition";
import { skillPackage, skillResource } from "@convex/execution/agentSkills";
import packages from "@convex/integrations/agentSkillPackages.json";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    beginFixtureInvocation,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import {
    ignoringFirstReply,
    nativePiFixtureRoute,
    nativeTextReply,
    nativeToolReply,
} from "@/__tests__/setup/pi-native";
import { renderedRequestId } from "@/__tests__/setup/rendered-request";
import { readConversationPageWithBodies } from "@/__tests__/setup/retained-messages";
import {
    seedWorkbench,
    workbenchAdmissionInput,
} from "@/__tests__/setup/workbench";

vi.mock("node:dns/promises", async (importOriginal) => {
    const original = await importOriginal<typeof import("node:dns/promises")>();
    const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
    return { ...original, default: { ...original, lookup }, lookup };
});

const originalPackages = [...packages.packages];
const packageId = getAgentDefinition("workbench_v1").skills?.packageId;
const sourcesPackageId = getAgentDefinition("sources_v1").skills?.packageId;
assert(packageId && sourcesPackageId);

function toolResultValue<T = Record<string, unknown>>(
    content: string,
): {
    value: T;
} {
    return JSON.parse(content.replace(/^<harness>[\s\S]*?<\/harness>\s*/, ""));
}

function addNewerPackage(
    originalPackage: (typeof packages.packages)[number],
    id: string,
) {
    const newer: typeof originalPackage = JSON.parse(
        JSON.stringify(originalPackage).replaceAll(originalPackage.id, id),
    );
    for (const resource of newer.resources) {
        resource.content +=
            "\nNEWER PACKAGE CONTENT MUST NOT REPLACE PINNED BYTES\n";
        resource.hash = sha256Hex(resource.content);
    }
    newer.hash = sha256Hex(
        JSON.stringify({
            id: newer.id,
            skills: newer.skills,
            resources: newer.resources,
        }),
    );
    packages.packages.unshift(newer);
}

afterEach(() => {
    packages.packages.splice(0, packages.packages.length, ...originalPackages);
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

test("current bindings expose only their native mission catalogue", () => {
    for (const [id, name] of [
        ["workbench_v1", "workbench-framing"],
        ["sources_v1", "source-preparation"],
    ] as const) {
        const current = getAgentDefinition(id);
        expect(current.instructions).not.toContain("# Worked");
        expect(current.operations.read).toBeDefined();
        if (id === "workbench_v1") {
            // The Workbench catalogue is admission-driven: it rides the framing
            // method, not the static instructions, so correction and
            // post-Start turns never name the skill-read operation.
            expect(current.instructions).not.toContain(`<name>${name}</name>`);
            const run = {
                fixedFramingRevisionId: undefined,
            } as unknown as Parameters<NonNullable<typeof current.method>>[0];
            const method = current.method?.(run, {
                toolAvailability: {
                    single: true,
                    framing: "established",
                    approvals: false,
                    sourceRequest: null,
                },
                messageIds: [],
                settledNeedIds: [],
            });
            expect(method).toContain(`<name>${name}</name>`);
        } else {
            expect(current.instructions).toContain(`<name>${name}</name>`);
        }
    }
});

test("the current framing method leaves launch readiness to the research status", () => {
    const method = () => {
        const definition = getAgentDefinition("workbench_v1");
        const binding = definition.skills;
        assert(binding);
        const { pkg } = skillPackage(binding);
        const read = (name: string) =>
            skillResource(
                binding,
                `/agent-skills/${pkg.id}/workbench-framing/${name}`,
            ).resource.content;
        return {
            version: definition.version,
            packageId: pkg.id,
            skill: read("SKILL.md"),
            examples: read("examples/worked-cases.md"),
        };
    };
    const current = method();
    expect(current.skill).toMatch(
        /event chronology method[^\n]*before[^.]*asking the analyst to choose/i,
    );
    expect(current.skill).not.toContain(
        "declare the common questions, and ask one focused clarification",
    );
    // Start availability is owned by the research status; the method must not promise a launch.
    expect(current.skill).not.toMatch(/launchable/i);
    expect(current.skill).toContain(
        "An open event does not prevent saving a useful provisional program.",
    );
    // Teaching examples must not reproduce a qualification case.
    expect(current.examples).not.toMatch(/\bCCC\b|estimate review/);
});

test("the dispatched Workbench prompt ties launch statements to Start availability", async () => {
    const f = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        "Investigate authorization in industrial ordering.",
        undefined,
        null,
    );
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const requests: string[] = [];
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                requests.push(String(init?.body));
                throw new Error("Prompt captured");
            }),
        ),
    );
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        120,
    );
    const request = requests[0];
    assert(request);
    const prompt = String(JSON.parse(request).messages[0].content);
    expect(prompt).not.toContain(
        "Explain what its answer would distinguish in the rationale. Ask one focused clarification.",
    );
    // An unconditional authority sentence was paraphrased as "only you can launch it" while Start was unavailable.
    for (const sentence of [
        "Only the analyst can click Start research.",
        "Start research requires the analyst's explicit decision.",
    ])
        expect(prompt.includes(sentence)).toBe(false);
    expect(
        prompt.includes(
            "When Start is unavailable, say that research cannot start yet and why, from domain.research.summary; never tell the analyst they can launch it.",
        ),
    ).toBe(true);
});

test("every resumable definition binds a package carried by the committed catalogue", () => {
    const bound = registeredAgentDefinitions().flatMap((definition) =>
        definition.skills ? [skillPackage(definition.skills).pkg.id] : [],
    );
    // Resolving through the production consumer proves the catalogue still
    // carries each package that a stored or new binding can name.
    expect(bound.length).toBeGreaterThan(0);
});

test("a pinned advisory resolves its method and result contract through its pinned definition", () => {
    const definition = getAgentDefinition("workbench_v1");
    const binding = definition.skills;
    assert(binding);
    const pkg = skillPackage(binding).pkg;
    const path = definition.advisoryMethods?.newer_documents_not_cited;
    assert(path);
    const method = skillResource(
        binding,
        `/agent-skills/${pkg.id}/${binding.skillName}/${path}`,
    ).resource.content;
    const stored = {
        kind: "success" as const,
        valueJson: '{"revision":2}',
        advisories: [
            {
                code: "newer_documents_not_cited",
                factsJson: '{"documents":[]}',
            },
        ],
    };
    const rendered = modelOperationOutcome(
        definition,
        renderedRequestId,
        stored,
    );
    expect(JSON.parse(rendered).advisories).toEqual([
        {
            code: "newer_documents_not_cited",
            facts: { documents: [] },
            method,
        },
    ]);
    addNewerPackage(pkg, "later-qualification-package");
    expect(
        modelOperationOutcome(
            getAgentDefinition("workbench_v1"),
            renderedRequestId,
            stored,
        ),
    ).toBe(rendered);
});

test("native read runs through scheduled settlement and retains its exact package identity", async () => {
    const f = await seedWorkbench(
        false,
        undefined,
        undefined,
        "Prepare a useful program.",
        undefined,
        null,
    );
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "consult-method",
            input: {
                kind: "read",
                path: `/agent-skills/${packageId}/workbench-framing/SKILL.md`,
            },
        },
    );
    await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    await f.t.action(internal.integrations.agentSkillReader.execute, {
        epoch: 1,
        requestId,
        expectedGeneration: 1,
    });
    const request = await f.t.run((ctx) => ctx.db.get(requestId));
    expect(request?.status).toBe("completed");
    assert(request?.outcome?.kind === "success", JSON.stringify(request));
    const value = JSON.parse(request.outcome.valueJson);
    expect(value).toMatchObject({
        packageId,
        path: `/agent-skills/${packageId}/workbench-framing/SKILL.md`,
        text: expect.stringContaining("# Framing a research request"),
    });
    expect(value.resourceHash).toMatch(/^[a-f0-9]{64}$/);
    const replay = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    expect(replay).toEqual(request.outcome);
    const before = await f.t.run((ctx) => ctx.db.get(active.missionId));
    const pageId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "consult-annex",
        input: {
            kind: "read",
            path: "examples/worked-cases.md",
            offset: 3,
            limit: 2,
        },
    });
    await dispatchFixtureOperation(f.t, {
        requestId: pageId,
        expectedGeneration: 1,
    });
    await f.t.action(internal.integrations.agentSkillReader.execute, {
        epoch: 1,
        requestId: pageId,
        expectedGeneration: 1,
    });
    const page = await f.t.run((ctx) => ctx.db.get(pageId));
    assert(page?.outcome?.kind === "success", JSON.stringify(page));
    expect(JSON.parse(page.outcome.valueJson).text).toContain(
        "An identified event leaves economic consequences open",
    );
    expect(JSON.parse(page.outcome.valueJson).text).toContain("offset=5");
    const { createReadTool } = await import("@earendil-works/pi-coding-agent");
    const { skillResource } = await import("@convex/execution/agentSkills");
    const binding = getAgentDefinition("workbench_v1").skills;
    assert(binding);
    const native = createReadTool(
        `/agent-skills/${packageId}/workbench-framing/`,
        {
            operations: {
                access: async (path) => {
                    skillResource(binding, path);
                },
                readFile: async (path) =>
                    Buffer.from(skillResource(binding, path).resource.content),
                detectImageMimeType: async () => null,
            },
        },
    );
    const nativePage = await native.execute("parity", {
        path: "examples/worked-cases.md",
        offset: 3,
        limit: 2,
    });
    expect(JSON.parse(page.outcome.valueJson).text).toBe(
        nativePage.content
            .map((item) => (item.type === "text" ? item.text : ""))
            .join("\n"),
    );

    const after = await f.t.run((ctx) => ctx.db.get(active.missionId));
    expect(after?.progressKeys).toEqual(before?.progressKeys);
    for (const path of [
        "/etc/passwd",
        "../source-preparation/SKILL.md",
        "../../../../etc/passwd",
        `/agent-skills/${sourcesPackageId}/source-preparation/SKILL.md`,
    ]) {
        const deniedId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: active.missionId,
                expectedGeneration: 1,
                cause: path,
                input: { kind: "read", path },
            },
        );
        expect(
            await dispatchFixtureOperation(f.t, {
                requestId: deniedId,
                expectedGeneration: 1,
            }),
        ).toMatchObject({
            kind: "refused",
            code: "skill_resource_not_allowed",
        });
    }
    const invalidPage = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "invalid-native-offset",
            input: {
                kind: "read",
                path: `/agent-skills/${packageId}/workbench-framing/SKILL.md`,
                offset: 0,
            },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId: invalidPage,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "refused", code: "invalid_operation_input" });
});

test("native provider requests retain consulted method and annex text", async () => {
    const activity = "Investigate routing control in logistics workflows.";
    const f = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        activity,
        undefined,
        null,
        "balanced",
        false,
        { publicContextBudget: { searches: 2, readings: 2 } },
    );
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const requests: string[] = [];
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (url, init) => {
                if (String(url).endsWith("/search"))
                    return Response.json({
                        results: [
                            {
                                id: "dated",
                                url: "https://example.com/release",
                                title: "Release",
                                publishedDate: "2026-10-28",
                            },
                        ],
                    });
                if (String(url).endsWith("/contents"))
                    return Response.json({
                        results: [
                            {
                                id: "dated",
                                url: "https://example.com/release",
                                text: "BOSTON, Oct. 29, 2026 (GLOBE NEWSWIRE) -- Routing remains subject to approval.",
                            },
                        ],
                    });
                requests.push(String(init.body));
                if (requests.length === 1)
                    return nativeToolReply("read", {
                        path: `/agent-skills/${packageId}/workbench-framing/SKILL.md`,
                    });
                if (requests.length === 2)
                    return nativeToolReply("read", {
                        path: "examples/worked-cases.md",
                    });
                if (requests.length === 3)
                    return nativeToolReply("search_public_context", {
                        query: "routing announcement",
                    });
                if (requests.length === 4) {
                    const tools = JSON.parse(String(init.body)).messages.filter(
                        (message: { role: string }) => message.role === "tool",
                    );
                    const searchResult = toolResultValue<{
                        searchResults: { reference: string }[];
                    }>(tools.at(-1).content).value.searchResults[0];
                    assert(searchResult);
                    return nativeToolReply("acquire_document", {
                        reference: searchResult.reference,
                    });
                }
                if (requests.length === 5) {
                    const tools = JSON.parse(String(init.body)).messages.filter(
                        (message: { role: string }) => message.role === "tool",
                    );
                    const readingReference = toolResultValue(
                        tools.at(-1).content,
                    ).value.readingReference as string;
                    return nativeToolReply("read_in_context", {
                        reference: readingReference,
                    });
                }
                if (requests.length === 6)
                    return nativeToolReply("adjust_framing", {
                        eventBasis: { kind: "none" },
                        content: {
                            scope: activity,
                            questions: [
                                {
                                    id: "control",
                                    shortLabel: "Control",
                                    text: "Who authorizes routing decisions?",
                                    rationale:
                                        "Investigate execution authority.",
                                },
                            ],
                        },
                    });
                if (requests.length === 7)
                    return nativeTextReply(
                        "The provisional program is saved; the event remains open.",
                    );
                throw new Error("Unexpected generation");
            }),
        ),
    );
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        120,
    );
    expect(requests).toHaveLength(7);
    const datedTools = JSON.parse(requests[5] ?? "{}").messages.filter(
        (message: { role: string }) => message.role === "tool",
    );
    const observed = toolResultValue<{
        document: {
            dates: {
                publication: {
                    status: string;
                    evidence: { precision: string }[];
                };
            };
            publishedAt: number | null;
        };
    }>(datedTools.at(-1).content).value;
    expect(observed.document.dates.publication.status).toBe("conflict");
    expect(
        observed.document.dates.publication.evidence.map(
            (item: { precision: string }) => item.precision,
        ),
    ).toEqual(["day", "day"]);
    expect(observed.document.publishedAt).toBeNull();
    expect(requests[0]).toContain("<name>workbench-framing</name>");
    expect(requests[0]).not.toContain("# Worked framing cases");
    expect(requests[1]).toContain("# Framing a research request");
    expect(requests[2]).toContain("# Worked framing cases");
    expect(requests[2]).not.toContain(
        "# Preparing useful documentary material",
    );
    expect(requests[2]).not.toContain(".agents/skills");
});

test("native framing method and receipt remain pinned to the current Workbench definition", async () => {
    const version = currentVersions.workbench_v1;
    const candidate = true;
    const activity = "Investigate authorization in industrial ordering.";
    const f = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        `${activity} after the recent announcement`,
        undefined,
        version,
    );
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const requests: string[] = [];
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                requests.push(String(init?.body));
                if (requests.length === 1)
                    return nativeToolReply("read", {
                        path: `/agent-skills/${packageId}/workbench-framing/SKILL.md`,
                    });
                if (requests.length === 2)
                    return nativeToolReply("read", {
                        path: "examples/worked-cases.md",
                    });
                if (requests.length === 3)
                    return nativeToolReply("adjust_framing", {
                        eventBasis: {
                            kind: "unresolved_event",
                            activityExcerpt: activity,
                            eventPhrase: "recent announcement",
                            candidates: [],
                        },
                        content: {
                            scope: activity,
                            questions: [
                                {
                                    id: "authority",
                                    shortLabel: "Authority",
                                    text: "Who approves orders?",
                                    rationale: "Identify execution authority.",
                                },
                            ],
                        },
                    });
                if (requests.length === 4)
                    return nativeTextReply("The provisional program is saved.");
                throw new Error("Unexpected native generation");
            }),
        ),
    );
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        120,
    );
    expect(requests).toHaveLength(4);
    expect(requests[0]).toContain(
        `/agent-skills/${packageId}/workbench-framing/SKILL.md`,
    );
    const tools = (index: number) => {
        const request = requests[index];
        assert(request);
        return JSON.parse(request)
            .messages.filter(
                (message: { role: string }) => message.role === "tool",
            )
            .map((message: { content: string }) => JSON.parse(message.content));
    };
    expect(tools(1)[0].value).toMatchObject({
        packageId,
        text: expect.stringContaining("# Framing a research request"),
    });
    const annex = tools(2).at(-1).value;
    expect(annex.packageId).toBe(packageId);
    expect(
        annex.text.includes(
            "An identified event leaves economic consequences open",
        ),
    ).toBe(candidate);
    expect(tools(3).at(-1).value).toMatchObject({
        revision: 2,
        eventBasis: "unresolved_event",
        publicCitations: { event: [], candidates: [] },
    });
    const run = await f.t.run((ctx) => ctx.db.get(f.runId));
    assert(run?.currentFramingRevisionId);
    const revisionId = run.currentFramingRevisionId;
    expect(
        (await f.t.run((ctx) => ctx.db.get(revisionId)))?.content.questions.map(
            (q) => q.id,
        ),
    ).toEqual(["authority"]);
    const messages = await readConversationPageWithBodies(f.client, {
        runId: f.runId,
        paginationOpts: { cursor: null, numItems: 20 },
    });
    expect(messages.page.filter((m) => m.role === "assistant")).toHaveLength(1);
    expect(messages.page.find((m) => m.role === "assistant")?.text).toContain(
        "The provisional program is saved.",
    );
});

test("Sources native reads preserve documentary state and reject stale scheduled input", async () => {
    const { seedCapturedSources } = await import(
        "@/__tests__/setup/sources-mission"
    );
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    const before = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "source-method",
            input: {
                kind: "read",
                path: `/agent-skills/${sourcesPackageId}/source-preparation/SKILL.md`,
            },
        },
    );
    await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    await f.t.action(internal.integrations.agentSkillReader.execute, {
        epoch: 1,
        requestId,
        expectedGeneration: 4,
    });
    const request = await f.t.run((ctx) => ctx.db.get(requestId));
    assert(request?.outcome?.kind === "success", JSON.stringify(request));
    expect(JSON.parse(request.outcome.valueJson).text).toContain(
        "# Preparing useful documentary material",
    );
    const after = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(after).toEqual(before);
    const staleId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "source-annex",
        input: { kind: "read", path: "examples/worked-cases.md" },
    });
    await dispatchFixtureOperation(f.t, {
        requestId: staleId,
        expectedGeneration: 4,
    });
    await f.t.mutation(internal.execution.operations.beginScheduledExecution, {
        epoch: 1,
        requestId: staleId,
        expectedGeneration: 4,
    });
    const { createReadTool } = await import("@earendil-works/pi-coding-agent");
    const { skillResource } = await import("@convex/execution/agentSkills");
    const binding = getAgentDefinition("sources_v1").skills;
    assert(binding);
    const path = `/agent-skills/${sourcesPackageId}/source-preparation/examples/worked-cases.md`;
    const resolved = skillResource(binding, path);
    const native = createReadTool(
        `/agent-skills/${sourcesPackageId}/source-preparation/`,
        {
            operations: {
                access: async (path) => {
                    skillResource(binding, path);
                },
                readFile: async (path) =>
                    Buffer.from(skillResource(binding, path).resource.content),
                detectImageMimeType: async () => null,
            },
        },
    );
    const read = await native.execute("late-annex", { path });
    const text = read.content
        .map((item) => (item.type === "text" ? item.text : ""))
        .join("\n");
    await f.t.run((ctx) => ctx.db.patch(f.missionId, { generation: 5 }));
    await expect(
        f.t.query(internal.execution.operations.readScheduledInput, {
            epoch: 1,
            requestId: staleId,
            expectedGeneration: 4,
        }),
    ).rejects.toThrow("stale_execution");
    const stale = await f.t.run((ctx) => ctx.db.get(staleId));
    expect(stale?.outcome).toBeUndefined();
    expect(
        await f.t.mutation(internal.execution.operations.recordResult, {
            epoch: 1,
            requestId: staleId,
            expectedGeneration: 4,
            outcome: {
                kind: "success",
                valueJson: JSON.stringify({
                    packageId: resolved.pkg.id,
                    path,
                    resourceHash: resolved.resource.hash,
                    text,
                }),
            },
        }),
    ).toMatchObject({ kind: "refused", code: "stale_execution" });
    const retainedLate = await f.t.run((ctx) => ctx.db.get(staleId));
    expect(retainedLate).toMatchObject({
        status: "observed",
        outcome: { kind: "success" },
    });
    expect(retainedLate?.adoptedAt).toBeUndefined();
    expect(await f.t.run((ctx) => ctx.db.get(f.preparationId))).toEqual(before);
});

test("Sources provider input receives its native method and annex through the mission loop", async () => {
    const { seedCapturedSources, unexaminedGapDeclaration } = await import(
        "@/__tests__/setup/sources-mission"
    );
    const { installModel } = await import(
        "@/__tests__/setup/model-configuration"
    );
    const { runPiMission } = await import("@convex/integrations/piMission");
    const { PI_SLICE_YIELD_SAFETY_MS } = await import("@convex/resourcePolicy");
    vi.useFakeTimers();
    const f = await seedCapturedSources({
        text: "BOSTON, October 29, 2026 (GLOBE NEWSWIRE) -- The workflow requires insurer approval.",
    });
    await f.t.run(async ({ db }) => {
        const source = await db.get(f.sourceId);
        assert(source);
        await db.patch(f.sourceId, {
            origin: "exa",
            dateEvidence: [
                ...source.dateEvidence,
                {
                    kind: "publication",
                    value: "2026-10-28",
                    precision: "day",
                    origin: {
                        kind: "metadata",
                        label: "Exa search publishedDate",
                        raw: "2026-10-28",
                    },
                },
            ],
        });
    });
    await installModel(f.t, nativePiFixtureRoute, "sources", {
        contextWindow: 32768,
    });
    const { pinMissionModel } = await import("@convex/modelConfiguration");
    await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        await pinMissionModel(ctx, mission);
    });
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const context = await f.t.query(internal.execution.context.build, {
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    assert(context.kind === "ready");
    const needs = JSON.parse(context.inputJson).activeWork.needs as {
        id: string;
    }[];
    const requests: string[] = [];
    const compactionRequests: string[] = [];
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                const wire = String(init.body);
                if (!JSON.parse(wire).tools?.length) {
                    compactionRequests.push(wire);
                    return nativeTextReply(
                        `Retain source-preparation, its original immutable ${sourcesPackageId} package, documentary needs and unfinished work. Reconsult the admitted annex after compaction.`,
                    );
                }
                requests.push(wire);
                if (requests.length === 1)
                    return nativeToolReply("read", {
                        path: `/agent-skills/${sourcesPackageId}/source-preparation/SKILL.md`,
                    });
                if (requests.length === 2)
                    return nativeToolReply("read", {
                        path: "examples/worked-cases.md",
                    });
                if (requests.length === 3)
                    return nativeToolReply("read", {
                        path: "examples/worked-cases.md",
                    });
                if (requests.length === 4)
                    return nativeToolReply("search_available_material", {
                        reference: documentaryReference({
                            issuer: "capture",
                            captureId: f.captureId,
                        }),
                        query: "insurer approval",
                    });
                if (requests.length === 5)
                    return nativeToolReply("submit_completion", {
                        kind: "complete",
                        needs: needs.map((need) => ({
                            needId: need.id,
                            gap: unexaminedGapDeclaration(),
                            unperformed: [
                                "Documentary checks remain unfinished in this deterministic fixture.",
                            ],
                        })),
                    });
                throw new Error("Unexpected generation");
            }),
        ),
    );
    const running = f.t.action((ctx) =>
        runPiMission(
            ctx,
            { missionId: f.missionId, expectedGeneration: 4 },
            "source-skill-input",
            Date.now() + PI_SLICE_YIELD_SAFETY_MS,
        ),
    );
    await running;
    const pendingRead = await f.t.run(async (ctx) =>
        (
            await ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
                .collect()
        ).find((request) => request.input.kind === "read"),
    );
    assert(pendingRead);
    await f.t.action(internal.integrations.agentSkillReader.execute, {
        epoch: 1,
        requestId: pendingRead._id,
        expectedGeneration: 4,
    });
    await f.t.action((ctx) =>
        runPiMission(
            ctx,
            { missionId: f.missionId, expectedGeneration: 4 },
            "source-annex-before-compaction",
            Date.now() + PI_SLICE_YIELD_SAFETY_MS,
        ),
    );
    const annexRead = await f.t.run(async (ctx) =>
        (
            await ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
                .collect()
        ).find(
            (request) =>
                request.input.kind === "read" &&
                request.input.path === "examples/worked-cases.md",
        ),
    );
    assert(annexRead);
    await f.t.action(internal.integrations.agentSkillReader.execute, {
        epoch: 1,
        requestId: annexRead._id,
        expectedGeneration: 4,
    });
    const originalAnnex = await f.t.run((ctx) => ctx.db.get(annexRead._id));
    assert(originalAnnex?.outcome?.kind === "success");
    const originalPackage = packages.packages[0];
    assert(originalPackage);
    addNewerPackage(originalPackage, `${sourcesPackageId}-newer`);
    expect(
        skillResource(
            {
                packageId: `${sourcesPackageId}-newer`,
                skillName: "source-preparation",
            },
            `/agent-skills/${sourcesPackageId}-newer/source-preparation/examples/worked-cases.md`,
        ).resource.content,
    ).toContain("NEWER PACKAGE CONTENT");
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, f.missionId, 4, 8, 16_250);
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        120,
    );
    expect(requests).toHaveLength(5);
    expect(compactionRequests.length).toBeGreaterThan(0);
    expect(requests[0]).toContain("<name>source-preparation</name>");
    expect(requests[0]).not.toContain("# Worked source preparation cases");
    expect(requests[1]).toContain("# Preparing useful documentary material");
    expect(requests[3]).toContain("# Worked source preparation cases");
    expect(requests[3]).not.toContain("NEWER PACKAGE CONTENT");
    expect(requests[1]).toContain("<name>source-preparation</name>");
    expect(requests[2]).not.toContain("# Framing a research request");
    const rereadTools = JSON.parse(requests[3] ?? "{}").messages.filter(
        (message: { role: string }) => message.role === "tool",
    );
    expect(JSON.parse(rereadTools.at(-1).content).value).toEqual(
        JSON.parse(originalAnnex.outcome.valueJson),
    );
    const tools = JSON.parse(requests[4] ?? "{}").messages.filter(
        (message: { role: string }) => message.role === "tool",
    );
    const material = toolResultValue<{
        captureId: string;
        document: {
            dates: { publication: { status: string } };
            publishedAt: number | null;
        };
    }>(tools.at(-1).content).value;
    expect(material.captureId).toBe(f.captureId);
    expect(material.document.dates.publication.status).toBe("conflict");
    expect(material.document.publishedAt).toBeNull();
});

test("Workbench skill admission closes when framing is fixed", async () => {
    const f = await seedWorkbench(
        false,
        undefined,
        undefined,
        "Prepare a program.",
        undefined,
        null,
    );
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.currentFramingRevisionId);
        await ctx.db.patch(f.runId, {
            fixedFramingRevisionId: run.currentFramingRevisionId,
        });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "post-start-method",
            input: {
                kind: "read",
                path: `/agent-skills/${packageId}/workbench-framing/SKILL.md`,
            },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "refused", code: "skill_resource_not_allowed" });
});

test("Workbench skill admission uses the active correction identity without reading its draft", async () => {
    const f = await seedWorkbench(
        false,
        undefined,
        undefined,
        "Prepare a program.",
        undefined,
        null,
    );
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    const invocation = await beginFixtureInvocation(f.t, {
        missionId: active.missionId,
        expectedGeneration: 1,
        taskKey: "rejected-skill-draft",
        nativeInput: await workbenchAdmissionInput(f.t, active.missionId),
        provenance: "live",
    });
    assert(invocation.kind === "ready");
    await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(active.missionId);
        assert(mission?.conversationTurnId);
        const turn = await ctx.db.get(mission.conversationTurnId);
        assert(turn?.responseControl);
        await ctx.db.patch(turn._id, {
            responseControl: {
                ...turn.responseControl,
                correction: {
                    invocationId: invocation.invocationId,
                    instructionVersion: turn.instructionVersion,
                    reminder: "Revise the explanation.",
                },
            },
        });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "correction-skill-read",
            input: {
                kind: "read",
                path: `/agent-skills/${packageId}/workbench-framing/SKILL.md`,
            },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "refused", code: "skill_resource_not_allowed" });
});

test.each([
    "first page",
    "EOF page",
])("equivalent skill pages remain reused while work continues beyond the former stop: %s", async (page) => {
    const f = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        "Investigate routing decisions.",
        undefined,
        null,
    );
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    let calls = 0;
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async () => {
                calls++;
                if (calls === 6)
                    return nativeToolReply("adjust_framing", {
                        content: {
                            scope: "Investigate routing decisions.",
                            questions: [
                                {
                                    id: "routing",
                                    shortLabel: "Routing",
                                    text: "Who controls routing decisions?",
                                    rationale: "Locate authority.",
                                },
                            ],
                        },
                        eventBasis: { kind: "none" },
                    });
                if (calls >= 7)
                    return nativeTextReply("The routing program is saved.");
                return nativeToolReply("read", {
                    path:
                        calls === 1
                            ? `/agent-skills/${packageId}/workbench-framing/SKILL.md`
                            : "SKILL.md",
                    ...(page === "EOF page"
                        ? {
                              offset:
                                  skillResource(
                                      {
                                          packageId,
                                          skillName: "workbench-framing",
                                      },
                                      `/agent-skills/${packageId}/workbench-framing/SKILL.md`,
                                  ).resource.content.split("\n").length - 1,
                              limit: calls + 1,
                          }
                        : calls === 1
                          ? {}
                          : { offset: 1 }),
                });
            }),
        ),
    );
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        120,
    );
    const reads = await f.t.run((ctx) =>
        ctx.db.query("agentOperationRequests").collect(),
    );
    expect(reads.filter((read) => read.input.kind === "read")).toHaveLength(1);
    const missions = await f.t.run((ctx) =>
        ctx.db.query("agentMissions").collect(),
    );
    expect(missions[0]?.status).toBe("completed");
    expect(calls).toBe(7);
});

test.each([
    { path: "http://[" },
    { path: "SKILL.md", offset: 10000, limit: 1 },
])("invalid native read input returns corrective feedback and permits valid work: %j", async (input) => {
    const activity = "Investigate routing decisions.";
    const f = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        activity,
        undefined,
        null,
    );
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const wires: string[] = [];
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                wires.push(String(init.body));
                if (wires.length === 1) return nativeToolReply("read", input);
                if (wires.length === 2)
                    return nativeToolReply("read", {
                        path: "SKILL.md",
                        offset: 1,
                        limit: 1,
                    });
                if (wires.length === 3)
                    return nativeToolReply("adjust_framing", {
                        eventBasis: { kind: "none" },
                        content: {
                            scope: activity,
                            questions: [
                                {
                                    id: "control",
                                    shortLabel: "Control",
                                    text: "Who authorizes routing decisions?",
                                    rationale:
                                        "Investigate execution authority.",
                                },
                            ],
                        },
                    });
                if (wires.length === 4)
                    return nativeTextReply("The provisional program is saved.");
                throw Error("Unexpected generation after completed correction");
            }),
        ),
    );
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        120,
    );
    expect(wires).toHaveLength(4);
    expect(wires[1]).toContain("invalid_operation_input");
    const reads = await f.t.run(async (ctx) =>
        (await ctx.db.query("agentOperationRequests").collect()).filter(
            (request) => request.input.kind === "read",
        ),
    );
    expect(reads).toHaveLength(2);
    expect(reads[0]?.outcome).toMatchObject({
        kind: "unavailable",
        code: "invalid_operation_input",
    });
    expect(reads[1]?.outcome?.kind).toBe("success");
    const mission = await f.t.run((ctx) =>
        ctx.db.query("agentMissions").first(),
    );
    expect(mission?.blockCode).toBeUndefined();
    const framing = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.currentFramingRevisionId);
        return ctx.db.get(run.currentFramingRevisionId);
    });
    expect(framing?.content.questions).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                text: "Who authorizes routing decisions?",
            }),
        ]),
    );
});
