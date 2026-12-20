import type { DataModel, Doc, Id } from "@convex/_generated/dataModel";
import {
    readInContextResult,
    searchAvailableMaterialResult,
} from "@convex/domain/savedMaterialOperationResults";
import { executionError } from "@convex/execution/errors";
import {
    MAX_CLAIM_STATEMENT_CHARS,
    MAX_QUALIFICATION_FINDINGS,
    MAX_QUOTATION_CHARS,
    SOURCE_COMPARISON_MAX_CONTEXT_PASSAGES_PER_FINDING,
    SOURCE_COMPARISON_MAX_PASSAGES_PER_FINDING,
    SOURCES_MAX_EVIDENCE_REFERENCES,
} from "@convex/resourcePolicy";
import type { GenericDatabaseReader } from "convex/server";
import type { Infer } from "convex/values";
import { zodToConvex } from "convex-helpers/server/zod4";
import { z } from "zod";
import type { ClaimClassification, EvidenceRelation } from "./claims";
import {
    type SourceComparisonDisposition,
    sourceComparisonDispositionSchema,
} from "./sourceComparison";
import { sha256Hex } from "./sourcePassages";
import type { SourceQualification } from "./sourceQualification";
import { sourceQualificationSchema } from "./sourceQualification";
import type { SourceReviewReads } from "./sourceReviewReads";
import type {
    SourceCoverageRole,
    SourceRoleAvailability,
} from "./sourceSelectionPolicy";
import {
    SOURCE_EVIDENCE_USAGES,
    sourceFindingUsage,
} from "./sourceSelectionPolicy";
import type {
    documentaryEvidenceSelectionValidator,
    documentaryQuoteValidator,
    SourcesPreparation,
} from "./sourcesContracts";

const sourceComparisonReviewDetailsSchema = z
    .object({
        explanation: z.string().min(1).max(600),
        primaryPassages: z
            .array(
                z
                    .object({
                        title: z.string().min(1).max(500),
                        canonicalUrl: z.string().min(1).max(2048),
                        quotation: z.string().min(1).max(MAX_QUOTATION_CHARS),
                    })
                    .strict(),
            )
            .max(
                SOURCE_COMPARISON_MAX_PASSAGES_PER_FINDING +
                    SOURCE_COMPARISON_MAX_CONTEXT_PASSAGES_PER_FINDING,
            ),
    })
    .strict();
type SourceComparisonReviewDetails = z.infer<
    typeof sourceComparisonReviewDetailsSchema
>;
export const sourceQualificationReviewValidator = zodToConvex(
    sourceQualificationSchema.extend({
        findings: z
            .array(
                sourceQualificationSchema.shape.findings.element.extend({
                    findingKey: z.string(),
                    usage: z.enum(SOURCE_EVIDENCE_USAGES),
                    reasonCodes: z.array(z.string()).optional(),
                    comparisonOutcome:
                        sourceComparisonDispositionSchema.optional(),
                    comparisonDetails:
                        sourceComparisonReviewDetailsSchema.optional(),
                }),
            )
            .max(MAX_QUALIFICATION_FINDINGS),
    }),
);

/** Keeps citation restrictions visible even when a role also contains documentary material. */
export function projectSourceQualificationForReview(input: {
    qualification: SourceQualification;
    qualificationTaskId: Doc<"aiTaskResults">["_id"];
    roleAvailability: Array<Pick<SourceRoleAvailability, "role" | "usage">>;
    selectionPolicyVersion?: string;
    comparisonOutcomes?: Record<number, SourceComparisonDisposition>;
    comparisonDetails?: Record<number, SourceComparisonReviewDetails>;
}) {
    return {
        ...input.qualification,
        findings: input.qualification.findings.map((finding, ordinal) => ({
            ...finding,
            findingKey: `${input.qualificationTaskId}:${ordinal}`,
            ...sourceFindingUsage(
                finding,
                input.roleAvailability.find(
                    (role) => role.role === finding.role,
                )?.usage ?? "blocked",
                input.comparisonOutcomes?.[ordinal],
                input.qualification.limitations,
                input.selectionPolicyVersion,
            ),
            ...(input.comparisonOutcomes?.[ordinal]
                ? { comparisonOutcome: input.comparisonOutcomes[ordinal] }
                : {}),
            ...(input.comparisonDetails?.[ordinal]
                ? { comparisonDetails: input.comparisonDetails[ordinal] }
                : {}),
        })),
    };
}

