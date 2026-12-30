import { internal } from "@convex/_generated/api";
import {
    type documentTitleSelectionValidator,
    evaluateDocumentTitle,
    rebuildOpening,
} from "@convex/domain/documentTitle";
import {
    extractPassagesFromNormalizedText,
    sha256Hex,
} from "@convex/domain/sourcePassages";
import { SOURCE_RETRIEVAL_VERSION } from "@convex/domain/sourceRetrievalPolicy";
import type { qualificationSubmissionInput } from "@convex/domain/sourcesContracts";
import type { Infer } from "convex/values";
import { assert, expect, test, vi } from "vitest";
import {
    documentaryControlFixture,
    mockControlReply,
} from "@/__tests__/setup/documentary-control";
import { dispatchSourcesOperation } from "@/__tests__/setup/sources-mission";

const OPENING =
    "**Annual Report 2025**\nServiceNow describes workflow software.";

type Fixture = Awaited<ReturnType<typeof documentaryControlFixture>>;
type DocumentTitle = Infer<typeof documentTitleSelectionValidator>;
type Submission = Infer<typeof qualificationSubmissionInput>;

async function pdfFixture(
    text = OPENING,
    sourceTitle = "Wrong search result title",
) {
    const f = await documentaryControlFixture("context", text);
    mockControlReply("context_only");
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.captureId, {
            documentFormat: "pdf",
            document: { title: "Capture's own title", form: null },
        });
        await ctx.db.patch(f.sourceId, { title: sourceTitle });
    });
    return f;
}

