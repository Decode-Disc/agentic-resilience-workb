import type { SourceQualification } from "@convex/domain/sourceQualification";
import {
    constructAttributedHypothesis,
    validatePreparedEvidenceUse,
} from "@convex/domain/sourceUsage";
import { expect, test } from "vitest";

const qualification: SourceQualification = {
    companyMatch: "subject",
    companyPassages: [
        {
            passageKey: "p0",
            quotation: "Bundled competitors could pressure workflow pricing.",
        },
    ],
    documentKind: "independent_analysis",
    reportingPeriodEnd: null,
    reportingPeriodPassages: [],
    findings: [
        {
            role: "counter_evidence_primary",
            kind: "attributed_argument",
            summary: "Bundled competitors could pressure workflow pricing.",
            passages: [
                {
                    passageKey: "p0",
                    quotation:
                        "Bundled competitors could pressure workflow pricing.",
                },
            ],
            period: "unspecified",
            periodPassages: [],
            dependsOnFlaggedAssertion: false,
        },
    ],
    limitations: [
        {
            code: "unverified_assertion",
            explanation: "An author argument, not a verified realized outcome.",
            passages: [],
        },
    ],
};
const source = { title: "Workflow competition analysis" };
const reference = qualification.findings[0]?.passages[0];
if (!reference) throw new Error("Missing argument fixture reference");
const passage = { order: 0, exactQuotation: reference.quotation };

test("an unverified argument cannot support a factual or inferred claim, including a caller's attribution flag", () => {
    for (const classification of ["Fact", "Inference", "Hypothesis"] as const) {
        const result = validatePreparedEvidenceUse({
            qualification,
            sourceTitle: source.title,
            roleAvailability: [
                {
                    role: "counter_evidence_primary",
                    usage: "attributed_argument_only",
                },
            ],
            passage,
            statement: "Bundled competitors have reduced workflow pricing.",
            classification,
            relation: "supporting",
        });
        expect(result).toEqual({
            allowed: false,
            reasonCode: "source_usage_restricted",
        });
    }
});

test("only the constructed attributed hypothesis can use the independent argument", () => {
    const attributed = constructAttributedHypothesis({
        qualification,
        sourceTitle: source.title,
        role: "counter_evidence_primary",
        comparisonOutcomes: { 0: "no_conflict_observed" },
    });
    expect(attributed).toMatchObject({
        classification: "Hypothesis",
        statement:
            'The source "Workflow competition analysis" presents this argument: "Bundled competitors could pressure workflow pricing."',
    });
    expect(
        validatePreparedEvidenceUse({
            qualification,
            sourceTitle: source.title,
            roleAvailability: [
                {
                    role: "counter_evidence_primary",
                    usage: "attributed_argument_only",
                },
            ],
            comparisonOutcomes: { 0: "no_conflict_observed" },
            passage,
            statement: attributed.statement,
            classification: "Hypothesis",
            relation: "supporting",
        }),
    ).toEqual({ allowed: true, strengthensFactualSupport: false });
});

test("an argument dependent on a flagged premise cannot become an attributed hypothesis", () => {
    const dependent = {
        ...qualification,
        findings: qualification.findings.map((finding) => ({
            ...finding,
            dependsOnFlaggedAssertion: true,
        })),
    };
    expect(() =>
        constructAttributedHypothesis({
            qualification: dependent,
            sourceTitle: source.title,
            role: "counter_evidence_primary",
        }),
    ).toThrow("Independent attributed argument is unavailable");
});

test("two arguments for the same role require a precise finding selection", () => {
    const first = qualification.findings[0];
    if (!first) throw new Error("Missing argument fixture");
    const multiple: SourceQualification = {
        ...qualification,
        findings: [
            first,
            {
                ...first,
                kind: "forecast",
                passages: [
                    {
                        passageKey: "p1",
                        quotation:
                            "The company expects revenue growth next year.",
                    },
                ],
            },
        ],
    };
    expect(() =>
        constructAttributedHypothesis({
            qualification: multiple,
            sourceTitle: source.title,
            role: first.role,
            comparisonOutcomes: {
                0: "no_conflict_observed",
                1: "no_conflict_observed",
            },
        }),
    ).toThrow("Attributed finding selection is ambiguous");
    const attributed = constructAttributedHypothesis({
        qualification: multiple,
        sourceTitle: source.title,
        role: first.role,
        findingIndex: 1,
        comparisonOutcomes: {
            0: "no_conflict_observed",
            1: "no_conflict_observed",
        },
    });
    expect(attributed.statement).toBe(
        'The source "Workflow competition analysis" presents this forecast: "The company expects revenue growth next year."',
    );
    expect(
        validatePreparedEvidenceUse({
            qualification: multiple,
            sourceTitle: source.title,
            roleAvailability: [
                { role: first.role, usage: "attributed_argument_only" },
            ],
            comparisonOutcomes: {
                0: "no_conflict_observed",
                1: "no_conflict_observed",
            },
            passage: {
                order: 1,
                exactQuotation: "The company expects revenue growth next year.",
            },
            statement: attributed.statement,
            classification: "Hypothesis",
            relation: "supporting",
        }),
    ).toEqual({ allowed: true, strengthensFactualSupport: false });
});

