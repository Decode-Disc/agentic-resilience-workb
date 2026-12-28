import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { displayedDocumentaryPassage } from "@convex/domain/savedMaterial";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { SourceReviewReads } from "@convex/domain/sourceReviewReads";
import {
    prepareSourcesMaterial,
    sourcesReadingReferenceWindow,
} from "@convex/domain/sources";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import {
    modelOperationOutcome,
    type OperationOutcome,
} from "@convex/execution/agentDefinition";
import {
    MAX_OPERATION_RESULT_BYTES,
    MAX_SOURCE_SEARCH_BLOCKS,
    SOURCE_CONTEXT_PAGE_CHARACTERS,
} from "@convex/resourcePolicy";
import { afterEach, assert, expect, test, vi } from "vitest";
import { respaced } from "@/__tests__/setup/documentary-references";
import { installModel } from "@/__tests__/setup/model-configuration";
import { scopedFixtureControl } from "@/__tests__/setup/model-stream";
import {
    beginFixtureInvocation,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import {
    dispatchSourcesOperation,
    gapDeclaration,
    seedCapturedSources,
} from "@/__tests__/setup/sources-mission";

const examiner = vi.hoisted(() => vi.fn());
vi.mock("@convex/integrations/documentaryControl", () => ({
    examineDocumentaryContributions: examiner,
}));

afterEach(() => {
    vi.unstubAllEnvs();
    examiner.mockReset();
});

function stubExaminer() {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    examiner.mockImplementation(async (input, route, dependencies) => {
        await dependencies.beforeDispatch(
            JSON.stringify({ model: route.model, fixture: true }),
            { effectiveMaxOutputTokens: route.descriptor.maxTokens },
        );
        return {
            status: "succeeded",
            model: route.model,
            latencyMs: 1,
            dispatchOutcome: "response_received",
            output: scopedFixtureControl(
                input.contributions,
                input.contributions.map((c: { id: string }) => ({
                    contributionId: c.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "Supported context.",
                })),
            ),
        };
    });
}

async function clearCaptureIndex(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
) {
    await f.t.run(async (ctx) => {
        for (const row of await ctx.db.query("sourceSearchCaptures").collect())
            await ctx.db.delete(row._id);
        for (const row of await ctx.db.query("sourceSearchPassages").collect())
            await ctx.db.delete(row._id);
    });
}

async function replaceCaptureText(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
    text: string,
) {
    const contentHash = sha256Hex(text);
    await f.t.run(async (ctx) => {
        const storageId = await ctx.storage.store(
            new Blob([text], { type: "text/plain" }),
        );
        await ctx.db.patch(f.captureId, {
            storageId,
            contentHash,
            byteCount: new TextEncoder().encode(text).byteLength,
        });
    });
    await clearCaptureIndex(f);
}

async function readContext(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
    reference: string,
    cause: string,
) {
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause,
            input: { kind: "read_in_context", reference },
        },
    );
    const outcome = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    return { requestId, outcome };
}

type CharacterRange = { startOffset: number; endOffset: number };
type StoredPage = { text: string; range: CharacterRange };
type ModelPage = {
    indexedPassages: { exactQuote: string; range: CharacterRange }[];
    textOutsidePassages?: { range: CharacterRange; text: string }[];
};

function modelView(
    requestId: Id<"agentOperationRequests">,
    outcome: OperationOutcome,
    definitionId:
        | "sources_v1"
        | "workbench_v1"
        | "saved_material_inspection_v1" = "sources_v1",
) {
    return modelOperationOutcome(
        getAgentDefinition(definitionId),
        requestId,
        outcome,
    );
}

/**
 * Rebuilds the page from what the model receives: no visible character of the retained text is missing or altered,
 * and the text sent beside the passages repeats none of theirs.
 */
function expectPageSentOnce(stored: StoredPage, sent: ModelPage) {
    expect(sent).not.toHaveProperty("text");
    const rebuilt: (string | undefined)[] = stored.text
        .split("")
        .map(() => undefined);
    const inPassages = new Set<number>();
    for (const passage of sent.indexedPassages)
        passage.exactQuote.split("").forEach((character, index) => {
            const at =
                passage.range.startOffset - stored.range.startOffset + index;
            rebuilt[at] = character;
            inPassages.add(at);
        });
    for (const part of sent.textOutsidePassages ?? []) {
        expect(part.text.trim()).not.toBe("");
        expect(part.text).toHaveLength(
            part.range.endOffset - part.range.startOffset,
        );
        part.text.split("").forEach((character, index) => {
            const at =
                part.range.startOffset - stored.range.startOffset + index;
            expect(inPassages.has(at)).toBe(false);
            expect(rebuilt[at]).toBeUndefined();
            rebuilt[at] = character;
        });
    }
    expect(rebuilt).toHaveLength(stored.text.length);
    expect(
        rebuilt
            .map((character) => character ?? " ")
            .join("")
            .replace(/\s/g, ""),
    ).toBe(stored.text.replace(/\s/g, ""));
}