/** Resolves usage only from the approved proposal and the version's captured-content identity. */
export async function readPreparedSourceUsage(
    db: GenericDatabaseReader<DataModel>,
    version: Doc<"sourceVersions">,
) {
    const revision = await db.get(version.corpusRevisionId);
    const proposal = revision?.sourceSelectionProposalId
        ? await db.get(revision.sourceSelectionProposalId)
        : null;
    if (!proposal?.sourcePreparationId && !version.sourceCaptureId)
        return undefined;
    const source = await db.get(version.sourceId);
    const item = proposal
        ? await db
              .query("sourceSelectionProposalItems")
              .withIndex("by_proposal_and_source", (q) =>
                  q
                      .eq("proposalId", proposal._id)
                      .eq("sourceId", version.sourceId),
              )
              .unique()
        : null;
    return {
        qualification: null,
        qualificationTaskId: undefined,
        comparisonOutcomes: {} as Record<number, SourceComparisonDisposition>,
        comparisonDetails: {} as Record<number, SourceComparisonReviewDetails>,
        sourceTitle: source?.title ?? "",
        roleAvailability: item?.roleAvailability ?? [],
        selectionPolicyVersion: proposal?.policyVersion,
    };
}

/** Constructs attribution from the preserved finding, never from caller-authored claim text. */
export function constructAttributedHypothesis(input: {
    qualification: SourceQualification;
    sourceTitle: string;
    role: SourceCoverageRole;
    findingIndex?: number;
    selectionPolicyVersion?: string;
    comparisonOutcomes?: Record<number, SourceComparisonDisposition>;
}) {
    const roleFindings = input.qualification.findings
        .map((finding, findingIndex) => ({ finding, findingIndex }))
        .filter(
            ({ finding }) =>
                finding.role === input.role &&
                ["attributed_argument", "forecast"].includes(finding.kind),
        );
    const eligible = roleFindings.filter(
        ({ finding, findingIndex }) =>
            !finding.dependsOnFlaggedAssertion &&
            sourceFindingUsage(
                finding,
                "attributed_argument_only",
                input.comparisonOutcomes?.[findingIndex],
                input.qualification.limitations,
                input.selectionPolicyVersion,
            ).usage === "attributed_argument_only",
    );
    if (input.findingIndex === undefined && eligible.length > 1)
        throw new Error("Attributed finding selection is ambiguous");
    const selected =
        input.findingIndex === undefined
            ? eligible[0]
            : Number.isSafeInteger(input.findingIndex)
              ? eligible.find(
                    ({ findingIndex }) => findingIndex === input.findingIndex,
                )
              : undefined;
    if (input.qualification.companyMatch !== "subject")
        throw new Error("Independent attributed argument is unavailable");
    if (!selected) {
        if (
            roleFindings.some(
                ({ finding }) => !finding.dependsOnFlaggedAssertion,
            )
        )
            throw new Error("source_usage_restricted");
        throw new Error("Independent attributed argument is unavailable");
    }
    const passage = selected.finding.passages[0];
    if (!passage)
        throw new Error("Independent attributed argument is unavailable");
    const finding = selected.finding;
    const title = [...input.sourceTitle.replace(/\s+/g, " ").trim()]
        .slice(0, 200)
        .join("");
    const quotation = passage.quotation;
    const characters = [...quotation];
    const excerpt = characters.slice(0, 600).join("");
    const statement = `The source ${JSON.stringify(title)} presents this ${finding.kind === "forecast" ? "forecast" : "argument"}${characters.length > 600 ? " (excerpt)" : ""}: ${JSON.stringify(`${excerpt}${characters.length > 600 ? "…" : ""}`)}`;
    if (statement.length > MAX_CLAIM_STATEMENT_CHARS)
        throw new Error(
            "Attributed hypothesis exceeds the claim statement limit",
        );
    return {
        statement,
        classification: "Hypothesis" as const,
        passages: finding.passages,
    };
}

