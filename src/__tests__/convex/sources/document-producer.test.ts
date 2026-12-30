import { internal } from "@convex/_generated/api";
import { sourceCaptureScopeKey } from "@convex/domain/sourceRetrievalPolicy";
import type {
    documentProducerSelectionValidator,
    qualificationSubmissionInput,
} from "@convex/domain/sourcesContracts";
import type { Infer } from "convex/values";
import { assert, expect, test, vi } from "vitest";
import {
    documentaryControlFixture,
    mockControlReply,
    revisionReader,
} from "@/__tests__/setup/documentary-control";
import {
    cloneFixtureCapture,
    dispatchSourcesOperation,
    recordDocumentaryRead,
} from "@/__tests__/setup/sources-mission";

const PASSAGE =
    "EXAMPLE CITY (Example   Wire) - Example Co described workflow software for teams.";

type Fixture = Awaited<ReturnType<typeof documentaryControlFixture>>;
type Producer = Infer<typeof documentProducerSelectionValidator>;
type Submission = Infer<typeof qualificationSubmissionInput>;

async function producerFixture(passage = PASSAGE) {
    const f = await documentaryControlFixture("context", passage);
    mockControlReply("context_only");
    return f;
}

function stated(
    f: Fixture,
    overrides: Partial<Extract<Producer, { state: "stated" }>> = {},
): Producer {
    return {
        state: "stated",
        name: "example wire",
        nature: "news_organization",
        officialWebsite: "HTTPS://WWW.Example-Wire.com:443/about#top",
        evidence: {
            readRequestId: f.readRequestId,
            passageOrder: f.passage.order,
        },
        ...overrides,
    };
}

async function submit(
    f: Fixture,
    cause: string,
    producer?: Producer,
    change: Partial<Pick<Submission, "expectedTaskId" | "changes">> = {},
) {
    const { producer: _default, ...base } = f.input;
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause,
            input: { ...base, ...change, ...(producer ? { producer } : {}) },
        },
    );
    return dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
}

async function qualifications(f: Fixture) {
    const tasks = await f.t.run((ctx) =>
        ctx.db.query("aiTaskResults").collect(),
    );
    return tasks.flatMap((task) =>
        task.output.kind === "documentary_qualification"
            ? [{ id: task._id, output: task.output }]
            : [],
    );
}

/** A correction of the only recorded contribution that changes nothing in it. */
async function unchangedCorrection(f: Fixture) {
    const [task] = await qualifications(f);
    assert(task);
    const [contribution] = task.output.contributions;
    const [change] = f.input.changes;
    assert(contribution && change);
    return {
        expectedTaskId: task.id,
        changes: [
            {
                contributionId: contribution.id,
                expectedVersion: contribution.version,
                contribution: change.contribution,
            },
        ],
    };
}

const controlCalls = () => vi.mocked(fetch).mock.calls.length;

test("a stated producer is saved with the exact passage and a normalized unverified website", async () => {
    const f = await producerFixture();
    expect((await submit(f, "first", stated(f))).kind).toBe("success");
    const [task] = await qualifications(f);
    expect(task?.output.producer).toEqual({
        state: "stated",
        name: "example wire",
        nature: "news_organization",
        officialWebsite: "https://www.example-wire.com/about#top",
        evidence: {
            captureId: f.captureId,
            passageOrder: f.passage.order,
            quotation: PASSAGE,
        },
    });
});

/** The contributions are controlled once and kept; only the producer statement is left out, with its reason. */
async function expectContributionsKept(
    f: Fixture,
    producer: Producer,
    path: string,
    saved: object = { state: "not_established" },
) {
    const outcome = await submit(f, "unsupported-producer", producer);
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const receipt = JSON.parse(outcome.valueJson);
    expect(receipt.producerIssue).toMatchObject({ path });
    expect(receipt.effectiveContributions).toEqual([
        expect.objectContaining({ permittedUse: "context_only" }),
    ]);
    expect(controlCalls()).toBe(1);
    const [task, ...others] = await qualifications(f);
    expect(others).toEqual([]);
    expect(task?.output.contributions).toHaveLength(1);
    expect(task?.output.producer).toMatchObject(saved);
    return receipt.producerIssue.expected as string;
}

test("a first qualification without a producer statement is refused before any control", async () => {
    const f = await producerFixture();
    const before = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(await submit(f, "refused")).toMatchObject({
        code: "qualification_invalid",
        issues: [expect.objectContaining({ path: "producer" })],
    });
    expect(controlCalls()).toBe(0);
    expect(await qualifications(f)).toEqual([]);
    const after = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(after?.sourcesMission).toEqual(before?.sourcesMission);
});