test("unqualified content may explain an unknown but cannot support a fact", () => {
    const input = {
        qualification: null,
        sourceTitle: source.title,
        roleAvailability: [],
        passage,
        statement: "The current commercial terms are not established.",
        classification: "Unknown" as const,
        relation: "context" as const,
    };
    expect(validatePreparedEvidenceUse(input)).toEqual({
        allowed: true,
        strengthensFactualSupport: false,
    });
    expect(
        validatePreparedEvidenceUse({
            ...input,
            classification: "Fact",
            relation: "supporting",
        }),
    ).toEqual({ allowed: false, reasonCode: "source_usage_restricted" });
});

test("a role containing actual results cannot grant factual use to its forecasts or uncertain passages", () => {
    const kinds = [
        "reported_outcome",
        "forecast",
        "mixed_or_uncertain",
    ] as const;
    const grouped: SourceQualification = {
        ...qualification,
        documentKind: "investor_presentation",
        limitations: [],
        findings: kinds.map((kind, order) => ({
            role: "investor_presentation",
            kind,
            summary: "Contribution",
            passages: [
                {
                    passageKey: `p${order}`,
                    quotation:
                        [
                            "Q1 revenue grew 20%.",
                            "Q2 revenue is expected to grow 18%.",
                            "Revenue growth includes uncertain periods.",
                        ][order] ?? "",
                },
            ],
            period: "current",
            periodPassages: [],
            dependsOnFlaggedAssertion: false,
        })),
    };
    for (const [order, finding] of grouped.findings.entries()) {
        const result = validatePreparedEvidenceUse({
            qualification: grouped,
            sourceTitle: source.title,
            roleAvailability: [
                { role: "investor_presentation", usage: "documentary" },
            ],
            passage: {
                order,
                exactQuotation: finding.passages[0]?.quotation ?? "",
            },
            statement: "The company achieved 20% revenue growth.",
            classification: "Fact",
            relation: "supporting",
        });
        expect(result).toEqual(
            order === 0
                ? { allowed: true, strengthensFactualSupport: true }
                : { allowed: false, reasonCode: "source_usage_restricted" },
        );
    }
    const attributed = constructAttributedHypothesis({
        qualification: grouped,
        sourceTitle: source.title,
        role: "investor_presentation",
        comparisonOutcomes: {
            1: "no_conflict_observed",
        },
    });
    expect(
        validatePreparedEvidenceUse({
            qualification: grouped,
            sourceTitle: source.title,
            roleAvailability: [
                { role: "investor_presentation", usage: "blocked" },
            ],
            passage: {
                order: 1,
                exactQuotation: "Q2 revenue is expected to grow 18%.",
            },
            statement: attributed.statement,
            classification: "Hypothesis",
            relation: "supporting",
        }),
    ).toEqual({ allowed: false, reasonCode: "source_usage_restricted" });
});

import { internal } from "@convex/_generated/api";
import { seedInspectedEvidence } from "@/__tests__/setup/source-preparation";

async function retrieveSeededSource(
    t: Awaited<ReturnType<typeof seedInspectedEvidence>>["t"],
    args: Awaited<ReturnType<typeof seedInspectedEvidence>>["args"],
) {
    const materialized = await t.action(
        internal.evidenceActions.retrieveAndNormalizeExaSource,
        args,
    );
    expect(materialized.status).toBe("succeeded");
}

async function insertProposingTask(
    t: Awaited<ReturnType<typeof seedInspectedEvidence>>["t"],
    args: Pick<
        Awaited<ReturnType<typeof seedInspectedEvidence>>["args"],
        "runId" | "corpusRevisionId"
    >,
) {
    return t.run(async (ctx) => {
        const taskId = await ctx.db.insert("aiTaskResults", {
            runId: args.runId,
            corpusRevisionId: args.corpusRevisionId,
            taskType: "semantic_verification",
            executionMode: "showcase",
            schemaVersion: "test-verifier-v1",
            adapterVersion: "test-verifier",
            inputHash: "test-input",
            output: {
                kind: "semantic_verification",
                label: "entailed",
                evidenceReferences: [],
            },
            createdAt: Date.now(),
        });
        return ctx.db.get(taskId);
    });
}

