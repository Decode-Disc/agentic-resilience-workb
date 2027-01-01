import type { Id } from "@convex/_generated/dataModel";
import { reconstructQualification } from "@convex/domain/sources";
import type {
    DocumentaryContribution,
    documentaryQualificationOutput,
    documentProducerSelectionValidator,
    materializedQualificationInput,
    SourcesPreparation,
} from "@convex/domain/sourcesContracts";
import { MAX_VALIDATION_FEEDBACK_ISSUES } from "@convex/resourcePolicy";
import type { Infer } from "convex/values";
import { ConvexError } from "convex/values";
import { assert, expect, test } from "vitest";
import { documentaryControlFixture } from "@/__tests__/setup/documentary-control";

type MaterializedInput = Infer<typeof materializedQualificationInput>;
type MaterializedChange = MaterializedInput["changes"][number];
type PreviousQualification = Infer<typeof documentaryQualificationOutput>;
type Producer = Infer<
    (typeof documentaryQualificationOutput)["fields"]["producer"]
>;
type ProducerSelection = Infer<typeof documentProducerSelectionValidator>;

const SECONDARY_CAPTURE =
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Id<"sourceCaptures">;
const CONTROL_TASK = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Id<"aiTaskResults">;
const STATED_PRODUCER: Producer = {
    state: "stated",
    name: "example wire",
    nature: "news_organization",
    officialWebsite: null,
    evidence: {
        captureId: "cccccccccccccccccccccccccccccccc" as Id<"sourceCaptures">,
        passageOrder: 0,
        quotation: "Example Wire reported it.",
    },
};
const STATED_SELECTION: ProducerSelection = {
    state: "stated",
    name: "example wire",
    nature: "news_organization",
    officialWebsite: null,
    evidence: {
        readRequestId:
            "dddddddddddddddddddddddddddddddd" as Id<"agentOperationRequests">,
        passageOrder: 0,
    },
};

async function fixture() {
    const f = await documentaryControlFixture("context");
    const data = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        return preparation.sourcesMission as SourcesPreparation;
    });
    return { ...f, data };
}

function id(seed: string) {
    return seed.repeat(Math.ceil(64 / seed.length)).slice(0, 64);
}

function contribution(
    contributionId: string,
    statement: string,
    evidence: DocumentaryContribution["evidence"],
    version = 1,
): DocumentaryContribution {
    return {
        id: contributionId,
        version,
        needIds: ["common-context"],
        statement,
        period: "undated",
        modality: "description",
        attribution: "Publisher",
        kind: "context",
        evidence,
    };
}

function previous(
    f: Awaited<ReturnType<typeof fixture>>,
    contributions: DocumentaryContribution[],
    producer?: Producer,
): PreviousQualification {
    return {
        kind: "documentary_qualification",
        preparationId: f.preparationId,
        captureId: f.captureId,
        contentHash: "fixture-content-hash",
        version: 1,
        contributions,
        controlTaskId: CONTROL_TASK,
        ...(producer !== undefined ? { producer } : {}),
    };
}

function change(
    f: Awaited<ReturnType<typeof fixture>>,
    statement: string,
    orders: number[],
    extra: Partial<Omit<MaterializedChange, "contribution">> & {
        distinctFromExisting?: boolean;
    } = {},
): MaterializedChange {
    return {
        ...extra,
        contribution: {
            needIds: ["common-context"],
            statement,
            period: "undated",
            modality: "description",
            attribution: "Publisher",
            kind: "context",
            evidence: orders.map((passageOrder) => ({
                captureId: f.captureId,
                passageOrder,
                quotation: f.passage.quotation,
            })),
        },
    };
}

function submit(
    f: Awaited<ReturnType<typeof fixture>>,
    changes: MaterializedChange[],
    prior: PreviousQualification | null,
    producer?: ProducerSelection,
    requestKey = "qualification-overlap-test",
) {
    return reconstructQualification(
        {
            sourceId: f.sourceId,
            captureId: f.captureId,
            expectedTaskId: null,
            changes,
            ...(producer !== undefined ? { producer } : {}),
        },
        prior,
        f.data,
        requestKey,
    );
}

async function refusal(run: () => unknown) {
    try {
        run();
    } catch (error) {
        assert(error instanceof ConvexError, String(error));
        const data = error.data as {
            code: string;
            issues?: { path: string; expected: string }[];
        };
        expect(data.code).toBe("qualification_overlap_refused");
        return data.issues ?? [];
    }
    throw new Error("Expected a qualification_overlap_refused ConvexError");
}

function expectSingleChangeIssue(
    issues: { path: string; expected: string }[],
    existingId: string,
) {
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("changes[0]");
    expect(issues[0]?.expected).toContain(existingId);
}