test("the model receives each covered page character once, can still cite it, and the retained result is unchanged", async () => {
    stubExaminer();
    const paragraphOne =
        "Acme Platform routes enterprise support tickets and retains direct billing authority across regional accounts.";
    const paragraphTwo =
        "Independent auditors noted that third-party workflow agents still require Acme API approval before executing refunds.";
    const opening = "## Billing Authority\n\n";
    const between = "\n\n## Audit Findings\n\n";
    const closing = "\n\n## Appendix";
    const fullText = `${opening}${paragraphOne}${between}${paragraphTwo}${closing}`;
    const f = await seedCapturedSources({ text: fullText });
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    await clearCaptureIndex(f);
    const { requestId, outcome } = await readContext(
        f,
        documentaryReference({ issuer: "capture", captureId: f.captureId }),
        "read-model-view",
    );
    assert(outcome.kind === "success");
    const stored = JSON.parse(outcome.valueJson);
    expect(stored.text).toBe(fullText);

    const rendered = modelView(requestId, outcome);
    const sent = JSON.parse(rendered);
    expectPageSentOnce(stored, sent.value);
    expect(rendered.split(paragraphOne)).toHaveLength(2);
    expect(rendered.split(paragraphTwo)).toHaveLength(2);
    const { text: _text, ...withoutText } = stored;
    const secondStart = fullText.indexOf(paragraphTwo);
    expect(sent).toEqual({
        kind: "success",
        requestId,
        value: {
            ...withoutText,
            textOutsidePassages: [
                {
                    range: { startOffset: 0, endOffset: opening.length },
                    text: opening,
                },
                {
                    range: {
                        startOffset: opening.length + paragraphOne.length,
                        endOffset: secondStart,
                    },
                    text: between,
                },
                {
                    range: {
                        startOffset: secondStart + paragraphTwo.length,
                        endOffset: fullText.length,
                    },
                    text: closing,
                },
            ],
        },
    });
    for (const definitionId of [
        "workbench_v1",
        "saved_material_inspection_v1",
    ] as const)
        expect(modelView(requestId, outcome, definitionId)).toBe(rendered);
    const retained = await f.t.run((ctx) => ctx.db.get(requestId));
    assert(retained?.outcome?.kind === "success");
    expect(retained.outcome.valueJson).toBe(outcome.valueJson);

    // The page reference still resolves the whole displayed page, headings included.
    expect(
        await f.t.run((ctx) =>
            displayedDocumentaryPassage(ctx, sent.value.reference),
        ),
    ).toMatchObject({ item: "passage", excerpt: fullText });

    // A passage order read from the model-visible result selects the exact quotation.
    const cited = sent.value.indexedPassages[1];
    const submitId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "qualify-from-model-view",
        input: {
            kind: "submit_documentary_qualification",
            sourceId: f.sourceId,
            captureId: f.captureId,
            expectedTaskId: null,
            producer: { state: "not_established" },
            changes: [
                {
                    contribution: {
                        needIds: ["common-context"],
                        statement: "Refunds require Acme API approval.",
                        attribution: "Independent auditors",
                        period: "undated",
                        modality: "reported",
                        kind: "context",
                        evidence: [
                            {
                                readRequestId: sent.requestId,
                                passageOrder: cited.passageOrder,
                            },
                        ],
                    },
                },
            ],
        },
    });
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: submitId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    expect(examiner.mock.calls[0]?.[0].contributions[0].evidence).toEqual([
        {
            captureId: f.captureId,
            passageOrder: cited.passageOrder,
            quotation: paragraphTwo,
        },
    ]);
});

const PAGE_REQUEST = "page-request" as Id<"agentOperationRequests">;

/** A retained page of a later capture extent, with passages cut at the given page positions. */
function retainedPage(
    text: string,
    spans: [start: number, end: number][],
    pageStart = 500,
) {
    return {
        kind: "read_in_context" as const,
        reference: "page-reference",
        readKind: "context",
        range: { startOffset: pageStart, endOffset: pageStart + text.length },
        text,
        captureCharacters: pageStart + text.length,
        indexedPassages: spans.map(([start, end], passageOrder) => ({
            passageOrder,
            exactQuote: text.slice(start, end),
            range: {
                startOffset: pageStart + start,
                endOffset: pageStart + end,
            },
            headingPath: [],
        })),
    };
}

function sentValue(value: unknown) {
    return JSON.parse(
        modelView(PAGE_REQUEST, {
            kind: "success",
            valueJson: JSON.stringify(value),
        }),
    ).value;
}

const block = (letter: string) => letter.repeat(200);

test("only the parts no passage covers accompany the passages, at exact capture offsets", () => {
    const text = `${block("a")}\n\n${block("b")}\n\n## Data Rights\n\n${block("c")}`;
    const page = retainedPage(text, [
        [0, 200],
        [202, 402],
        [420, 620],
    ]);
    const sent = sentValue(page);
    expect(sent.textOutsidePassages).toEqual([
        {
            range: { startOffset: 902, endOffset: 920 },
            text: "\n\n## Data Rights\n\n",
        },
    ]);
    expect(sent.indexedPassages).toEqual(page.indexedPassages);
    expectPageSentOnce(page, sent);
});

test("a page its passages cover entirely sends no other text field", () => {
    const page = retainedPage(`${block("a")}\n\n${block("b")}`, [
        [0, 200],
        [202, 402],
    ]);
    const sent = sentValue(page);
    expect(sent).not.toHaveProperty("textOutsidePassages");
    expectPageSentOnce(page, sent);
});

test("overlapping and nested passages are sent as they are without repeating or losing page text", () => {
    const text = `${block("a")}${block("b")}${block("c")} tail ${block("d")}`;
    const page = retainedPage(text, [
        [0, 400],
        [100, 200],
        [300, 600],
    ]);
    const sent = sentValue(page);
    expect(sent.indexedPassages).toEqual(page.indexedPassages);
    expect(sent.textOutsidePassages).toEqual([
        {
            range: { startOffset: 1100, endOffset: 1306 },
            text: ` tail ${block("d")}`,
        },
    ]);
    expectPageSentOnce(page, sent);
});

test("a passage whose quotation is not the page text at its range covers nothing", () => {
    const page = retainedPage(`${block("a")}\n\n${block("b")}`, [
        [0, 200],
        [202, 402],
    ]);
    const altered = {
        ...page,
        indexedPassages: page.indexedPassages.map((passage, index) =>
            index === 1 ? { ...passage, exactQuote: block("z") } : passage,
        ),
    };
    expect(sentValue(altered).textOutsidePassages).toEqual([
        {
            range: { startOffset: 700, endOffset: 902 },
            text: `\n\n${block("b")}`,
        },
    ]);
});

test("a page too fragmented to fit one result once split keeps its retained form", () => {
    const text = Array.from({ length: 450 }, () => "## H\n\nx").join("\n\n");
    const page = retainedPage(
        text,
        [...text.matchAll(/x/g)].map((match): [number, number] => [
            match.index,
            match.index + 1,
        ]),
    );
    expect(
        new TextEncoder().encode(JSON.stringify(page)).length,
    ).toBeLessThanOrEqual(MAX_OPERATION_RESULT_BYTES);
    expect(sentValue(page)).toEqual(page);
});