/** Applies the approved qualification to a cited passage without certifying its assertions. */
export function validatePreparedEvidenceUse(input: {
    qualification: SourceQualification | null;
    sourceTitle: string;
    roleAvailability: Array<Pick<SourceRoleAvailability, "role" | "usage">>;
    passage: Pick<Doc<"sourcePassages">, "order" | "exactQuotation">;
    statement: string;
    classification: ClaimClassification;
    relation: EvidenceRelation;
    selectionPolicyVersion?: string;
    comparisonOutcomes?: Record<number, SourceComparisonDisposition>;
}):
    | { allowed: true; strengthensFactualSupport: boolean }
    | { allowed: false; reasonCode: "source_usage_restricted" } {
    if (input.relation === "context")
        return { allowed: true, strengthensFactualSupport: false };
    const qualification = input.qualification;
    const passageKey = `p${input.passage.order}`;
    const findings =
        qualification?.findings.filter((finding) =>
            finding.passages.some(
                (reference) =>
                    reference.passageKey === passageKey &&
                    reference.quotation === input.passage.exactQuotation,
            ),
        ) ?? [];
    const usageFor = (finding: SourceQualification["findings"][number]) =>
        sourceFindingUsage(
            finding,
            input.roleAvailability.find(
                (availability) => availability.role === finding.role,
            )?.usage ?? "blocked",
            input.comparisonOutcomes?.[
                qualification?.findings.indexOf(finding) ?? -1
            ],
            qualification?.limitations,
            input.selectionPolicyVersion,
        ).usage;
    const documentary =
        qualification?.companyMatch === "subject" &&
        findings.length > 0 &&
        findings.every((finding) => usageFor(finding) === "documentary");
    if (documentary)
        return {
            allowed: true,
            strengthensFactualSupport: input.relation === "supporting",
        };
    if (
        qualification?.companyMatch === "subject" &&
        input.classification === "Hypothesis" &&
        findings.every((finding) =>
            ["documentary", "attributed_argument_only"].includes(
                usageFor(finding),
            ),
        )
    ) {
        for (const finding of findings) {
            if (
                usageFor(finding) !== "attributed_argument_only" ||
                !["attributed_argument", "forecast"].includes(finding.kind)
            )
                continue;
            const constructed = constructAttributedHypothesis({
                qualification,
                sourceTitle: input.sourceTitle,
                role: finding.role,
                findingIndex: qualification.findings.indexOf(finding),
                comparisonOutcomes: input.comparisonOutcomes,
                selectionPolicyVersion: input.selectionPolicyVersion,
            });
            if (input.statement === constructed.statement)
                return { allowed: true, strengthensFactualSupport: false };
        }
    }
    return { allowed: false, reasonCode: "source_usage_restricted" };
}

/** One admission rule governs evidence materialization and the durable reading-reference projection. */
export function admittedDocumentaryReading(
    read: Doc<"agentOperationRequests"> | null,
    scope: Pick<Doc<"agentOperationRequests">, "runId" | "missionId">,
    data: Pick<SourcesPreparation, "captureIds">,
) {
    if (
        !read ||
        read.runId !== scope.runId ||
        read.missionId !== scope.missionId ||
        read.status !== "completed" ||
        read.adoptedAt === undefined ||
        read.adoptionRefusalCode !== undefined ||
        read.outcome?.kind !== "success"
    )
        return null;
    const pin = read.pin;
    if (
        pin?.kind !== "documentary_v1" ||
        pin.scope.kind !== "sources" ||
        pin.target.kind === "acquisition"
    )
        return null;
    let value: unknown;
    try {
        value = JSON.parse(read.outcome.valueJson);
    } catch {
        throw executionError("documentary_quote_invalid");
    }
    const parsed =
        read.input.kind === "search_available_material"
            ? searchAvailableMaterialResult.safeParse(value)
            : read.input.kind === "read_in_context"
              ? readInContextResult.safeParse(value)
              : null;
    if (!parsed?.success) throw executionError("documentary_quote_invalid");
    const result = parsed.data;
    const matchesPin =
        pin.target.kind === "capture"
            ? pin.target.sourceId === result.sourceId &&
              pin.target.captureId === result.captureId &&
              pin.target.contentHash === result.contentHash
            : pin.target.kind === "retained_document" &&
              "canonicalUrl" in result &&
              pin.target.canonicalUrl === result.canonicalUrl &&
              pin.target.contentHash === result.contentHash;
    if (!data.captureIds.includes(result.captureId)) return null;
    if (!matchesPin) throw executionError("documentary_quote_invalid");
    return {
        kind: parsed.data.kind,
        sourceId: parsed.data.sourceId,
        captureId: parsed.data.captureId,
        contentHash: parsed.data.contentHash,
        passages:
            parsed.data.kind === "search_available_material"
                ? parsed.data.passages
                : parsed.data.indexedPassage
                  ? [parsed.data.indexedPassage]
                  : [],
    };
}