test("Rule A refuses a stated producer re-sent with only anonymous additions on non-overlapping passages", async () => {
    const f = await fixture();
    const firstId = id("a".repeat(8));
    const prior = previous(
        f,
        [
            contribution(firstId, "First recorded statement.", [
                {
                    captureId: f.captureId,
                    passageOrder: 10,
                    quotation: f.passage.quotation,
                },
            ]),
            contribution(id("b".repeat(8)), "Second recorded statement.", [
                {
                    captureId: f.captureId,
                    passageOrder: 11,
                    quotation: f.passage.quotation,
                },
            ]),
        ],
        STATED_PRODUCER,
    );
    const issues = await refusal(() =>
        submit(
            f,
            [change(f, "A new non-overlapping fact.", [90])],
            prior,
            STATED_SELECTION,
        ),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("producer");
    expect(issues[0]?.expected).toContain("2 recorded contributions");
    expect(issues[0]?.expected).toContain(firstId);
    expect(issues[0]?.expected).toContain("(+1 more)");
    expect(issues[0]?.expected).toContain(
        "activeWork.contributionObservations",
    );
    expect(issues[0]?.expected).toContain("omit producer");
    expect(issues[0]?.expected).toContain("contributionId");
});

test("Rule A with overlapping passages returns both producer and changes[0] issues in one refusal", async () => {
    const f = await fixture();
    const prior = previous(
        f,
        [
            contribution(id("a".repeat(8)), "First recorded statement.", [
                {
                    captureId: f.captureId,
                    passageOrder: 10,
                    quotation: f.passage.quotation,
                },
            ]),
        ],
        STATED_PRODUCER,
    );
    const issues = await refusal(() =>
        submit(
            f,
            [change(f, "Another fact on the same passage.", [10])],
            prior,
            STATED_SELECTION,
        ),
    );
    expect(issues.map((issue) => issue.path)).toEqual([
        "producer",
        "changes[0]",
    ]);
});

test("Rule A allows upgrading an unestablished or absent producer to stated", async () => {
    const f = await fixture();
    const prior = previous(
        f,
        [
            contribution(id("a".repeat(8)), "First recorded statement.", [
                {
                    captureId: f.captureId,
                    passageOrder: 10,
                    quotation: f.passage.quotation,
                },
            ]),
        ],
        { state: "not_established" },
    );
    const added = change(f, "A new distinct fact.", [90]);
    expect(submit(f, [added], prior, STATED_SELECTION)).toHaveLength(2);
    const { producer: _producer, ...legacy } = prior;
    expect(submit(f, [added], legacy, STATED_SELECTION)).toHaveLength(2);
});

test("Rule A refuses re-sending an unestablished producer", async () => {
    const f = await fixture();
    const prior = previous(
        f,
        [
            contribution(id("a".repeat(8)), "First recorded statement.", [
                {
                    captureId: f.captureId,
                    passageOrder: 10,
                    quotation: f.passage.quotation,
                },
            ]),
        ],
        { state: "not_established" },
    );
    const issues = await refusal(() =>
        submit(f, [change(f, "A new distinct fact.", [90])], prior, {
            state: "not_established",
        }),
    );
    expect(issues.map((issue) => issue.path)).toEqual(["producer"]);
});

test("Rule A allows a producer on a correction naming an existing contribution", async () => {
    const f = await fixture();
    const existingId = id("a".repeat(8));
    const prior = previous(
        f,
        [
            contribution(existingId, "First recorded statement.", [
                {
                    captureId: f.captureId,
                    passageOrder: 10,
                    quotation: f.passage.quotation,
                },
            ]),
        ],
        STATED_PRODUCER,
    );
    const corrected = change(f, "A corrected statement.", [10], {
        contributionId: existingId,
        expectedVersion: 1,
    });
    const result = submit(f, [corrected], prior, STATED_SELECTION);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
        id: existingId,
        version: 2,
        statement: "A corrected statement.",
    });
});

test("Normalized statement duplicate is refused even with distinctFromExisting true", async () => {
    const f = await fixture();
    const existingId = id("a".repeat(8));
    const prior = previous(f, [
        contribution(
            existingId,
            "The platform reports annual recurring revenue growth.",
            [
                {
                    captureId: f.captureId,
                    passageOrder: 10,
                    quotation: f.passage.quotation,
                },
            ],
        ),
    ]);
    const issues = await refusal(() =>
        submit(
            f,
            [
                change(
                    f,
                    "  THE PLATFORM   reports annual recurring revenue growth. ",
                    [90],
                    { distinctFromExisting: true },
                ),
            ],
            prior,
        ),
    );
    expectSingleChangeIssue(issues, existingId);
    expect(issues[0]?.expected).toContain("same statement is already recorded");
    expect(issues[0]?.expected).toContain(
        "Nothing from this submission was recorded",
    );
    expect(issues[0]?.expected).toContain("contributionId");
    expect(issues[0]?.expected).not.toContain("distinctFromExisting");
});

