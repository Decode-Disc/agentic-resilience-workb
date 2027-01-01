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

function expectBoundedFeedbackIssues(
    issues: { path: string; expected: string }[],
) {
    expect(issues).toHaveLength(MAX_VALIDATION_FEEDBACK_ISSUES);
    const longest = Math.max(...issues.map((issue) => issue.expected.length));
    expect(longest).toBeLessThanOrEqual(400);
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

test("Rule A omits producer on follow-up additions when the prior producer was stated", async () => {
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
        ],
        STATED_PRODUCER,
    );
    const result = submit(
        f,
        [change(f, "A new distinct fact on a new passage.", [90])],
        prior,
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ id: firstId, version: 1 });
});

test("A stated-producer submission with a correction still refuses a verbatim duplicate of a later prior contribution", async () => {
    const f = await fixture();
    const aId = id("a".repeat(8));
    const bId = id("b".repeat(8));
    const bStatement = "The second recorded statement about workflow pricing.";
    const prior = previous(
        f,
        [
            contribution(aId, "The first recorded statement.", [
                {
                    captureId: f.captureId,
                    passageOrder: 10,
                    quotation: f.passage.quotation,
                },
            ]),
            contribution(bId, bStatement, [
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
            [
                change(f, "A corrected first recorded statement.", [10], {
                    contributionId: aId,
                    expectedVersion: 1,
                }),
                change(f, bStatement, [91]),
                change(f, "A new fact on another passage.", [92]),
            ],
            prior,
            STATED_SELECTION,
        ),
    );
    expect(issues.map((issue) => issue.path)).toEqual(["changes[1]"]);
    expect(issues[0]?.expected).toContain(bId);
    expect(issues[0]?.expected).toContain("same statement is already recorded");
    expect(issues[0]?.expected).not.toContain("distinctFromExisting");
});

test("A verbatim duplicate on the same cited passage produces only the duplicate issue", async () => {
    const f = await fixture();
    const existingId = id("a".repeat(8));
    const statement = "The recorded statement about annual recurring revenue.";
    const prior = previous(f, [
        contribution(existingId, statement, [
            {
                captureId: f.captureId,
                passageOrder: 10,
                quotation: f.passage.quotation,
            },
        ]),
    ]);
    const issues = await refusal(() =>
        submit(f, [change(f, statement, [10])], prior),
    );
    expectSingleChangeIssue(issues, existingId);
    expect(issues[0]?.expected).toContain("same statement is already recorded");
    expect(issues[0]?.expected).not.toContain("distinctFromExisting");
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
    expect(issues[0]?.expected).toContain("passage(s) 66, 67 by ");
    expect(issues[0]?.expected).not.toContain("secondary capture");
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
    expectBoundedFeedbackIssues(issues);
});

test("Two anonymous facts on a passage unseen in the prior qualification are both recorded", async () => {
    const f = await fixture();
    const prior = previous(f, [
        contribution(id("a".repeat(8)), "First recorded statement.", [
            {
                captureId: f.captureId,
                passageOrder: 10,
                quotation: f.passage.quotation,
            },
        ]),
    ]);
    const result = submit(
        f,
        [
            change(f, "First new fact on passage 90.", [90]),
            change(f, "Second new fact on passage 90.", [90]),
        ],
        prior,
    );
    expect(result).toHaveLength(3);
});

test("Worst-case six-digit passages, secondary captures and full ids still keep every expected string under 400 characters", async () => {
    const f = await fixture();
    const primaryOrders = [123456, 123457];
    const secondaryOrders = [234567, 234568, 234569, 234570, 234571, 234572];
    const longStatement = `${"Detailed workflow capability statement ".repeat(6)}Concluding clause.`;
    const evidence = [
        ...primaryOrders.map((passageOrder) => ({
            captureId: f.captureId,
            passageOrder,
            quotation: f.passage.quotation,
        })),
        ...secondaryOrders.map((passageOrder) => ({
            captureId: SECONDARY_CAPTURE,
            passageOrder,
            quotation: f.passage.quotation,
        })),
    ];
    const prior = previous(
        f,
        Array.from({ length: 3 }, (_, index) =>
            contribution(
                id(`${String.fromCharCode(97 + index).repeat(8)}`),
                `${longStatement} Variant ${index}.`,
                evidence,
            ),
        ),
    );
    const additions = Array.from({ length: 30 }, (_, index) => {
        const addition = change(
            f,
            `Separate distinct fact ${index} on the cited material.`,
            primaryOrders,
        );
        for (const passageOrder of secondaryOrders)
            addition.contribution.evidence.push({
                captureId: SECONDARY_CAPTURE,
                passageOrder,
                quotation: f.passage.quotation,
            });
        return addition;
    });
    const issues = await refusal(() => submit(f, additions, prior));
    expectBoundedFeedbackIssues(issues);
    expect(issues[0]?.expected).toContain(
        "passage(s) 123456, 123457, 234567 (secondary capture), 234568 (secondary capture) (+4 more) by ",
    );
    expect(issues[0]?.expected).toContain("(+2 more)");
    expect(issues[0]?.expected).toContain("...");
});

test("Rule B counts overlapping holders and shared passages separately", async () => {
    const f = await fixture();
    const orders = [10, 11, 12, 13, 14, 15, 16, 17];
    const evidence = orders.map((passageOrder) => ({
        captureId: f.captureId,
        passageOrder,
        quotation: f.passage.quotation,
    }));
    const holders = [id("a".repeat(8)), id("b".repeat(8)), id("c".repeat(8))];
    assert(holders[0]);
    const prior = previous(
        f,
        holders.map((holderId) =>
            contribution(
                holderId,
                `Recorded statement from holder ${holderId.slice(0, 8)}.`,
                evidence,
            ),
        ),
    );
    const issues = await refusal(() =>
        submit(
            f,
            [change(f, "A different fact on eight cited passages.", orders)],
            prior,
        ),
    );
    expectSingleChangeIssue(issues, holders[0]);
    expect(issues[0]?.expected).toContain(
        "passage(s) 10, 11, 12, 13 (+4 more) by ",
    );
    expect(issues[0]?.expected).toContain("(+2 more)");
    expect(issues[0]?.expected.length).toBeLessThanOrEqual(400);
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

test("Capture scoping marks each secondary-capture passage individually and leaves primary-only lists unmarked", async () => {
    const f = await fixture();
    const existingId = id("a".repeat(8));
    const prior = previous(f, [
        contribution(existingId, "Statement across both captures.", [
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
            {
                captureId: SECONDARY_CAPTURE,
                passageOrder: 66,
                quotation: f.passage.quotation,
            },
        ]),
    ]);
    const mixed = change(f, "A new fact spanning both captures.", [66]);
    mixed.contribution.evidence.push({
        captureId: SECONDARY_CAPTURE,
        passageOrder: 80,
        quotation: f.passage.quotation,
    });
    const mixedIssues = await refusal(() => submit(f, [mixed], prior));
    expectSingleChangeIssue(mixedIssues, existingId);
    expect(mixedIssues[0]?.expected).toContain(
        "passage(s) 66, 80 (secondary capture) by ",
    );

    const sameOrder = change(
        f,
        "A new fact on order 66 in both captures.",
        [66],
    );
    sameOrder.contribution.evidence.push({
        captureId: SECONDARY_CAPTURE,
        passageOrder: 66,
        quotation: f.passage.quotation,
    });
    const sameOrderIssues = await refusal(() => submit(f, [sameOrder], prior));
    expectSingleChangeIssue(sameOrderIssues, existingId);
    expect(sameOrderIssues[0]?.expected).toContain(
        "passage(s) 66, 66 (secondary capture) by ",
    );

    const primaryOnly = await refusal(() =>
        submit(
            f,
            [change(f, "A different fact about the platform.", [66])],
            prior,
        ),
    );
    expectSingleChangeIssue(primaryOnly, existingId);
    expect(primaryOnly[0]?.expected).toContain("passage(s) 66 by ");
    expect(primaryOnly[0]?.expected).not.toContain("secondary capture");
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