/** Resolves only passages actually returned by an adopted read in the caller's execution scope. */
export async function materializeDocumentaryEvidence(
    reads: SourceReviewReads,
    request: Doc<"agentOperationRequests">,
    data: SourcesPreparation,
    selections: readonly Infer<typeof documentaryEvidenceSelectionValidator>[],
    path = "evidence",
): Promise<Infer<typeof documentaryQuoteValidator>[]> {
    if (
        !selections.length ||
        selections.length > SOURCES_MAX_EVIDENCE_REFERENCES
    )
        throw executionError("qualification_invalid");
    const evidence = [];
    for (const [index, selection] of selections.entries()) {
        const read = await reads.request(selection.readRequestId);
        const material = admittedDocumentaryReading(read, request, data);
        if (!material)
            throw executionError("documentary_quote_invalid", [
                {
                    path: `${path}[${index}].readRequestId`,
                    expected:
                        "A successful adopted search or contextual read in this run and execution scope.",
                },
            ]);
        if (
            !Number.isSafeInteger(selection.passageOrder) ||
            selection.passageOrder < 0
        )
            throw executionError("documentary_quote_invalid", [
                {
                    path: `${path}[${index}].passageOrder`,
                    expected:
                        "A nonnegative integer passageOrder from the selected reading.",
                },
            ]);
        const passage = material.passages.find(
            (p) => p.passageOrder === selection.passageOrder,
        );
        if (!passage)
            throw executionError("documentary_quote_invalid", [
                {
                    path: `${path}[${index}].passageOrder`,
                    expected:
                        "A passageOrder actually returned by the selected adopted readRequestId; use its returned passages or search/read again.",
                },
            ]);
        evidence.push({
            captureId: material.captureId,
            passageOrder: selection.passageOrder,
            quotation: passage.exactQuote,
        });
    }
    return evidence;
}

/** Binds a nonempty contiguous excerpt to the exact indexed capture representation. */
export function documentaryQuotationMatches(
    passage: Pick<
        Doc<"sourceSearchPassages">,
        "quotation" | "quotationHash" | "contentHash"
    > | null,
    contentHash: string,
    quotation: string,
): boolean {
    return Boolean(
        passage &&
            passage.contentHash === contentHash &&
            passage.quotationHash === sha256Hex(passage.quotation) &&
            quotation.trim().length > 0 &&
            passage.quotation.includes(quotation),
    );
}

/** Current exclusions and exact indexed evidence constrain every pinned documentary contribution. */
export async function documentaryContributionEvidenceAvailable(
    reads: SourceReviewReads,
    runId: Id<"researchRuns">,
    corpusRevisionId: Id<"corpusRevisions">,
    contribution: import("./sourcesContracts").DocumentaryContribution,
) {
    if (!contribution.evidence.length) return false;
    for (const reference of contribution.evidence) {
        const capture = await reads.capture(reference.captureId);
        if (
            !capture ||
            capture.runId !== runId ||
            capture.status !== "committed" ||
            !capture.storageId ||
            !capture.contentHash ||
            !(await reads.artifact(capture.storageId))
        )
            return false;
        if (
            (await reads.decision(corpusRevisionId, capture.sourceId)) ===
            "rejected"
        )
            return false;
        const passage = await reads.passage(
            corpusRevisionId,
            capture._id,
            reference.passageOrder,
        );
        if (
            !documentaryQuotationMatches(
                passage,
                capture.contentHash,
                reference.quotation,
            )
        )
            return false;
    }
    return true;
}