test("a producer passage from another capture is left out without holding back the contributions", async () => {
    const f = await producerFixture();
    const readRequestId = await f.t.run(async (ctx) => {
        const other = await cloneFixtureCapture(ctx, f, "other-document");
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                captureIds: [f.captureId, other.captureId],
            },
        });
        return recordDocumentaryRead(ctx, {
            runId: f.runId,
            missionId: f.missionId,
            captureId: other.captureId,
            evidence: [{ passageOrder: 0, quotation: PASSAGE }],
        });
    });
    await expectContributionsKept(
        f,
        stated(f, { evidence: { readRequestId, passageOrder: 0 } }),
        "producer.evidence",
    );
});

test("a producer passage the selected read never returned is left out without holding back the contributions", async () => {
    const f = await producerFixture();
    await expectContributionsKept(
        f,
        stated(f, {
            evidence: { readRequestId: f.readRequestId, passageOrder: 99 },
        }),
        "producer.evidence.passageOrder",
    );
});

test.each([
    "Another Agency",
    "   ",
])("a producer name %j absent from the passage is left out without holding back the contributions", async (name) => {
    const f = await producerFixture();
    await expectContributionsKept(f, stated(f, { name }), "producer.name");
});

test.each([
    { name: "AP", passage: "Teams in Japan use it.", accepted: false },
    { name: "AP", passage: "APNews described it.", accepted: false },
    { name: "AP", passage: "Model AP2 was described.", accepted: false },
    { name: "Caf", passage: "Cafe\u0301 described it.", accepted: false },
    { name: "AP", passage: "EXAMPLE CITY (AP) \u2014 it.", accepted: true },
    { name: "AP", passage: "It was AP's account.", accepted: true },
    { name: "AP", passage: "Japan teams use it (AP).", accepted: true },
    { name: "Cafe\u0301 Wire", passage: "Caf\u00e9 Wire.", accepted: true },
    { name: "Example (Wire)", passage: "By Example (Wire).", accepted: true },
    {
        name: "\u65b0\u83ef\u793e",
        passage: "\u636e\u65b0\u83ef\u793e\u62a5\u9053",
        accepted: true,
    },
])("the name $name in $passage is accepted as a whole word: $accepted", async ({
    name,
    passage,
    accepted,
}) => {
    // The seeded read searches for "workflow", so every passage carries it.
    const f = await producerFixture(`${passage} A workflow.`);
    const producer = stated(f, { name });
    if (!accepted) {
        await expectContributionsKept(f, producer, "producer.name");
        return;
    }
    expect((await submit(f, "first", producer)).kind).toBe("success");
});

test.each([
    "ftp://example-wire.com",
    "example wire",
])("the proposed website %j is dropped and the rest of the producer is saved", async (officialWebsite) => {
    const f = await producerFixture();
    await expectContributionsKept(
        f,
        stated(f, { officialWebsite }),
        "producer.officialWebsite",
        { state: "stated", name: "example wire", officialWebsite: null },
    );
});

// It only selects among sites already listed for the name: an odd address matches none.
test("any web address is kept as the proposal, in parsed form", async () => {
    const f = await producerFixture();
    await submit(
        f,
        "first",
        stated(f, { officialWebsite: "HTTP://LocalHost:8443/About" }),
    );
    const [task] = await qualifications(f);
    expect(task?.output.producer).toMatchObject({
        officialWebsite: "http://localhost:8443/About",
    });
});

test("an unestablished producer is saved as such", async () => {
    const f = await producerFixture();
    await submit(f, "first", { state: "not_established" });
    const [task] = await qualifications(f);
    expect(task?.output.producer).toEqual({ state: "not_established" });
});

test("a correction that omits the producer keeps the recorded statement", async () => {
    const f = await producerFixture();
    await submit(f, "first", stated(f));
    const correction = await unchangedCorrection(f);
    const [change] = correction.changes;
    assert(change);
    const outcome = await submit(f, "correction", undefined, {
        ...correction,
        changes: [
            {
                ...change,
                contribution: {
                    ...change.contribution,
                    statement: "Workflow software is described for teams.",
                },
            },
        ],
    });
    expect(outcome.kind).toBe("success");
    const [first, second] = await qualifications(f);
    expect(second?.output.version).toBe(2);
    expect(second?.output.producer).toEqual(first?.output.producer);
});

test("the reason names the passages of the same reading that write the producer, or says there is none", async () => {
    const f = await producerFixture();
    const readRequestId = await f.t.run((ctx) =>
        recordDocumentaryRead(ctx, {
            runId: f.runId,
            missionId: f.missionId,
            captureId: f.captureId,
            evidence: [
                { passageOrder: 3, quotation: "Teams use the software." },
                { passageOrder: f.passage.order, quotation: PASSAGE },
            ],
        }),
    );
    const wrong = { readRequestId, passageOrder: 3 };
    expect(
        await expectContributionsKept(
            f,
            stated(f, { evidence: wrong }),
            "producer.name",
        ),
    ).toContain(`write it: ${f.passage.order}.`);

    const g = await producerFixture();
    expect(
        await expectContributionsKept(
            g,
            stated(g, { name: "Another Agency" }),
            "producer.name",
        ),
    ).toContain("No passage of that reading writes it");
});