test("Rule B formats a passage overlap with full id, statement preview, passages and skip guidance", async () => {
    const f = await fixture();
    const existingId = id("a".repeat(8));
    const statement = `${"A precise account of the reported workflow capability. ".repeat(3)}Final words.`;
    const prior = previous(f, [
        contribution(existingId, statement, [
            {
                captureId: f.captureId,
                passageOrder: 66,
                quotation: f.passage.quotation,
            },
            {
                captureId: f.captureId,
                passageOrder: 67,
                quotation: f.passage.quotation,
            },
        ]),
    ]);
    const issues = await refusal(() =>
        submit(
            f,
            [
                change(f, "A different fact about the platform.", [66, 67], {
                    distinctFromExisting: false,
                }),
            ],
            prior,
        ),
    );
    expectSingleChangeIssue(issues, existingId);
    expect(issues[0]?.expected).toContain(statement.slice(0, 40));
    expect(issues[0]?.expected).toContain("...");
    expect(issues[0]?.expected).toContain("66, 67");
    expect(issues[0]?.expected).toContain("Nothing was recorded");
    expect(issues[0]?.expected).toContain("Skip");
    expect(issues[0]?.expected).toContain("contributionId");
    expect(issues[0]?.expected).toContain("distinctFromExisting: true");
});

test("Rule B keeps every expected string under 400 characters and caps issues in a worst-case overlap", async () => {
    const f = await fixture();
    const orders = Array.from({ length: 8 }, (_, index) => 10 + index);
    const evidence = orders.map((passageOrder) => ({
        captureId: f.captureId,
        passageOrder,
        quotation: f.passage.quotation,
    }));
    const prior = previous(
        f,
        Array.from({ length: 5 }, (_, index) =>
            contribution(
                id(`${String.fromCharCode(97 + index).repeat(8)}`),
                `${"Detailed workflow statement ".repeat(5)}Group ${index}.`,
                evidence,
            ),
        ),
    );
    const issues = await refusal(() =>
        submit(
            f,
            Array.from({ length: 30 }, (_, index) =>
                change(
                    f,
                    `Separate distinct fact ${index} on the cited material.`,
                    orders,
                ),
            ),
            prior,
        ),
    );
    expect(issues).toHaveLength(MAX_VALIDATION_FEEDBACK_ISSUES);
    const longest = Math.max(...issues.map((issue) => issue.expected.length));
    expect(longest).toBeLessThanOrEqual(400);
    expect(longest).toBeGreaterThan(0);
});

test("Capture scoping ignores a passage order shared only on another capture", async () => {
    const f = await fixture();
    const prior = previous(f, [
        contribution(id("a".repeat(8)), "Statement from another capture.", [
            {
                captureId: SECONDARY_CAPTURE,
                passageOrder: 66,
                quotation: f.passage.quotation,
            },
        ]),
    ]);
    const result = submit(
        f,
        [change(f, "A new fact on the primary capture.", [66])],
        prior,
    );
    expect(result).toHaveLength(2);
});

test("Capture scoping notes a secondary capture when one of the shared pairs is on it", async () => {
    const f = await fixture();
    const prior = previous(f, [
        contribution(id("a".repeat(8)), "Statement across both captures.", [
            {
                captureId: f.captureId,
                passageOrder: 66,
                quotation: f.passage.quotation,
            },
            {
                captureId: SECONDARY_CAPTURE,
                passageOrder: 80,
                quotation: f.passage.quotation,
            },
        ]),
    ]);
    const addition = change(f, "A new fact spanning both captures.", [66]);
    addition.contribution.evidence.push({
        captureId: SECONDARY_CAPTURE,
        passageOrder: 80,
        quotation: f.passage.quotation,
    });
    const issues = await refusal(() => submit(f, [addition], prior));
    expect(issues[0]?.expected).toContain("on a secondary capture");
});

test("Same turn allows two anonymous additions citing the same passage pair", async () => {
    const f = await fixture();
    const result = submit(
        f,
        [
            change(f, "Same-turn first fact.", [10, 11]),
            change(f, "Same-turn second fact on the same passages.", [10, 11], {
                distinctFromExisting: false,
            }),
        ],
        null,
        undefined,
        "same-turn-key",
    );
    expect(result).toHaveLength(2);
});

test("Later turn keeps an explicitly distinct statement on a cited passage and replaces a correction without storing the flag", async () => {
    const f = await fixture();
    const existingId = id("a".repeat(8));
    const prior = previous(f, [
        contribution(existingId, "The original recorded statement.", [
            {
                captureId: f.captureId,
                passageOrder: 10,
                quotation: f.passage.quotation,
            },
            {
                captureId: f.captureId,
                passageOrder: 11,
                quotation: f.passage.quotation,
            },
        ]),
    ]);
    const result = submit(
        f,
        [
            change(
                f,
                "A genuinely different fact on the same passage.",
                [10, 11],
                {
                    distinctFromExisting: true,
                },
            ),
            change(f, "The corrected original recorded statement.", [10, 11], {
                contributionId: existingId,
                expectedVersion: 1,
                distinctFromExisting: false,
            }),
        ],
        prior,
        undefined,
        "later-turn-key",
    );
    expect(result).toHaveLength(2);
    expect(result.find((item) => item.id === existingId)).toMatchObject({
        version: 2,
        statement: "The corrected original recorded statement.",
    });
    for (const item of result)
        expect(item).not.toHaveProperty("distinctFromExisting");
});
