import type { DataModel, Doc, Id } from "@convex/_generated/dataModel";
import {
    readInContextResult,
    searchAvailableMaterialResult,
} from "@convex/domain/savedMaterialOperationResults";
import {
    executionError,
    executionFailureIssues,
} from "@convex/execution/errors";
import {
    MAX_CLAIM_STATEMENT_CHARS,
    SOURCES_MAX_EVIDENCE_REFERENCES,
} from "@convex/resourcePolicy";
import type { GenericDatabaseReader } from "convex/server";
import type { Infer } from "convex/values";
import type { ClaimClassification, EvidenceRelation } from "./claims";
import {
    type DocumentTitle,
    type DocumentTitleSelection,
    documentTitleApplies,
    evaluateDocumentTitle,
    readOpeningPassages,
    rebuildOpening,
} from "./documentTitle";
import { webAddress } from "./producerConfirmation";
import { missingProducerNames, producerNames } from "./producerName";
import type { SourceComparisonDisposition } from "./sourceComparison";
import { sha256Hex } from "./sourcePassages";
import type { SourceQualification } from "./sourceQualification";
import type { SourceReviewReads } from "./sourceReviewReads";
import type {
    SourceCoverageRole,
    SourceRoleAvailability,
} from "./sourceSelectionPolicy";
import { sourceFindingUsage } from "./sourceSelectionPolicy";
import type {
    DocumentProducer,
    documentaryEvidenceSelectionValidator,
    documentaryQuoteValidator,
    documentProducerSelectionValidator,
    ProducerIssue,
    SourcesPreparation,
} from "./sourcesContracts";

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
        pin.target.sourceId === result.sourceId &&
        pin.target.captureId === result.captureId &&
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
                : parsed.data.indexedPassages?.length
                  ? parsed.data.indexedPassages
                  : parsed.data.indexedPassage
                    ? [parsed.data.indexedPassage]
                    : [],
    };
}