test("a receipt rebuilt after an interruption gives the same producer reason", async () => {
    const f = await producerFixture();
    const outcome = await submit(
        f,
        "first",
        stated(f, { name: "Another Agency" }),
    );
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const request = await f.t.run(async (ctx) =>
        (await ctx.db.query("agentOperationRequests").collect()).find(
            ({ input }) => input.kind === "submit_documentary_qualification",
        ),
    );
    assert(request);
    const rebuilt = await f.t.mutation(
        internal.sourcesMission.recoverScheduledControl,
        { requestId: request._id, expectedGeneration: 4 },
    );
    assert(rebuilt?.kind === "success", JSON.stringify(rebuilt));
    expect(JSON.parse(rebuilt.valueJson)).toEqual(
        JSON.parse(outcome.valueJson),
    );
    expect(JSON.parse(rebuilt.valueJson)).toHaveProperty("producerIssue");
    expect(controlCalls()).toBe(1);
});

test("a correction with an unsupported producer keeps the recorded one", async () => {
    const f = await producerFixture();
    await submit(f, "first", stated(f));
    const outcome = await submit(
        f,
        "unsupported-correction",
        stated(f, { name: "Another Agency" }),
        await unchangedCorrection(f),
    );
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson).producerIssue).toMatchObject({
        path: "producer.name",
    });
    expect(controlCalls()).toBe(1);
    const saved = await qualifications(f);
    expect(saved.at(-1)?.output.producer).toMatchObject({
        state: "stated",
        name: "example wire",
    });
});

test("a supported or unestablished producer returns no producer issue", async () => {
    for (const statement of [
        stated,
        () => ({ state: "not_established" as const }),
    ]) {
        const f = await producerFixture();
        const outcome = await submit(f, "first", statement(f));
        assert(outcome.kind === "success");
        expect(JSON.parse(outcome.valueJson)).not.toHaveProperty(
            "producerIssue",
        );
    }
});

test("a producer-only correction saves a new version without a second control", async () => {
    const f = await producerFixture();
    await submit(f, "first", { state: "not_established" });
    expect(controlCalls()).toBe(1);
    const outcome = await submit(
        f,
        "producer-only",
        stated(f, { officialWebsite: null }),
        await unchangedCorrection(f),
    );
    expect(outcome.kind).toBe("success");
    expect(controlCalls()).toBe(1);
    const [first, second] = await qualifications(f);
    expect(second?.output).toMatchObject({
        version: 2,
        previousTaskId: first?.id,
        controlTaskId: first?.output.controlTaskId,
        producer: {
            state: "stated",
            name: "example wire",
            officialWebsite: null,
        },
    });
});

test("a qualification stored without a producer still reads and needs one at its next submission", async () => {
    const f = await producerFixture();
    await submit(f, "first", { state: "not_established" });
    const [task] = await qualifications(f);
    assert(task);
    const { producer: _producer, ...legacy } = task.output;
    await f.t.run((ctx) => ctx.db.patch(task.id, { output: legacy }));
    const reader = await revisionReader(f);
    expect(reader.contributions).toHaveLength(1);
    expect(
        await submit(f, "correction", undefined, await unchangedCorrection(f)),
    ).toMatchObject({
        code: "qualification_invalid",
        issues: [expect.objectContaining({ path: "producer" })],
    });
});

test("joint filers in one name field are accepted when the passage names all of them", async () => {
    const f = await producerFixture(
        "ALPHA INC. and BETA, INC. filed this joint motion. A workflow.",
    );
    expect(
        (
            await submit(
                f,
                "joint",
                stated(f, {
                    name: "ALPHA INC.; BETA, INC.",
                    nature: "other_organization",
                }),
            )
        ).kind,
    ).toBe("success");
    const [task] = await qualifications(f);
    expect(task?.output.producer).toMatchObject({
        state: "stated",
        name: "ALPHA INC.; BETA, INC.",
    });
});

test("a joint producer statement is left out unless its passage names every filer", async () => {
    const f = await producerFixture(
        "ALPHA INC. filed this joint motion. A workflow.",
    );
    const reason = await expectContributionsKept(
        f,
        stated(f, { name: "ALPHA INC.; BETA, INC." }),
        "producer.name",
    );
    expect(reason).toContain("does not write BETA, INC.");
    expect(reason).not.toContain("ALPHA INC.");
});

