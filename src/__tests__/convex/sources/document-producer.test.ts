import { internal } from "@convex/_generated/api";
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

async function expectRefusedBeforeControl(
    f: Fixture,
    producer: Producer | undefined,
    code: string,
    path: string,
) {
    const before = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    const outcome = await submit(f, "refused", producer);
    expect(outcome).toMatchObject({
        code,
        issues: [expect.objectContaining({ path })],
    });
    expect(controlCalls()).toBe(0);
    expect(await qualifications(f)).toEqual([]);
    const after = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(after?.sourcesMission).toEqual(before?.sourcesMission);
}

test("a first qualification without a producer statement is refused before any control", async () => {
    const f = await producerFixture();
    await expectRefusedBeforeControl(
        f,
        undefined,
        "qualification_invalid",
        "producer",
    );
});

test("a producer passage from another capture is refused", async () => {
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
    await expectRefusedBeforeControl(
        f,
        stated(f, { evidence: { readRequestId, passageOrder: 0 } }),
        "qualification_invalid",
        "producer.evidence",
    );
});

test("a producer passage the selected read never returned is refused", async () => {
    const f = await producerFixture();
    await expectRefusedBeforeControl(
        f,
        stated(f, {
            evidence: { readRequestId: f.readRequestId, passageOrder: 99 },
        }),
        "documentary_quote_invalid",
        "producer.evidence.passageOrder",
    );
});

test.each([
    "Another Agency",
    "   ",
])("a producer name %j absent from the passage is refused", async (name) => {
    const f = await producerFixture();
    await expectRefusedBeforeControl(
        f,
        stated(f, { name }),
        "qualification_invalid",
        "producer.name",
    );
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
    if (!accepted)
        return expectRefusedBeforeControl(
            f,
            producer,
            "qualification_invalid",
            "producer.name",
        );
    expect((await submit(f, "first", producer)).kind).toBe("success");
});

test.each([
    "ftp://example-wire.com",
    "example wire",
])("the proposed website %j is refused", async (officialWebsite) => {
    const f = await producerFixture();
    await expectRefusedBeforeControl(
        f,
        stated(f, { officialWebsite }),
        "qualification_invalid",
        "producer.officialWebsite",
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