/** Resolves one passage actually returned by an adopted read in the caller's execution scope. */
async function materializeDocumentarySelection(
    reads: SourceReviewReads,
    request: Doc<"agentOperationRequests">,
    data: SourcesPreparation,
    selection: Infer<typeof documentaryEvidenceSelectionValidator>,
    path: string,
): Promise<Infer<typeof documentaryQuoteValidator>> {
    const read = await reads.request(selection.readRequestId);
    const material = admittedDocumentaryReading(read, request, data);
    if (!material)
        throw executionError("documentary_quote_invalid", [
            {
                path: `${path}.readRequestId`,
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
                path: `${path}.passageOrder`,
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
                path: `${path}.passageOrder`,
                expected:
                    "A passageOrder actually returned by the selected adopted readRequestId; use its returned passages or search/read again.",
            },
        ]);
    return {
        captureId: material.captureId,
        passageOrder: selection.passageOrder,
        quotation: passage.exactQuote,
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
    for (const [index, selection] of selections.entries())
        evidence.push(
            await materializeDocumentarySelection(
                reads,
                request,
                data,
                selection,
                `${path}[${index}]`,
            ),
        );
    return evidence;
}

/** Names the passages of one reading that write a producer, so a wrong selection is not retried blindly. */
const PRODUCER_PASSAGE_HINTS = 5;

/**
 * Reads a submitted producer statement against the primary capture's passage.
 * An unsupported statement is reported with its reason instead of refusing the
 * submission: it says nothing about the contributions sent with it.
 */
export async function readProducerStatement(
    db: GenericDatabaseReader<DataModel>,
    reads: SourceReviewReads,
    request: Doc<"agentOperationRequests">,
    data: SourcesPreparation,
    captureId: Id<"sourceCaptures">,
    selection: Infer<typeof documentProducerSelectionValidator>,
): Promise<{ producer?: DocumentProducer; issue?: ProducerIssue }> {
    if (selection.state === "not_established") return { producer: selection };
    const unsaved = (path: string, reason: string) => ({
        issue: {
            path,
            expected: `This producer statement was not saved; the contributions were examined without it. ${reason}`,
        },
    });
    let evidence: Infer<typeof documentaryQuoteValidator>;
    try {
        evidence = await materializeDocumentarySelection(
            reads,
            request,
            data,
            selection.evidence,
            "producer.evidence",
        );
    } catch (error) {
        const [issue] = executionFailureIssues(error) ?? [];
        if (!issue) throw error;
        return unsaved(issue.path, `Expected: ${issue.expected}`);
    }
    if (evidence.captureId !== captureId)
        return unsaved(
            "producer.evidence",
            "Expected: one passage read from the submission's primary captureId.",
        );
    const reading = admittedDocumentaryReading(
        await reads.request(selection.evidence.readRequestId),
        request,
        data,
    );
    const readingPassages = (reading?.passages ?? []).map((passage) => ({
        passageOrder: passage.passageOrder,
        exactQuote: passage.exactQuote,
        headingPath:
            "headingPath" in passage && Array.isArray(passage.headingPath)
                ? passage.headingPath.filter(
                      (item): item is string => typeof item === "string",
                  )
                : [],
    }));
    const selectedHeadingPath =
        readingPassages.find(
            (passage) => passage.passageOrder === evidence.passageOrder,
        )?.headingPath ?? [];
    const writes = (
        quotation: string,
        headingPath: readonly string[],
        name: string,
    ) =>
        missingProducerNames(quotation, name).length === 0 ||
        headingPath.some(
            (heading) => missingProducerNames(heading, name).length === 0,
        );
    const stated = producerNames(selection.name);
    const writtenBySelected = stated.filter((name) =>
        writes(evidence.quotation, selectedHeadingPath, name),
    );
    let unresolved = stated.filter(
        (name) =>
            !writtenBySelected.includes(name) &&
            !readingPassages.some(
                (passage) =>
                    passage.passageOrder !== evidence.passageOrder &&
                    writes(passage.exactQuote, passage.headingPath, name),
            ),
    );
    if (writtenBySelected.length > 0 && unresolved.length > 0) {
        const capture = await reads.capture(captureId);
        const opening = capture
            ? rebuildOpening(
                  await readOpeningPassages(
                      db,
                      {
                          runId: capture.runId,
                          corpusRevisionId: capture.corpusRevisionId,
                      },
                      captureId,
                  ),
              )
            : "";
        unresolved = unresolved.filter(
            (name) => missingProducerNames(opening, name).length > 0,
        );
    }
    if (writtenBySelected.length === 0 || unresolved.length > 0) {
        const missing = writtenBySelected.length === 0 ? stated : unresolved;
        const naming = readingPassages
            .filter(
                (passage) =>
                    passage.passageOrder !== evidence.passageOrder &&
                    missing.some((name) =>
                        writes(passage.exactQuote, passage.headingPath, name),
                    ),
            )
            .slice(0, PRODUCER_PASSAGE_HINTS)
            .map(({ passageOrder }) => passageOrder);
        const names = missing.join("; ") || "this name";
        return unsaved(
            "producer.name",
            naming.length
                ? `The selected passage does not write ${names}. Passages of that reading that write it: ${naming.join(", ")}. If one shows who produced the document, resubmit one observed contribution unchanged with it.`
                : `The selected passage does not write ${names}. No passage of that reading writes it. Read this document's opening or closing passages and resubmit one observed contribution unchanged with the passage that shows it; the producer stays not established if those passages do not show it either.`,
        );
    }
    // The website stays an unverified proposal: only its form is checked.
    const officialWebsite =
        selection.officialWebsite === null
            ? null
            : (webAddress(selection.officialWebsite)?.href ?? null);
    return {
        producer: { ...selection, officialWebsite, evidence },
        ...(selection.officialWebsite !== null && officialWebsite === null
            ? {
                  issue: {
                      path: "producer.officialWebsite",
                      expected:
                          "The producer was saved without this website, which is not an http or https address. Nothing more is needed if you do not know it.",
                  },
              }
            : {}),
    };
}

/** The producer a qualification records: the supported statement, or else the recorded one. */
export async function materializeDocumentProducer(
    db: GenericDatabaseReader<DataModel>,
    reads: SourceReviewReads,
    request: Doc<"agentOperationRequests">,
    data: SourcesPreparation,
    captureId: Id<"sourceCaptures">,
    selection: Infer<typeof documentProducerSelectionValidator> | undefined,
    recorded: DocumentProducer | undefined,
): Promise<{ producer: DocumentProducer; issue?: ProducerIssue }> {
    if (!selection) {
        if (recorded) return { producer: recorded };
        throw executionError("qualification_invalid", [
            {
                path: "producer",
                expected:
                    'State who produced this document: {"state":"stated", name, nature, officialWebsite, evidence} with one passage of the primary capture that shows the name, or {"state":"not_established"} when no passage read shows it.',
            },
        ]);
    }
    const { producer, issue } = await readProducerStatement(
        db,
        reads,
        request,
        data,
        captureId,
        selection,
    );
    return {
        producer: producer ?? recorded ?? { state: "not_established" },
        ...(issue ? { issue } : {}),
    };
}

/** Checks a submitted PDF title against the opening rebuilt from its indexed passages. */
export async function readDocumentTitle(
    db: GenericDatabaseReader<DataModel>,
    capture: Doc<"sourceCaptures">,
    source: Doc<"sources"> | null,
    selection: DocumentTitleSelection,
): Promise<{ documentTitle?: DocumentTitle; issue?: ProducerIssue }> {
    if (!documentTitleApplies(capture, source)) return {};
    const passages = await readOpeningPassages(
        db,
        {
            runId: capture.runId,
            corpusRevisionId: capture.corpusRevisionId,
        },
        capture._id,
    );
    return evaluateDocumentTitle(rebuildOpening(passages), selection);
}

/** The title a qualification records: the accepted statement, or else the one its previous version recorded. */
export async function materializeDocumentTitle(
    db: GenericDatabaseReader<DataModel>,
    capture: Doc<"sourceCaptures">,
    source: Doc<"sources"> | null,
    selection: DocumentTitleSelection | undefined,
    previous: Doc<"aiTaskResults"> | null | undefined,
): Promise<{ documentTitle?: DocumentTitle; issue?: ProducerIssue }> {
    const recorded =
        previous?.output.kind === "documentary_qualification"
            ? previous.output.documentTitle
            : undefined;
    if (!documentTitleApplies(capture, source))
        return { documentTitle: recorded };
    if (selection === undefined) {
        if (previous) return { documentTitle: recorded };
        throw executionError("qualification_invalid", [
            {
                path: "documentTitle",
                expected:
                    'State the title the PDF gives itself, copied word for word from its opening: {"title": "<title>", "caseName": null}, {"title": null, "caseName": "X v. Y"}, or null when the opening shows no title.',
            },
        ]);
    }
    if (selection === null) return {};
    const accepted = await readDocumentTitle(db, capture, source, selection);
    // A stated part that was refused leaves the recorded one in place; null withdraws it.
    const title =
        accepted.documentTitle?.title ??
        (selection.title === null ? undefined : recorded?.title);
    const caseName =
        accepted.documentTitle?.caseName ??
        (selection.caseName === null ? undefined : recorded?.caseName);
    return {
        ...(title || caseName
            ? {
                  documentTitle: {
                      ...(title ? { title } : {}),
                      ...(caseName ? { caseName } : {}),
                  },
              }
            : {}),
        ...(accepted.issue ? { issue: accepted.issue } : {}),
    };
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