const page = retainedPage(`## Title\n\n${block("a")}`, [[10, 210]]);
const { indexedPassages, ...pageWithoutPassages } = page;

test.each([
    ["a result stored before passages existed", pageWithoutPassages],
    ["a page with no indexed passage", { ...page, indexedPassages: [] }],
    [
        "a blank page with no indexed passage",
        { ...page, text: "\n\n", indexedPassages: [] },
    ],
    [
        "a focal read",
        {
            ...pageWithoutPassages,
            indexedPassage: {
                passageOrder: 0,
                exactQuote: indexedPassages[0]?.exactQuote,
            },
        },
    ],
])("%s reaches the model unchanged", (_label, value) => {
    expect(
        modelView(PAGE_REQUEST, {
            kind: "success",
            valueJson: JSON.stringify(value),
        }),
    ).toBe(
        JSON.stringify({
            kind: "success",
            requestId: PAGE_REQUEST,
            value,
        }),
    );
});

test.each([
    "refused",
    "unavailable",
] as const)("a %s page read reaches the model without page fields", (kind) => {
    const sent = JSON.parse(
        modelView(PAGE_REQUEST, { kind, code: "capture_corrupt" }),
    );
    expect(Object.keys(sent).sort()).toEqual([
        "code",
        "diagnostic",
        "kind",
        "requestId",
    ]);
});

test("reading an unindexed capture from the beginning returns citable indexedPassages accepted by qualification", async () => {
    stubExaminer();
    const paragraphOne =
        "Acme Platform routes enterprise support tickets and retains direct billing authority across regional accounts.";
    const paragraphTwo =
        "Independent auditors noted that third-party workflow agents still require Acme API approval before executing refunds.";
    const fullText = `## Billing Authority\n\n${paragraphOne}\n\n## Audit Findings\n\n${paragraphTwo}`;
    const f = await seedCapturedSources({ text: fullText });
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    await clearCaptureIndex(f);

    const captureRef = documentaryReference({
        issuer: "capture",
        captureId: f.captureId,
    });
    const { requestId, outcome } = await readContext(
        f,
        captureRef,
        "read-beginning-unindexed",
    );
    assert(outcome.kind === "success");
    const result = JSON.parse(outcome.valueJson);
    expect(result.readKind).toBe("beginning");
    expect(result.indexedPassages).toHaveLength(2);
    expect(result.indexedPassages[0]).toMatchObject({
        passageOrder: 0,
        exactQuote: paragraphOne,
        headingPath: ["Billing Authority"],
    });
    expect(result.indexedPassages[1]).toMatchObject({
        passageOrder: 1,
        exactQuote: paragraphTwo,
        headingPath: ["Billing Authority", "Audit Findings"],
    });
    for (const p of result.indexedPassages) {
        expect(p.exactQuote).toBe(
            fullText.slice(p.range.startOffset, p.range.endOffset),
        );
    }
    expect(result.text).toBe(fullText);
    expect(result.nextReference).toBeUndefined();

    // Framing's displayedDocumentaryPassage continues to resolve the beginning read reference.
    const framingPassage = await f.t.run((ctx) =>
        displayedDocumentaryPassage(ctx, result.reference),
    );
    expect(framingPassage).toMatchObject({
        item: "passage",
        readKind: "beginning",
        excerpt: result.text,
    });

    // Submitting a qualification directly from the beginning read materializes the exact quotation.
    const submitId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "qualify-from-beginning-read",
        input: {
            kind: "submit_documentary_qualification",
            sourceId: f.sourceId,
            captureId: f.captureId,
            expectedTaskId: null,
            producer: { state: "not_established" },
            changes: [
                {
                    contribution: {
                        needIds: ["common-context"],
                        statement:
                            "Third-party workflow agents require Acme API approval before executing refunds.",
                        attribution: "Independent auditors",
                        period: "undated",
                        modality: "reported",
                        kind: "context",
                        evidence: [
                            {
                                readRequestId: requestId,
                                passageOrder: 1,
                            },
                        ],
                    },
                },
            ],
        },
    });
    const submitted = await dispatchSourcesOperation(f.t, {
        requestId: submitId,
        expectedGeneration: 4,
    });
    expect(submitted).toMatchObject({ kind: "success" });
    expect(examiner).toHaveBeenCalledTimes(1);
    expect(examiner.mock.calls[0]?.[0].contributions[0].evidence).toEqual([
        {
            captureId: f.captureId,
            passageOrder: 1,
            quotation: paragraphTwo,
        },
    ]);
    const retainedTask = await f.t.run(async (ctx) => {
        const prep = await ctx.db.get(f.preparationId);
        const taskId = prep?.sourcesMission?.qualifications[0];
        return taskId ? ctx.db.get(taskId) : null;
    });
    assert(retainedTask?.output.kind === "documentary_qualification");
    expect(retainedTask.output.contributions[0]?.evidence).toEqual([
        {
            captureId: f.captureId,
            passageOrder: 1,
            quotation: paragraphTwo,
        },
    ]);
});