test("recency uses the approved source row's date across claims citing the same source", async () => {
    const { t, args, sourceId, captureId, corpusRevisionId } =
        await seedInspectedEvidence({
            text: passage.exactQuotation,
        });
    const asOfTime = Date.UTC(2026, 4, 8);
    await t.run(async (ctx) => {
        await ctx.db.patch(corpusRevisionId, { approvedAt: asOfTime });
        await ctx.db.patch(sourceId, {
            dateEvidence: [
                {
                    kind: "publication",
                    value: "2026-05-07",
                    precision: "day",
                    origin: {
                        kind: "dateline",
                        label: "GLOBE NEWSWIRE",
                        raw: "May 7, 2026",
                    },
                    captureId,
                },
            ],
        });
    });
    await retrieveSeededSource(t, args);
    const task = await insertProposingTask(t, args);
    const claimIds = await t.run(async (ctx) => {
        const sourcePassage = await ctx.db.query("sourcePassages").first();
        if (!task || !sourcePassage)
            throw new Error("Missing qualified fixture");
        const claimIds = [];
        for (const statement of [
            passage.exactQuotation,
            "The product provides a workflow platform.",
        ]) {
            const claimId = await ctx.db.insert("claims", {
                runId: args.runId,
                corpusRevisionId,
                statement,
                canonicalText: statement.toLowerCase(),
                classification: "Fact",
                proposingTaskId: task._id,
                schemaVersion: "test-claim-v1",
                createdAt: Date.now(),
            });
            await ctx.db.insert("claimEvidence", {
                claimId,
                sourcePassageId: sourcePassage._id,
                relation: "supporting",
                proposingTaskId: task._id,
                createdAt: Date.now(),
            });
            claimIds.push(claimId);
        }
        return claimIds;
    });
    await t.run(async (ctx) => {
        const revision = await ctx.db.get(corpusRevisionId);
        if (revision?.sourceSelectionProposalId)
            await ctx.db.patch(revision.sourceSelectionProposalId, {
                sourcePreparationId: undefined,
            });
        const version = await ctx.db.query("sourceVersions").first();
        if (version)
            await ctx.db.patch(version._id, { sourceCaptureId: undefined });
    });
    const policyArgs = {
        runId: args.runId,
        executionGeneration: args.executionGeneration,
    };
    const snapshot = await t.query(
        internal.policyEvaluations.loadPolicySnapshot,
        policyArgs,
    );
    expect(snapshot.claims).toMatchObject(
        claimIds.map((claimId) => ({
            claimId,
            evidence: [
                { source: { sourceId, publishedAt: Date.UTC(2026, 4, 7) } },
            ],
        })),
    );
    await t.action(internal.policyEvaluations.evaluatePolicyForRun, policyArgs);
    const evaluation = await t.run(async (ctx) => {
        const [claimId] = claimIds;
        if (!claimId) throw new Error("Missing claim fixture");
        return ctx.db
            .query("policyEvaluations")
            .withIndex("by_claim", (q) => q.eq("claimId", claimId))
            .first();
    });
    expect(evaluation?.structuralResult).toEqual({ status: "valid" });
    expect(evaluation?.rules).toContainEqual({
        ruleId: "policy.recency",
        outcome: "pass",
        reasonCode: "publication_date_current",
    });
});

test("the real evidence policy blocks a factual claim supported by an approved unverified argument", async () => {
    const { t, args } = await seedInspectedEvidence({
        text: passage.exactQuotation,
    });
    await retrieveSeededSource(t, args);
    const task = await insertProposingTask(t, args);
    const claimId = await t.run(async (ctx) => {
        const sourcePassage = await ctx.db.query("sourcePassages").first();
        if (!task || !sourcePassage)
            throw new Error("Missing qualified fixture");
        const claimId = await ctx.db.insert("claims", {
            runId: args.runId,
            corpusRevisionId: args.corpusRevisionId,
            statement: "Bundled competitors have reduced workflow pricing.",
            canonicalText: "bundled competitors have reduced workflow pricing",
            classification: "Fact",
            proposingTaskId: task._id,
            schemaVersion: "test-claim-v1",
            createdAt: Date.now(),
        });
        await ctx.db.insert("claimEvidence", {
            claimId,
            sourcePassageId: sourcePassage._id,
            relation: "supporting",
            proposingTaskId: task._id,
            createdAt: Date.now(),
        });
        return claimId;
    });
    await t.action(internal.policyEvaluations.evaluatePolicyForRun, {
        runId: args.runId,
        executionGeneration: args.executionGeneration,
    });
    const evaluation = await t.run((ctx) =>
        ctx.db
            .query("policyEvaluations")
            .withIndex("by_claim", (q) => q.eq("claimId", claimId))
            .first(),
    );
    expect(evaluation).toMatchObject({
        result: "blocked",
        structuralResult: {
            status: "blocked",
            ruleId: "structural.source_usage_restricted",
        },
    });
    expect(evaluation?.normalizedInputs.supportingSourceIds).toEqual([]);
});