async function submit(
    f: Fixture,
    cause: string,
    documentTitle?: DocumentTitle,
    change: Partial<Pick<Submission, "expectedTaskId" | "changes">> = {},
) {
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause,
            input: {
                ...f.input,
                ...change,
                producer: { state: "not_established" },
                ...(documentTitle !== undefined ? { documentTitle } : {}),
            },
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

async function sourceTitle(f: Fixture) {
    return f.t.run(async (ctx) => (await ctx.db.get(f.sourceId))?.title);
}

async function captureDocumentTitle(f: Fixture) {
    return f.t.run(
        async (ctx) => (await ctx.db.get(f.captureId))?.document?.title,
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

test("an accepted title replaces the wrong search title and leaves the capture's title untouched", async () => {
    const f = await pdfFixture();
    const outcome = await submit(f, "first", {
        title: "Annual Report 2025",
        caseName: null,
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).not.toHaveProperty("titleIssue");
    expect(await sourceTitle(f)).toBe("Annual Report 2025");
    expect(await captureDocumentTitle(f)).toBe("Capture's own title");
    const [task] = await qualifications(f);
    expect(task?.output.documentTitle).toEqual({
        title: "Annual Report 2025",
    });
    expect(controlCalls()).toBe(1);
});

test("markdown marks and line breaks between the words are accepted", async () => {
    const f = await pdfFixture(
        "| United   States |\n| *District* Court |\nWorkflow records.",
    );
    const outcome = await submit(f, "first", {
        title: "United\nStates District Court",
        caseName: null,
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).not.toHaveProperty("titleIssue");
    expect(await sourceTitle(f)).toBe("United States District Court");
    const [task] = await qualifications(f);
    expect(task?.output.documentTitle).toEqual({
        title: "United States District Court",
    });
});

test("a title absent from the opening but present later is reported while contributions are saved", async () => {
    const text = `${"Workflow note line.\n".repeat(450)}Hidden Late Title 2025\nWorkflow conclusion.`;
    const f = await pdfFixture(text);
    const outcome = await submit(f, "late-title", {
        title: "Hidden Late Title 2025",
        caseName: null,
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const receipt = JSON.parse(outcome.valueJson);
    expect(receipt.titleIssue).toMatchObject({ path: "documentTitle.title" });
    expect(receipt.titleIssue.expected).toContain("Nothing more is needed");
    expect(receipt.effectiveContributions).toEqual([
        expect.objectContaining({ permittedUse: "context_only" }),
    ]);
    expect(controlCalls()).toBe(1);
    const [task] = await qualifications(f);
    expect(task?.output.contributions).toHaveLength(1);
    expect(task?.output.documentTitle).toBeUndefined();
    expect(await sourceTitle(f)).toBe("Wrong search result title");
});

test.each([
    { title: "", accepted: false },
    { title: "x".repeat(301), accepted: false },
    { title: "Soft", accepted: false },
    { title: "Annual Report 2025", accepted: true },
])("a title $title is accepted only as a whole word within 300 characters: $accepted", async ({
    title,
    accepted,
}) => {
    const f = await pdfFixture();
    const outcome = await submit(f, "title", { title, caseName: null });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const receipt = JSON.parse(outcome.valueJson);
    if (!accepted) {
        expect(receipt.titleIssue).toMatchObject({
            path: "documentTitle.title",
        });
        expect(await sourceTitle(f)).toBe("Wrong search result title");
        return;
    }
    expect(receipt).not.toHaveProperty("titleIssue");
    expect(await sourceTitle(f)).toBe(title);
});

test("an accepted case name is shown beside the title; an unsupported correction keeps it and gives the reason", async () => {
    const f = await pdfFixture(
        "ALPHA CORP. v. BETA LLC\nOpinion on workflow licensing.",
        "Docket entry",
    );
    const first = await submit(f, "court", {
        title: "Opinion on workflow licensing",
        caseName: "ALPHA CORP. v. BETA LLC",
    });
    assert(first.kind === "success", JSON.stringify(first));
    expect(JSON.parse(first.valueJson)).not.toHaveProperty("titleIssue");
    expect(await sourceTitle(f)).toBe(
        "Opinion on workflow licensing · ALPHA CORP. v. BETA LLC",
    );
    const [accepted] = await qualifications(f);
    expect(accepted?.output.documentTitle).toEqual({
        title: "Opinion on workflow licensing",
        caseName: "ALPHA CORP. v. BETA LLC",
    });

    const second = await submit(
        f,
        "wrong-case",
        {
            title: "Opinion on workflow licensing",
            caseName: "GAMMA INC. vs DELTA CO.",
        },
        await unchangedCorrection(f),
    );
    assert(second.kind === "success", JSON.stringify(second));
    expect(JSON.parse(second.valueJson).titleIssue).toMatchObject({
        path: "documentTitle.caseName",
    });
    const saved = await qualifications(f);
    expect(saved.at(-1)?.output.documentTitle).toEqual({
        title: "Opinion on workflow licensing",
        caseName: "ALPHA CORP. v. BETA LLC",
    });
    expect(await sourceTitle(f)).toBe(
        "Opinion on workflow licensing · ALPHA CORP. v. BETA LLC",
    );
    expect(controlCalls()).toBe(1);
});

test("the first qualification of a PDF without a title statement is refused before any control", async () => {
    const f = await pdfFixture();
    const before = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(await submit(f, "refused")).toMatchObject({
        code: "qualification_invalid",
        issues: [expect.objectContaining({ path: "documentTitle" })],
    });
    expect(controlCalls()).toBe(0);
    expect(await qualifications(f)).toEqual([]);
    const after = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(after?.sourcesMission).toEqual(before?.sourcesMission);
});

test("null records no title and no issue", async () => {
    const f = await pdfFixture();
    const outcome = await submit(f, "null-title", null);
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).not.toHaveProperty("titleIssue");
    const [task] = await qualifications(f);
    expect(task?.output.documentTitle).toBeUndefined();
    expect(await sourceTitle(f)).toBe("Wrong search result title");
});

test("an HTML document and an SEC filing ignore the field", async () => {
    const html = await documentaryControlFixture("context", OPENING);
    mockControlReply("context_only");
    const htmlRequestId = await html.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: html.missionId,
            expectedGeneration: 4,
            cause: "html",
            input: {
                ...html.input,
                documentTitle: { title: "Annual Report 2025", caseName: null },
            },
        },
    );
    const htmlResult = await dispatchSourcesOperation(html.t, {
        requestId: htmlRequestId,
        expectedGeneration: 4,
    });
    assert(htmlResult.kind === "success", JSON.stringify(htmlResult));
    expect(JSON.parse(htmlResult.valueJson)).not.toHaveProperty("titleIssue");
    const [htmlTask] = await qualifications(html);
    expect(htmlTask?.output.documentTitle).toBeUndefined();

    const sec = await pdfFixture();
    await sec.t.run((ctx) => ctx.db.patch(sec.sourceId, { secForm: "10-K" }));
    const secOutcome = await submit(sec, "sec", {
        title: "Annual Report 2025",
        caseName: null,
    });
    assert(secOutcome.kind === "success", JSON.stringify(secOutcome));
    expect(JSON.parse(secOutcome.valueJson)).not.toHaveProperty("titleIssue");
    const [secTask] = await qualifications(sec);
    expect(secTask?.output.documentTitle).toBeUndefined();
});

test("a correction that omits the title keeps the recorded title", async () => {
    const f = await pdfFixture();
    await submit(f, "first", { title: "Annual Report 2025", caseName: null });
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
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const [first, second] = await qualifications(f);
    expect(second?.output.version).toBe(2);
    expect(second?.output.documentTitle).toEqual(first?.output.documentTitle);
    expect(await sourceTitle(f)).toBe("Annual Report 2025");
});

test("a title-only correction saves a new version without a second control", async () => {
    const f = await pdfFixture(
        "**Annual Report 2025**\n**ServiceNow Workflow Overview**\nServiceNow describes workflow software.",
    );
    await submit(f, "first", { title: "Annual Report 2025", caseName: null });
    const outcome = await submit(
        f,
        "title-only",
        { title: "ServiceNow Workflow Overview", caseName: null },
        await unchangedCorrection(f),
    );
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(controlCalls()).toBe(1);
    const [first, second] = await qualifications(f);
    expect(second?.output).toMatchObject({
        version: 2,
        previousTaskId: first?.id,
        controlTaskId: first?.output.controlTaskId,
        documentTitle: { title: "ServiceNow Workflow Overview" },
    });
    expect(await sourceTitle(f)).toBe("ServiceNow Workflow Overview");
});

test("a receipt rebuilt after an interruption gives the same title issue", async () => {
    const f = await pdfFixture();
    const outcome = await submit(f, "first", {
        title: "Not In The Opening",
        caseName: null,
    });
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
    expect(JSON.parse(rebuilt.valueJson)).toHaveProperty("titleIssue");
    expect(controlCalls()).toBe(1);
});

test("overlapping indexed passages still rebuild the opening", async () => {
    const f = await pdfFixture();
    await f.t.run(async (ctx) => {
        const capture = await ctx.db.get(f.captureId);
        const passage = await ctx.db.get(f.passage._id);
        assert(capture?.contentHash && passage);
        const quotation = f.text.slice(0, 24);
        await ctx.db.insert("sourceSearchPassages", {
            scopeKey: passage.scopeKey,
            captureId: f.captureId,
            sourceId: f.sourceId,
            contentHash: capture.contentHash,
            policyVersion: passage.policyVersion,
            order: 9999,
            startOffset: 0,
            endOffset: quotation.length,
            quotation,
            quotationHash: sha256Hex(quotation),
            headingPath: [],
            searchText: quotation,
        });
    });
    const outcome = await submit(f, "overlap", {
        title: "Annual Report 2025",
        caseName: null,
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).not.toHaveProperty("titleIssue");
    expect(await sourceTitle(f)).toBe("Annual Report 2025");
});

test("a withdrawn title gives back the capture's title, and later corrections may omit it", async () => {
    const f = await pdfFixture();
    await submit(f, "first", { title: "Annual Report 2025", caseName: null });
    const withdrawn = await submit(
        f,
        "withdrawn",
        null,
        await unchangedCorrection(f),
    );
    assert(withdrawn.kind === "success", JSON.stringify(withdrawn));
    expect(await sourceTitle(f)).toBe("Capture's own title");
    const [, latest] = await qualifications(f);
    assert(latest);
    expect(latest.output.documentTitle).toBeUndefined();
    const [contribution] = latest.output.contributions;
    const [change] = f.input.changes;
    assert(contribution && change);
    const omitted = await submit(f, "omitted", undefined, {
        expectedTaskId: latest.id,
        changes: [
            {
                contributionId: contribution.id,
                expectedVersion: contribution.version,
                contribution: {
                    ...change.contribution,
                    statement: "Workflow software is described for teams.",
                },
            },
        ],
    });
    assert(omitted.kind === "success", JSON.stringify(omitted));
    expect(await sourceTitle(f)).toBe("Capture's own title");
});

/** The opening rebuilt from the passages the real index makes of a text. */
function indexedOpening(text: string) {
    return rebuildOpening(
        extractPassagesFromNormalizedText({
            text,
            canonicalUrl: "https://example.com/report.pdf",
            sourceVersionHash: "test",
            preparationVersion: SOURCE_RETRIEVAL_VERSION,
        }).map(({ locator, exactQuotation, headingPath }) => ({
            startOffset: locator.startOffset,
            quotation: exactQuotation,
            headingPath: headingPath ?? [],
        })),
    );
}

test.each([
    {
        title: "Workflow Systems: North America Edition",
        text: "# Workflow Systems:\n\n## North America Edition\n\nFirst paragraph.\n\nSecond paragraph.",
        accepted: true,
    },
    {
        title: "Market Outlook",
        text: "Cover note.\n\n# Market Outlook\n\nFirst paragraph.",
        accepted: true,
    },
    {
        title: "Market Outlook Risks",
        text: "# Market Outlook\n\n## Demand\n\nFirst paragraph.\n\n## Risks\n\nSecond paragraph.",
        accepted: false,
    },
])("a title written as headings is read where the document writes them: $title", ({
    title,
    text,
    accepted,
}) => {
    const result = evaluateDocumentTitle(indexedOpening(text), {
        title,
        caseName: null,
    });
    expect(result.documentTitle).toEqual(accepted ? { title } : undefined);
});

test("a court opinion headed only by the court's name records its case name alone", async () => {
    const f = await pdfFixture(
        "# United States Court of Appeals For the Seventh Circuit\n\nCCC Intelligent Solutions Inc. v. Tractable Inc.\nOpinion on workflow licensing.",
    );
    const outcome = await submit(f, "case-only", {
        title: null,
        caseName: "CCC Intelligent Solutions Inc. v. Tractable Inc.",
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).not.toHaveProperty("titleIssue");
    const [task] = await qualifications(f);
    expect(task?.output.documentTitle).toEqual({
        caseName: "CCC Intelligent Solutions Inc. v. Tractable Inc.",
    });
    expect(await sourceTitle(f)).toBe(
        "CCC Intelligent Solutions Inc. v. Tractable Inc.",
    );
});

test("a case name with several parties on one side keeps the first party of each side", async () => {
    const f = await pdfFixture(
        "LaTrenda Burries, Gloribel Garcia, and Katleen Saturné v. CCC Intelligent Solutions Inc.; CCC Intelligent Solutions Holdings Inc.\nComplaint about workflow licensing.",
    );
    const outcome = await submit(f, "complaint", {
        title: null,
        caseName:
            "LaTrenda Burries, Gloribel Garcia, and Katleen Saturné v. CCC Intelligent Solutions Inc.; CCC Intelligent Solutions Holdings Inc.",
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).not.toHaveProperty("titleIssue");
    const [task] = await qualifications(f);
    expect(task?.output.documentTitle).toEqual({
        caseName:
            "LaTrenda Burries, Gloribel Garcia, and Katleen Saturné v. CCC Intelligent Solutions Inc.",
    });
    expect(await sourceTitle(f)).toBe(
        "LaTrenda Burries, Gloribel Garcia, and Katleen Saturné v. CCC Intelligent Solutions Inc.",
    );
});

test("a case name whose second side is not in the opening names that side and asks for the first parties", async () => {
    const f = await pdfFixture(
        "ALPHA CORP. v. BETA LLC\nOpinion on workflow licensing.",
    );
    const outcome = await submit(f, "wrong-side", {
        title: null,
        caseName: "ALPHA CORP. v. GAMMA INC.",
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const receipt = JSON.parse(outcome.valueJson);
    expect(receipt.titleIssue).toMatchObject({
        path: "documentTitle.caseName",
    });
    expect(receipt.titleIssue.expected).toContain(
        "second side is not written that way in the opening",
    );
    expect(receipt.titleIssue.expected).toContain(
        "Resubmit one observed contribution unchanged with the first party of each side",
    );
    const [task] = await qualifications(f);
    expect(task?.output.documentTitle).toBeUndefined();
});

test("a refused title no longer discards a valid case name", async () => {
    const f = await pdfFixture(
        "ALPHA CORP. v. BETA LLC\nOpinion on workflow licensing.",
    );
    const outcome = await submit(f, "partial-title", {
        title: "Invented Title",
        caseName: "ALPHA CORP. v. BETA LLC",
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const receipt = JSON.parse(outcome.valueJson);
    expect(receipt.titleIssue).toMatchObject({ path: "documentTitle.title" });
    const [task] = await qualifications(f);
    expect(task?.output.documentTitle).toEqual({
        caseName: "ALPHA CORP. v. BETA LLC",
    });
    expect(await sourceTitle(f)).toBe("ALPHA CORP. v. BETA LLC");
});

test("a title refused together with an invalid case name records nothing", async () => {
    const f = await pdfFixture();
    const outcome = await submit(f, "both-invalid", {
        title: "Not In The Opening",
        caseName: "X v. Y",
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson).titleIssue).toMatchObject({
        path: "documentTitle.title",
    });
    const [task] = await qualifications(f);
    expect(task?.output.documentTitle).toBeUndefined();
    expect(await sourceTitle(f)).toBe("Wrong search result title");
});

test("a title refused on a correction keeps the previously recorded title", async () => {
    const f = await pdfFixture();
    await submit(f, "first", { title: "Annual Report 2025", caseName: null });
    const outcome = await submit(
        f,
        "refused-correction",
        { title: "Invented Title", caseName: null },
        await unchangedCorrection(f),
    );
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson).titleIssue).toMatchObject({
        path: "documentTitle.title",
    });
    const saved = await qualifications(f);
    expect(saved.at(-1)?.output.documentTitle).toEqual({
        title: "Annual Report 2025",
    });
    expect(await sourceTitle(f)).toBe("Annual Report 2025");
});

test("a case name refused for its length says so", () => {
    const party = `ALPHA ${"X".repeat(300)}`;
    expect(
        evaluateDocumentTitle(`${party} v. BETA LLC`, {
            title: null,
            caseName: `${party} v. BETA LLC`,
        }).issue?.expected,
    ).toContain("is longer than 300 characters");
});