test("multi-page read_in_context aligns pages to whole passages, cites page 2, and rejects off-page passageOrders", async () => {
    stubExaminer();
    const paragraphs = Array.from({ length: 12 }, (_, index) => {
        const tag = `Section ${index + 1}:`;
        const body =
            `Acme operational telemetry block ${index + 1} records customer workflow routing decisions across regions. `.repeat(
                8,
            );
        return `${tag} ${body.trim()}`;
    });
    const fullText = paragraphs.join("\n\n");
    expect(fullText.length).toBeGreaterThan(SOURCE_CONTEXT_PAGE_CHARACTERS);

    const f = await seedCapturedSources({ text: fullText });
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    await clearCaptureIndex(f);

    const captureRef = documentaryReference({
        issuer: "capture",
        captureId: f.captureId,
    });
    const page1 = await readContext(f, captureRef, "read-page-1");
    assert(page1.outcome.kind === "success");
    const result1 = JSON.parse(page1.outcome.valueJson);
    const indexedTotal = await f.t.run(async (ctx) => {
        const rows = await ctx.db.query("sourceSearchPassages").collect();
        return rows.filter((row) => row.captureId === f.captureId).length;
    });
    expect(indexedTotal).toBeGreaterThanOrEqual(4);
    expect(result1.indexedPassages.length).toBeGreaterThan(0);
    expect(result1.indexedPassages.length).toBeLessThan(indexedTotal);
    expect(result1.text.length).toBeLessThanOrEqual(
        SOURCE_CONTEXT_PAGE_CHARACTERS,
    );
    expect(result1.range.startOffset).toBe(0);
    expect(result1.nextReference).toEqual(expect.any(String));
    const lastPage1Passage =
        result1.indexedPassages[result1.indexedPassages.length - 1];
    expect(result1.range.endOffset).toBe(lastPage1Passage.range.endOffset);
    expect(result1.text.endsWith(lastPage1Passage.exactQuote)).toBe(true);

    // Follow nextReference to page 2.
    const page2 = await readContext(f, result1.nextReference, "read-page-2");
    assert(page2.outcome.kind === "success");
    const result2 = JSON.parse(page2.outcome.valueJson);
    expect(result2.indexedPassages.length).toBeGreaterThan(0);
    expect(result2.indexedPassages[0].passageOrder).toBe(
        lastPage1Passage.passageOrder + 1,
    );
    expect(result2.range.startOffset).toBe(result1.range.endOffset);
    expect(result2.range.endOffset).toBe(fullText.length);
    expect(result1.text + result2.text).toBe(fullText);
    expect(result2.nextReference).toBeUndefined();

    const allPassages = [
        ...result1.indexedPassages,
        ...result2.indexedPassages,
    ];
    for (const p of allPassages) {
        expect(p.exactQuote).toBe(
            fullText.slice(p.range.startOffset, p.range.endOffset),
        );
    }
    expect(
        allPassages.map((p: { passageOrder: number }) => p.passageOrder),
    ).toEqual(Array.from({ length: indexedTotal }, (_, i) => i));

    // Submitting a page-2 passageOrder against page 1's readRequestId must fail.
    const page2Passage = result2.indexedPassages[0];
    const rejectedSubmitId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "qualify-off-page-order",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: f.sourceId,
                captureId: f.captureId,
                expectedTaskId: null,
                producer: { state: "not_established" },
                changes: [
                    {
                        contribution: {
                            needIds: ["common-context"],
                            statement: "Off-page statement.",
                            attribution: "Acme",
                            period: "undated",
                            modality: "reported",
                            kind: "context",
                            evidence: [
                                {
                                    readRequestId: page1.requestId,
                                    passageOrder: page2Passage.passageOrder,
                                },
                            ],
                        },
                    },
                ],
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: rejectedSubmitId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "unavailable", code: "documentary_quote_invalid" });
    expect(examiner).not.toHaveBeenCalled();

    // Submitting the same page-2 passageOrder against page 2's readRequestId succeeds end-to-end.
    const acceptedSubmitId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "qualify-from-page-2",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: f.sourceId,
                captureId: f.captureId,
                expectedTaskId: null,
                producer: { state: "not_established" },
                changes: [
                    {
                        contribution: {
                            needIds: ["common-context"],
                            statement: "Page-2 operational telemetry detail.",
                            attribution: "Acme",
                            period: "undated",
                            modality: "reported",
                            kind: "context",
                            evidence: [
                                {
                                    readRequestId: page2.requestId,
                                    passageOrder: page2Passage.passageOrder,
                                },
                            ],
                        },
                    },
                ],
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: acceptedSubmitId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    expect(examiner).toHaveBeenCalledTimes(1);
    expect(examiner.mock.calls[0]?.[0].contributions[0].evidence).toEqual([
        {
            captureId: f.captureId,
            passageOrder: page2Passage.passageOrder,
            quotation: page2Passage.exactQuote,
        },
    ]);
});

test("a search match and a next page open from respaced references, while altered ones stay refused", async () => {
    const text = Array.from(
        { length: 12 },
        (_, index) =>
            `Section ${index + 1}: ${`Acme telemetry block ${index + 1} records workflow routing decisions. `.repeat(12).trim()}`,
    ).join("\n\n");
    const f = await seedCapturedSources({ text });
    const first = await readContext(
        f,
        documentaryReference({ issuer: "capture", captureId: f.captureId }),
        "read-first-page",
    );
    assert(first.outcome.kind === "success");
    const { nextReference } = JSON.parse(first.outcome.valueJson);
    const search = await dispatchFixtureOperation(f.t, {
        requestId: await f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "search-telemetry",
            input: {
                kind: "search_available_material",
                query: "telemetry routing",
                reference: documentaryReference({
                    issuer: "capture",
                    captureId: f.captureId,
                }),
            },
        }),
        expectedGeneration: 4,
    });
    assert(search.kind === "success", JSON.stringify(search));
    const match = JSON.parse(search.valueJson).passages[0];

    const next = await readContext(f, respaced(nextReference), "open-next");
    assert(next.outcome.kind === "success", JSON.stringify(next.outcome));
    expect(JSON.parse(next.outcome.valueJson).range.startOffset).toBe(
        JSON.parse(first.outcome.valueJson).range.endOffset,
    );
    const focal = await readContext(f, respaced(match.reference), "open-match");
    assert(focal.outcome.kind === "success", JSON.stringify(focal.outcome));
    expect(JSON.parse(focal.outcome.valueJson).text).toContain(
        match.exactQuote,
    );

    for (const [cause, change] of Object.entries({
        "match-never-shown": { index: 999 },
        "another-kind-of-item": { item: "document", index: undefined },
        "unknown-extra-key": { note: "added" },
    }))
        expect(
            (
                await readContext(
                    f,
                    JSON.stringify({
                        ...JSON.parse(match.reference),
                        ...change,
                    }),
                    cause,
                )
            ).outcome,
            cause,
        ).toMatchObject({
            kind: "refused",
            code: "source_reference_not_observed",
        });
});