import {
    CLAIM_SCHEMA_VERSION,
    clearShowcaseManifests,
    registerShowcaseManifest,
    SHOWCASE_ADAPTER_VERSION,
    SHOWCASE_FIXTURE_VERSION,
} from "@convex/domain/showcaseManifest";
import { afterEach } from "vitest";

afterEach(() => clearShowcaseManifests());

test("claim persistence rejects a fixture that promotes an unverified argument to fact", async () => {
    const { t, args } = await seedInspectedEvidence({
        text: passage.exactQuotation,
    });
    await t.action(
        internal.evidenceActions.retrieveAndNormalizeExaSource,
        args,
    );
    const input = await t.query(
        internal.claimGeneration.getNormalizedClaimInput,
        { runId: args.runId, executionGeneration: args.executionGeneration },
    );
    if (!input?.normalizedInput.passages[0])
        throw new Error("Missing claim fixture input");
    const reference = input.normalizedInput.passages[0];
    registerShowcaseManifest({
        fixtureId: "restricted-argument-fact",
        fixtureVersion: SHOWCASE_FIXTURE_VERSION,
        schemaVersion: CLAIM_SCHEMA_VERSION,
        adapterVersion: SHOWCASE_ADAPTER_VERSION,
        inputHash: input.inputHash,
        claims: [
            {
                statement: "Bundled competitors have reduced workflow pricing.",
                classification: "Fact",
                evidence: [
                    {
                        quotationHash: reference.quotationHash,
                        passageKey: reference.passageKey,
                        sourceVersionHash: reference.sourceVersionHash,
                        relation: "supporting",
                    },
                ],
                dimensionLinks: [],
            },
        ],
    });
    await expect(
        t.mutation(internal.claimGeneration.generateClaimsForRun, {
            runId: args.runId,
            executionGeneration: args.executionGeneration,
        }),
    ).rejects.toThrow("source_usage_restricted");
    expect(await t.run((ctx) => ctx.db.query("claims").collect())).toHaveLength(
        0,
    );
});

test("blocks factual evidence from a conflicting contribution while preserving an independent passage", () => {
    const independent = {
        passageKey: "p1",
        quotation: "The platform delivers signed webhooks.",
    };
    const baseFinding = qualification.findings[0];
    if (!baseFinding) throw new Error("Missing fixture finding");
    const scoped: SourceQualification = {
        ...qualification,
        limitations: [
            {
                code: "no_substantive_content",
                explanation:
                    "This passage establishes no substantive material.",
                passages: [reference],
                scope: { kind: "passages", passageKeys: ["p0"], roles: null },
            },
        ],
        findings: [
            {
                ...baseFinding,
                kind: "asserted_fact",
                role: "official_product_platform",
            },
            {
                ...baseFinding,
                kind: "asserted_fact",
                role: "official_product_integration",
                summary: independent.quotation,
                passages: [independent],
            },
        ],
    };
    const input = {
        qualification: scoped,
        sourceTitle: "Illustrative product documentation",
        roleAvailability: [
            { role: "official_product_platform", usage: "documentary" },
            { role: "official_product_integration", usage: "documentary" },
        ],
        classification: "Fact",
        relation: "supporting",
    } as const;
    expect(
        validatePreparedEvidenceUse({
            ...input,
            roleAvailability: [...input.roleAvailability],
            passage,
            statement: reference.quotation,
        }),
    ).toEqual({ allowed: false, reasonCode: "source_usage_restricted" });
    expect(
        validatePreparedEvidenceUse({
            ...input,
            roleAvailability: [...input.roleAvailability],
            passage: { order: 1, exactQuotation: independent.quotation },
            statement: independent.quotation,
        }),
    ).toEqual({ allowed: true, strengthensFactualSupport: true });
});