test("a person named as the producer is saved as an individual", async () => {
    const f = await producerFixture("Signed by Jane Roe. A workflow.");
    expect(
        (
            await submit(
                f,
                "first",
                stated(f, {
                    name: "Jane Roe",
                    nature: "individual",
                    officialWebsite: null,
                }),
            )
        ).kind,
    ).toBe("success");
    const [task] = await qualifications(f);
    expect(task?.output.producer).toMatchObject({
        state: "stated",
        name: "Jane Roe",
        nature: "individual",
    });
});

async function indexedPassages(f: Fixture) {
    return f.t.run((ctx) =>
        ctx.db
            .query("sourceSearchPassages")
            .withIndex("by_scope_capture_order", (q) =>
                q
                    .eq("scopeKey", sourceCaptureScopeKey(f.runId))
                    .eq("captureId", f.captureId),
            )
            .collect(),
    );
}

test("a court heading kept only in headingPath establishes the court as producer", async () => {
    const f = await producerFixture(
        "# United States Court of Appeals For the Seventh Circuit\n\nOpinion on workflow licensing.",
    );
    const outcome = await submit(
        f,
        "court-heading",
        stated(f, {
            name: "United States Court of Appeals For the Seventh Circuit",
            nature: "public_body",
            officialWebsite: null,
        }),
    );
    expect(outcome.kind).toBe("success");
    const [task] = await qualifications(f);
    expect(task?.output.producer).toMatchObject({
        state: "stated",
        name: "United States Court of Appeals For the Seventh Circuit",
    });
});

test("joint parties written across passages with markdown marks and an optional comma are accepted", async () => {
    const f = await producerFixture(
        [
            "JOINT STIPULATION",
            "",
            "Plaintiff Tractable, Inc. joins this stipulation. A workflow.",
            "",
            "*Counsel for Plaintiff CCC Intelligent*",
            "*Solutions Inc.*",
            "",
            "Both parties submit. Another workflow.",
        ].join("\n"),
    );
    const passages = await indexedPassages(f);
    const tractable = passages.find((p) => p.quotation.includes("Tractable"));
    const ccc = passages.find((p) => p.quotation.includes("Solutions Inc"));
    assert(tractable && ccc);
    const readRequestId = await f.t.run((ctx) =>
        recordDocumentaryRead(ctx, {
            runId: f.runId,
            missionId: f.missionId,
            captureId: f.captureId,
            evidence: [
                {
                    passageOrder: tractable.order,
                    quotation: tractable.quotation,
                },
                { passageOrder: ccc.order, quotation: ccc.quotation },
            ],
        }),
    );
    const outcome = await submit(
        f,
        "joint-across-passages",
        stated(f, {
            name: "CCC Intelligent Solutions Inc.; Tractable Inc.",
            nature: "other_organization",
            officialWebsite: null,
            evidence: { readRequestId, passageOrder: tractable.order },
        }),
    );
    expect(outcome.kind).toBe("success");
    const [task] = await qualifications(f);
    expect(task?.output.producer).toMatchObject({
        state: "stated",
        name: "CCC Intelligent Solutions Inc.; Tractable Inc.",
    });
});

test("a single name absent from the selected passage is refused even when the opening writes it", async () => {
    const f = await producerFixture();
    const readRequestId = await f.t.run((ctx) =>
        recordDocumentaryRead(ctx, {
            runId: f.runId,
            missionId: f.missionId,
            captureId: f.captureId,
            evidence: [
                {
                    passageOrder: 3,
                    quotation: "Teams use the software. A workflow.",
                },
                { passageOrder: f.passage.order, quotation: PASSAGE },
            ],
        }),
    );
    const reason = await expectContributionsKept(
        f,
        stated(f, { evidence: { readRequestId, passageOrder: 3 } }),
        "producer.name",
    );
    expect(reason).toContain(
        "The selected passage does not write example wire.",
    );
    expect(reason).toContain(`write it: ${f.passage.order}.`);
});

test("a comma that is not before a legal form still separates different names", async () => {
    const f = await producerFixture("Alpha, Beta said it. A workflow.");
    await expectContributionsKept(
        f,
        stated(f, { name: "Alpha Beta" }),
        "producer.name",
    );
});

test("a refusal that finds no name in the reading directs the agent to opening or closing passages", async () => {
    const f = await producerFixture();
    const reason = await expectContributionsKept(
        f,
        stated(f, { name: "Another Agency" }),
        "producer.name",
    );
    expect(reason).toContain(
        "The selected passage does not write Another Agency.",
    );
    expect(reason).toContain("No passage of that reading writes it.");
    expect(reason).toContain(
        "Read this document's opening or closing passages",
    );
    expect(reason).toContain("the producer stays not established");
    expect(reason).not.toContain("nothing more is needed");
});