test("overlapping markdown tables across a page boundary are neither truncated nor skipped", async () => {
    stubExaminer();
    const introBlocks = Array.from(
        { length: 6 },
        (_, i) =>
            `Intro section ${i + 1}: ` +
            "Regional enterprise routing metrics remained stable across quarterly deployments. ".repeat(
                10,
            ),
    ).join("\n\n");
    const shortTableLeadIn =
        "Table 1 summarizes FY2024 and FY2025 segment revenue and gross margin across enterprise regions.";
    const financialTable = [
        "| Segment | FY2024 Revenue ($M) | FY2025 Revenue ($M) | Gross Margin |",
        "| --- | --- | --- | --- |",
        ...Array.from(
            { length: 24 },
            (_, i) =>
                `| Enterprise Region ${i + 1} | ${100 + i * 5} | ${120 + i * 6} | ${70 + (i % 5)}% |`,
        ),
    ].join("\n");
    const outro =
        "Closing note: management expects enterprise routing volumes to remain concentrated in regulated verticals.";
    const fullText = `${introBlocks}\n\n${shortTableLeadIn}\n\n${financialTable}\n\n${outro}`;
    expect(fullText.length).toBeGreaterThan(SOURCE_CONTEXT_PAGE_CHARACTERS);

    const f = await seedCapturedSources({ text: fullText });
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    await clearCaptureIndex(f);

    const captureRef = documentaryReference({
        issuer: "capture",
        captureId: f.captureId,
    });
    const seenOrders = new Set<number>();
    let ref: string | undefined = captureRef;
    let tablePageId: typeof f.readRequestId | undefined;
    let tablePassageOrder: number | undefined;
    let guard = 0;
    while (ref && guard < 10) {
        guard += 1;
        const page = await readContext(f, ref, `read-table-page-${guard}`);
        assert(page.outcome.kind === "success");
        const parsed = JSON.parse(page.outcome.valueJson);
        expectPageSentOnce(
            parsed,
            JSON.parse(modelView(page.requestId, page.outcome)).value,
        );
        for (const p of parsed.indexedPassages) {
            // Every returned passage must be fully contained in page.text (zero mid-passage truncation).
            expect(p.range.startOffset).toBeGreaterThanOrEqual(
                parsed.range.startOffset,
            );
            expect(p.range.endOffset).toBeLessThanOrEqual(
                parsed.range.endOffset,
            );
            expect(parsed.text).toContain(p.exactQuote);
            seenOrders.add(p.passageOrder);
            if (p.exactQuote.includes("| Enterprise Region 24 |")) {
                tablePageId = page.requestId;
                tablePassageOrder = p.passageOrder;
            }
        }
        ref = parsed.nextReference;
    }
    expect(ref).toBeUndefined();
    const storedPassages = await f.t.run(async (ctx) => {
        const rows = await ctx.db.query("sourceSearchPassages").collect();
        return rows
            .filter((row) => row.captureId === f.captureId)
            .sort((a, b) => a.order - b.order);
    });
    // Confirm the fixture genuinely produced at least one overlapping passage pair.
    expect(
        storedPassages.some(
            (p, idx) =>
                idx > 0 && p.startOffset < storedPassages[idx - 1]!.endOffset,
        ),
    ).toBe(true);
    // Every single indexed passage (including overlapping/nested tables) was visited.
    expect(seenOrders.size).toBe(storedPassages.length);
    expect(tablePageId).toBeDefined();
    expect(tablePassageOrder).toBeDefined();

    // The financial table passage is directly citable.
    const submitId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "qualify-table-passage",
        input: {
            kind: "submit_documentary_qualification",
            sourceId: f.sourceId,
            captureId: f.captureId,
            expectedTaskId: null,
            producer: { state: "not_established" },
            changes: [
                {
                    contribution: {
                        needIds: ["common-context"],
                        statement:
                            "Enterprise Region 24 revenue grew from $215M to $258M.",
                        attribution: "Issuer table",
                        period: "FY2024-FY2025",
                        modality: "reported",
                        kind: "context",
                        evidence: [
                            {
                                readRequestId: tablePageId!,
                                passageOrder: tablePassageOrder!,
                            },
                        ],
                    },
                },
            ],
        },
    });
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: submitId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
});

