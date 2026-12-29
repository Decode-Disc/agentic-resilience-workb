import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { filingTitle } from "@convex/domain/sourceTitle";
import { secFilingSearchResult } from "@convex/sourceDiscoveryActions";
import { afterEach, assert, expect, test, vi } from "vitest";
import { enqueueLookup } from "@/__tests__/setup/framing-lookup";
import {
    secFiling,
    secSubmissions,
    simulatePublisher,
} from "@/__tests__/setup/framing-publisher";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { pinnedLookup } from "@/__tests__/setup/public-dns";
import { seedSecFilingAcquisition } from "@/__tests__/setup/sources-mission";

afterEach(() => {
    pinnedLookup.mockReset();
    vi.clearAllMocks();
    vi.restoreAllMocks();
});

const filingDocument = new Response(
    "<html><body><p>The issuer filed this report.</p></body></html>",
    { headers: { "content-type": "text/html" } },
);

function serveFiling() {
    simulatePublisher((url) =>
        url.startsWith("https://data.sec.gov/")
            ? Response.json({
                  cik: "1373715",
                  name: "Fixture issuer",
                  tickers: ["NOW"],
                  exchanges: ["NYSE"],
                  filings: {
                      recent: {
                          accessionNumber: [],
                          form: [],
                          filingDate: [],
                          primaryDocument: [],
                      },
                  },
              })
            : filingDocument.clone(),
    );
}

/** The title the company's filing list gives the same filing. */
function listedTitle(
    form: string,
    filingDate: string,
    accession: string,
    items?: string,
) {
    return secFilingSearchResult(
        "1373715",
        {
            accessionNumber: accession,
            form,
            filingDate,
            primaryDocument: "filing.htm",
            items,
        },
        0,
        "fetch" as Id<"secFilingIndexFetches">,
    ).title;
}

async function readSuppliedFiling(
    options: Parameters<typeof seedSecFilingAcquisition>[0],
) {
    serveFiling();
    const f = await seedSecFilingAcquisition(options);
    expect(await f.execute()).toMatchObject({ kind: "success" });
    return f.t.run(async ({ db }) => ({
        source: await db.get(f.sourceId),
        capture: await db.query("sourceCaptures").unique(),
    }));
}

const supplied = { title: "www.sec.gov", secForm: undefined };

test.each([
    [
        "8-K",
        "1.01,7.01,9.01",
        "8-K · 2026-10-15 · Material agreement, Regulation FD disclosure",
    ],
    ["8-K/A", "2.02", "8-K/A · 2026-10-15 · Results of operations"],
    ["8-K", "9.01", "8-K · 2026-10-15"],
    ["8-K", "99.99", "8-K · 2026-10-15"],
    ["8-K", undefined, "8-K · 2026-10-15"],
    ["10-Q", "1.01", "10-Q · 2026-10-15"],
])("names the reported events of %s %s", (form, items, title) => {
    expect(
        filingTitle({
            form,
            day: "2026-10-15",
            accessionNumber: "0001373715-26-000001",
            items,
        }),
    ).toBe(title);
});

test("a filing listed or read at its address has the same title with its events", async () => {
    const { source } = await readSuppliedFiling({
        form: "8-K",
        items: "1.01,9.01",
        source: supplied,
    });
    const title = listedTitle(
        "8-K",
        "2026-02-01",
        "0001373715-26-000001",
        "1.01,9.01",
    );
    expect(title).toBe("8-K · 2026-02-01 · Material agreement");
    expect(source?.title).toBe(title);
});

test("an exhibit names the events, then its file", async () => {
    const { source } = await readSuppliedFiling({
        file: "ex99.htm",
        form: "8-K",
        items: "1.01,9.01",
        source: supplied,
    });
    expect(source?.title).toBe(
        "8-K · 2026-02-01 · Material agreement · ex99.htm",
    );
});

test("a supplied primary document takes the listed filing title and its form", async () => {
    const { source, capture } = await readSuppliedFiling({ source: supplied });
    const title = listedTitle("10-K", "2026-02-01", "0001373715-26-000001");
    expect(title).toBe("10-K · 2026-02-01");
    expect(source).toMatchObject({ title, secForm: "10-K" });
    expect(capture?.document).toEqual({ title, form: "10-K" });
});

test("a supplied exhibit names its file and takes no form", async () => {
    const { source, capture } = await readSuppliedFiling({
        file: "example-ex991.htm",
        source: supplied,
    });
    const title = "10-K · 2026-02-01 · example-ex991.htm";
    expect(source?.title).toBe(title);
    expect(source?.secForm).toBeUndefined();
    expect(capture?.document).toEqual({ title, form: null });
});

test("a title from a search stays while the form is recorded", async () => {
    const { source, capture } = await readSuppliedFiling({
        source: { title: "Issuer annual report", secForm: undefined },
    });
    expect(source).toMatchObject({
        title: "Issuer annual report",
        secForm: "10-K",
    });
    expect(capture?.document).toEqual({
        title: "Issuer annual report",
        form: "10-K",
    });
});

test("a filing the index does not know keeps the address title", async () => {
    const { source, capture } = await readSuppliedFiling({
        source: { ...supplied, secAccessionNumber: "000137371526000002" },
    });
    expect(source?.title).toBe("www.sec.gov");
    expect(source?.secForm).toBeUndefined();
    expect(capture?.document).toEqual({ title: "www.sec.gov", form: null });
});

test.each([
    ["primary document", "filing.htm", undefined, "8-K · 2025-04-15", "8-K"],
    ["exhibit", "other.htm", undefined, "8-K · 2025-04-15 · filing.htm", null],
    [
        "primary document of a reported event",
        "filing.htm",
        ["1.01,9.01"],
        "8-K · 2025-04-15 · Material agreement",
        "8-K",
    ],
])("framing titles a supplied filing address read as the %s", async (_case, primaryDocument, items, title, form) => {
    simulatePublisher((target) =>
        target === secSubmissions
            ? Response.json({
                  cik: "1818201",
                  name: "Fixture issuer",
                  tickers: ["FIX"],
                  exchanges: ["NYSE"],
                  filings: {
                      recent: {
                          accessionNumber: ["0000950170-25-000001"],
                          form: ["8-K"],
                          filingDate: ["2025-04-15"],
                          primaryDocument: [primaryDocument],
                          items,
                      },
                  },
              })
            : filingDocument.clone(),
    );
    const f = await enqueueLookup(secFiling, 2);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "acquire-sec-filing",
            input: { kind: "acquire_document", reference: secFiling },
        },
    );
    await dispatchFixtureOperation(f.t, { requestId, expectedGeneration: 1 });
    const result = await f.t.action(
        internal.sourceCaptureActions.acquireDocument,
        { requestId, expectedGeneration: 1, epoch: 1 },
    );
    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson).document).toMatchObject({
        title,
        form,
    });
    const source = await f.t.run(({ db }) =>
        db
            .query("sources")
            .withIndex("by_run_and_url", (q) =>
                q.eq("runId", f.runId).eq("canonicalUrl", secFiling),
            )
            .unique(),
    );
    expect(source?.title).toBe(title);
    expect(source?.secForm).toBe(form ?? undefined);
});