test("leading/trailing non-passage gaps, progress guarantee, and 64 KiB byte cap stay bounded", async () => {
    const f = await seedCapturedSources();
    const captureRef = documentaryReference({
        issuer: "capture",
        captureId: f.captureId,
    });

    // (a) Progress guarantee: ~4,500-char heading preamble + ~1,750-char single-chunk passage pushes passage0.endOffset > 6,000.
    const mediumPreamble = Array.from(
        { length: 68 },
        (_, i) =>
            `# Preamble Heading Line ${i + 1} with contextual markers for sizing`,
    ).join("\n\n");
    const longPassage = `${"Long operational disclosure clause verifying progress guarantee across page boundaries, ".repeat(20)}end.`;
    const secondPassage =
        "Second passage after the oversized first-passage boundary.";
    const progressText = `${mediumPreamble}\n\n${longPassage}\n\n## Next\n\n${secondPassage}`;
    await replaceCaptureText(f, progressText);
    const progPage1 = await readContext(f, captureRef, "read-progress-1");
    assert(progPage1.outcome.kind === "success");
    const progResult1 = JSON.parse(progPage1.outcome.valueJson);
    expect(progResult1.indexedPassages).toHaveLength(1);
    expect(progResult1.indexedPassages[0].passageOrder).toBe(0);
    expect(progResult1.range.endOffset).toBe(
        progResult1.indexedPassages[0].range.endOffset,
    );
    expect(progResult1.range.endOffset).toBeGreaterThan(
        SOURCE_CONTEXT_PAGE_CHARACTERS,
    );
    expect(progResult1.nextReference).toEqual(expect.any(String));
    const progPage2 = await readContext(
        f,
        progResult1.nextReference,
        "read-progress-2",
    );
    assert(progPage2.outcome.kind === "success");
    const progResult2 = JSON.parse(progPage2.outcome.valueJson);
    expect(progResult2.indexedPassages).toHaveLength(1);
    expect(progResult2.indexedPassages[0].passageOrder).toBe(1);
    expect(progResult2.nextReference).toBeUndefined();

    // (b) Huge leading (> 7,000 chars) and trailing (> 7,000 chars) non-passage text paginate without breaching 64 KiB.
    const hugeLeading = Array.from(
        { length: 120 },
        (_, i) =>
            `# Leading Header Line ${i + 1} padding for pagination test check`,
    ).join("\n\n");
    const middleBody =
        "Core substantive paragraph between huge leading and trailing heading blocks.";
    const hugeTrailing = Array.from(
        { length: 120 },
        (_, i) =>
            `# Trailing Footer Line ${i + 1} padding for pagination test check`,
    ).join("\n\n");
    await replaceCaptureText(
        f,
        `${hugeLeading}\n\n${middleBody}\n\n${hugeTrailing}`,
    );
    let cursor: string | undefined = captureRef;
    let foundMiddle = false;
    let pages = 0;
    while (cursor && pages < 10) {
        pages += 1;
        const step = await readContext(f, cursor, `read-gaps-${pages}`);
        assert(step.outcome.kind === "success");
        expect(
            new TextEncoder().encode(step.outcome.valueJson).length,
        ).toBeLessThanOrEqual(MAX_OPERATION_RESULT_BYTES);
        const parsed = JSON.parse(step.outcome.valueJson);
        if (
            parsed.indexedPassages.some(
                (p: { exactQuote: string }) => p.exactQuote === middleBody,
            )
        )
            foundMiddle = true;
        cursor = parsed.nextReference;
    }
    expect(cursor).toBeUndefined();
    expect(foundMiddle).toBe(true);
    expect(pages).toBeGreaterThanOrEqual(3);

    // (c) Serialized UTF-8 byte cap: many short passages under a deep headingPath (> 100 KiB raw) are trimmed to stay <= 64 KiB.
    const deepHeadings = [
        `# ${"A".repeat(420)}`,
        `## ${"B".repeat(420)}`,
        `### ${"C".repeat(420)}`,
    ].join("\n\n");
    const denseShortPassages = Array.from(
        { length: 90 },
        (_, i) => `#### S${i}\n\nItem ${i} fact.`,
    ).join("\n\n");
    await replaceCaptureText(f, `${deepHeadings}\n\n${denseShortPassages}`);
    const byteCapped = await readContext(f, captureRef, "read-byte-capped");
    assert(byteCapped.outcome.kind === "success");
    expect(
        new TextEncoder().encode(byteCapped.outcome.valueJson).length,
    ).toBeLessThanOrEqual(MAX_OPERATION_RESULT_BYTES);
    const byteResult = JSON.parse(byteCapped.outcome.valueJson);
    expect(byteResult.indexedPassages.length).toBeGreaterThan(0);
    expect(byteResult.indexedPassages.length).toBeLessThan(90);
    expect(byteResult.nextReference).toEqual(expect.any(String));
    const byteNext = await readContext(
        f,
        byteResult.nextReference,
        "read-byte-capped-next",
    );
    assert(byteNext.outcome.kind === "success");
    expect(
        new TextEncoder().encode(byteNext.outcome.valueJson).length,
    ).toBeLessThanOrEqual(MAX_OPERATION_RESULT_BYTES);
    expect(
        JSON.parse(byteNext.outcome.valueJson).indexedPassages.length,
    ).toBeGreaterThan(0);
});

test("focal read followed by nextReference returns citable context passages", async () => {
    stubExaminer();
    const paragraphs = Array.from({ length: 14 }, (_, index) => {
        const marker = index === 0 ? "FOCAL_ANCHOR_TERM" : `Block ${index + 1}`;
        return (
            `${marker}: ` +
            `Acme workflow dispatch record ${index + 1} documents routing control across carrier integrations. `.repeat(
                8,
            )
        );
    });
    const fullText = paragraphs.join("\n\n");
    const f = await seedCapturedSources({ text: fullText });
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );

    const captureRef = documentaryReference({
        issuer: "capture",
        captureId: f.captureId,
    });
    const searchId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "search-focal-anchor",
        input: {
            kind: "search_available_material",
            reference: captureRef,
            query: "FOCAL_ANCHOR_TERM",
        },
    });
    const searchOutcome = await dispatchFixtureOperation(f.t, {
        requestId: searchId,
        expectedGeneration: 4,
    });
    assert(searchOutcome.kind === "success");
    const focalRef = JSON.parse(searchOutcome.valueJson).passages[0].reference;
    const focal = await readContext(f, focalRef, "read-focal-start");
    assert(focal.outcome.kind === "success");
    const focalResult = JSON.parse(focal.outcome.valueJson);
    expect(focalResult.readKind).toBe("context");
    expect(focalResult.indexedPassage).toMatchObject({ passageOrder: 0 });
    expect(focalResult.nextReference).toEqual(expect.any(String));

    // Follow nextReference from focal read: returns readKind "context" + citable indexedPassages.
    const nextAfterFocal = await readContext(
        f,
        focalResult.nextReference,
        "read-next-after-focal",
    );
    assert(nextAfterFocal.outcome.kind === "success");
    const nextResult = JSON.parse(nextAfterFocal.outcome.valueJson);
    expect(nextResult.readKind).toBe("context");
    expect(nextResult.indexedPassages.length).toBeGreaterThan(0);
    const chosen = nextResult.indexedPassages[0];
    expect(chosen.range.endOffset).toBeGreaterThan(focalResult.range.endOffset);
    expect(nextResult.text).toContain(chosen.exactQuote);

    // Cite the passage returned on the post-focal next page.
    const submitId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "qualify-from-post-focal-next",
        input: {
            kind: "submit_documentary_qualification",
            sourceId: f.sourceId,
            captureId: f.captureId,
            expectedTaskId: null,
            producer: { state: "not_established" },
            changes: [
                {
                    contribution: {
                        needIds: ["common-context"],
                        statement: "Post-focal routing control detail.",
                        attribution: "Acme",
                        period: "undated",
                        modality: "reported",
                        kind: "context",
                        evidence: [
                            {
                                readRequestId: nextAfterFocal.requestId,
                                passageOrder: chosen.passageOrder,
                            },
                        ],
                    },
                },
            ],
        },
    });
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: submitId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
});

test("read_in_context handles retrieval_candidate_limit fallback, 0-passage captures, and capture_corrupt", async () => {
    const f = await seedCapturedSources();
    const captureRef = documentaryReference({
        issuer: "capture",
        captureId: f.captureId,
    });

    // (a) retrieval_candidate_limit fallback: raw page text, indexedPassages: [], non-citable, nextReference works.
    const manyBlocks = Array.from(
        { length: MAX_SOURCE_SEARCH_BLOCKS + 5 },
        (_, i) => `Line ${i}.`,
    ).join("\n\n");
    await replaceCaptureText(f, manyBlocks);
    const fallbackPage1 = await readContext(
        f,
        captureRef,
        "read-non-indexable-fallback-1",
    );
    assert(fallbackPage1.outcome.kind === "success");
    const fb1 = JSON.parse(fallbackPage1.outcome.valueJson);
    expect(fb1.text.length).toBeGreaterThan(0);
    expect(fb1.text.length).toBeLessThanOrEqual(SOURCE_CONTEXT_PAGE_CHARACTERS);
    expect(fb1.indexedPassages).toEqual([]);
    expect(fb1.nextReference).toEqual(expect.any(String));

    const rejectedFallbackSubmit = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "qualify-fallback-refused",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: f.sourceId,
                captureId: f.captureId,
                expectedTaskId: null,
                producer: { state: "not_established" },
                changes: [
                    {
                        contribution: {
                            needIds: ["common-context"],
                            statement: "Fallback cannot be cited.",
                            attribution: "Issuer",
                            period: "undated",
                            modality: "reported",
                            kind: "context",
                            evidence: [
                                {
                                    readRequestId: fallbackPage1.requestId,
                                    passageOrder: 0,
                                },
                            ],
                        },
                    },
                ],
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: rejectedFallbackSubmit,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "unavailable", code: "documentary_quote_invalid" });

    const fallbackPage2 = await readContext(
        f,
        fb1.nextReference,
        "read-non-indexable-fallback-2",
    );
    assert(fallbackPage2.outcome.kind === "success");
    expect(JSON.parse(fallbackPage2.outcome.valueJson).indexedPassages).toEqual(
        [],
    );

    // (b) 0-passage capture (headings only) falls back cleanly to raw text with indexedPassages: [].
    const headingsOnly = "# Title Only\n\n## Subtitle Only";
    await replaceCaptureText(f, headingsOnly);
    const zeroPassage = await readContext(f, captureRef, "read-zero-passages");
    assert(zeroPassage.outcome.kind === "success");
    expect(JSON.parse(zeroPassage.outcome.valueJson)).toMatchObject({
        text: headingsOnly,
        indexedPassages: [],
    });

    // (c) Corrupt stored passage quotation (even with recomputed quotationHash) fails with capture_corrupt.
    const corruptFixture = await seedCapturedSources({
        text: "Authentic capture text verified by SHA-256.",
    });
    await corruptFixture.t.run(async (ctx) => {
        const passage = (
            await ctx.db.query("sourceSearchPassages").collect()
        ).find((row) => row.captureId === corruptFixture.captureId);
        assert(passage);
        const tampered = "Tampered quotation not matching this slice.";
        expect(tampered.length).toBe(passage.endOffset - passage.startOffset);
        await ctx.db.patch(passage._id, {
            quotation: tampered,
            quotationHash: sha256Hex(tampered),
        });
    });
    const corruptCaptureRef = documentaryReference({
        issuer: "capture",
        captureId: corruptFixture.captureId,
    });
    const corruptRead = await readContext(
        corruptFixture,
        corruptCaptureRef,
        "read-corrupt-index",
    );
    expect(corruptRead.outcome).toMatchObject({
        kind: "unavailable",
        code: "capture_corrupt",
    });
});

test("downstream consumers accept beginning reads for documentary checks, reference windows, and stated gaps", async () => {
    stubExaminer();
    const paragraphOne =
        "Acme exposes a read-only webhooks API without write permissions for external agents.";
    const paragraphTwo =
        "Enterprise agreements restrict automated bulk export of historical claim records.";
    const f = await seedCapturedSources({
        text: `## Webhooks\n\n${paragraphOne}\n\n## Data Rights\n\n${paragraphTwo}`,
    });
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    await clearCaptureIndex(f);

    const captureRef = documentaryReference({
        issuer: "capture",
        captureId: f.captureId,
    });
    const beginning = await readContext(f, captureRef, "read-downstream");
    assert(beginning.outcome.kind === "success");
    const parsed = JSON.parse(beginning.outcome.valueJson);
    expect(parsed.indexedPassages).toHaveLength(2);

    // (a) sourcesReadingReferenceWindow exposes all passageOrders from the beginning read.
    const window = await f.t.run(async (ctx) => {
        const prep = await ctx.db.get(f.preparationId);
        const mission = await ctx.db.get(f.missionId);
        assert(prep?.sourcesMission && mission);
        return sourcesReadingReferenceWindow(ctx, mission, prep.sourcesMission);
    });
    const beginningRef = window.references.find(
        (ref) => ref.readRequestId === beginning.requestId,
    );
    expect(beginningRef?.passageOrders).toEqual([0, 1]);

    // (b) Stated-gap completion accepts an indexed beginning read alone and records all page passages in coverageReadings.
    await f.t.run(async (ctx) => {
        const prep = await ctx.db.get(f.preparationId);
        assert(prep?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...prep.sourcesMission,
                coveragePolicy: {
                    preset: "balanced",
                    version: "sources_coverage_v1",
                },
            },
        });
    });
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "stated-gap-beginning",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const material = await f.t.run(async (ctx) => {
        const prep = await ctx.db.get(f.preparationId);
        assert(prep?.sourcesMission);
        const reads = new SourceReviewReads(ctx.db, f.runId);
        const prepared = await prepareSourcesMaterial(
            ctx,
            f.preparationId,
            {
                kind: "complete",
                needListRevision: prep.sourcesMission.needListRevision,
                needs: [
                    {
                        needId: "common-context",
                        gap: gapDeclaration("No pricing terms found."),
                        unperformed: [],
                        workRequestIds: [beginning.requestId],
                    },
                ],
            },
            reads,
            {
                type: "agent",
                missionId: f.missionId,
                invocationId: begun.invocationId,
            },
        );
        return prepared.material;
    });
    expect(material.needs[0]?.coverageReadings).toEqual([
        { sourceId: f.sourceId, captureId: f.captureId, passageOrder: 0 },
        { sourceId: f.sourceId, captureId: f.captureId, passageOrder: 1 },
    ]);

    // (c) Fallback read with indexedPassages: [] must NOT satisfy examinedNeed for a stated gap.
    const originalOutcome = await f.t.run(
        async (ctx) => (await ctx.db.get(beginning.requestId))?.outcome,
    );
    await f.t.run(async (ctx) => {
        const req = await ctx.db.get(beginning.requestId);
        assert(req?.outcome?.kind === "success");
        const fallbackValue = {
            ...JSON.parse(req.outcome.valueJson),
            indexedPassages: [],
        };
        await ctx.db.patch(beginning.requestId, {
            outcome: {
                kind: "success",
                valueJson: JSON.stringify(fallbackValue),
            },
        });
    });
    let fallbackGapError: unknown;
    try {
        await f.t.run(async (ctx) => {
            const prep = await ctx.db.get(f.preparationId);
            assert(prep?.sourcesMission);
            const reads = new SourceReviewReads(ctx.db, f.runId);
            const res = await prepareSourcesMaterial(
                ctx,
                f.preparationId,
                {
                    kind: "complete",
                    needListRevision: prep.sourcesMission.needListRevision,
                    needs: [
                        {
                            needId: "common-context",
                            gap: gapDeclaration("No pricing terms found."),
                            unperformed: [],
                            workRequestIds: [beginning.requestId],
                        },
                    ],
                },
                reads,
                {
                    type: "agent",
                    missionId: f.missionId,
                    invocationId: begun.invocationId,
                },
            );
            return res.material;
        });
    } catch (error) {
        fallbackGapError = error;
    }
    expect(fallbackGapError).toMatchObject({
        data: { code: "documentary_gap_not_examined" },
    });

    // Restore original indexedPassages and verify (d) request_documentary_check succeeds using beginning read.
    await f.t.run(async (ctx) => {
        assert(originalOutcome);
        await ctx.db.patch(beginning.requestId, { outcome: originalOutcome });
    });
    const checkId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "check-from-beginning-read",
        input: {
            kind: "request_documentary_check",
            needId: "common-context",
            sourceId: f.sourceId,
            proposition: "External agents lack write permissions on webhooks.",
            evidence: [{ readRequestId: beginning.requestId, passageOrder: 0 }],
        },
    });
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: checkId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
});

test("live focal read and persisted pre-Lot-A read_in_context records preserve backward compatibility", async () => {
    stubExaminer();
    const f = await seedCapturedSources();
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );

    // (a) Live focal read returns singular indexedPassage and remains citable.
    const seedRead = await f.t.run((ctx) => ctx.db.get(f.readRequestId));
    assert(seedRead?.outcome?.kind === "success");
    const passageRef = JSON.parse(seedRead.outcome.valueJson).passages[0]
        .reference;
    const focal = await readContext(f, passageRef, "read-focal-compat");
    assert(focal.outcome.kind === "success");
    const focalResult = JSON.parse(focal.outcome.valueJson);
    expect(focalResult.indexedPassage).toMatchObject({
        passageOrder: f.passage.order,
    });

    // (b) Persisted pre-Lot-A read_in_context rows (beginning without indexedPassages, and context with singular indexedPassage).
    const legacyBeginningId = await f.t.run(async (ctx) => {
        const focalRow = await ctx.db.get(focal.requestId);
        assert(focalRow?.outcome?.kind === "success");
        const { _id, _creationTime, ...rest } = focalRow;
        const legacyValue = JSON.parse(focalRow.outcome.valueJson);
        delete legacyValue.indexedPassage;
        delete legacyValue.indexedPassages;
        legacyValue.readKind = "beginning";
        return ctx.db.insert("agentOperationRequests", {
            ...rest,
            cause: "legacy-beginning-pre-lot-a",
            outcome: {
                kind: "success",
                valueJson: JSON.stringify(legacyValue),
            },
        });
    });

    // Reference window parses both pre-Lot-A and current records cleanly.
    const window = await f.t.run(async (ctx) => {
        const prep = await ctx.db.get(f.preparationId);
        const mission = await ctx.db.get(f.missionId);
        assert(prep?.sourcesMission && mission);
        return sourcesReadingReferenceWindow(ctx, mission, prep.sourcesMission);
    });
    expect(
        window.references.find((ref) => ref.readRequestId === focal.requestId)
            ?.passageOrders,
    ).toEqual([f.passage.order]);
    expect(
        window.references.find((ref) => ref.readRequestId === legacyBeginningId)
            ?.passageOrders,
    ).toEqual([]);

    // Legacy pre-Lot-A beginning row (no indexedPassage / no indexedPassages) refuses passageOrder: 0.
    const legacySubmitId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "qualify-from-legacy-beginning",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: f.sourceId,
                captureId: f.captureId,
                expectedTaskId: null,
                producer: { state: "not_established" },
                changes: [
                    {
                        contribution: {
                            needIds: ["common-context"],
                            statement: "Legacy beginning without index.",
                            attribution: "Issuer",
                            period: "undated",
                            modality: "reported",
                            kind: "context",
                            evidence: [
                                {
                                    readRequestId: legacyBeginningId,
                                    passageOrder: 0,
                                },
                            ],
                        },
                    },
                ],
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: legacySubmitId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "unavailable", code: "documentary_quote_invalid" });

    // Focal read with singular indexedPassage succeeds.
    const focalSubmitId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "qualify-from-focal-read",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: f.sourceId,
                captureId: f.captureId,
                expectedTaskId: null,
                producer: { state: "not_established" },
                changes: [
                    {
                        contribution: {
                            needIds: ["common-context"],
                            statement: "Focal context.",
                            attribution: "Issuer",
                            period: "undated",
                            modality: "reported",
                            kind: "context",
                            evidence: [
                                {
                                    readRequestId: focal.requestId,
                                    passageOrder:
                                        focalResult.indexedPassage.passageOrder,
                                },
                            ],
                        },
                    },
                ],
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: focalSubmitId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    expect(examiner).toHaveBeenCalledTimes(1);
});
