import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { api, internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { extractObservedDestinations } from "@convex/integrations/evidenceNormalization";
import { MAX_HISTORICAL_SOURCE_CANDIDATES } from "@convex/resourcePolicy";
import { afterEach, assert, expect, test, vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import { simulatePublisher } from "@/__tests__/setup/framing-publisher";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { pinnedLookup } from "@/__tests__/setup/public-dns";
import {
    cloneFixtureCapture,
    dispatchSourcesOperation,
    rejectFixtureSource,
    seedCapturedSources,
} from "@/__tests__/setup/sources-mission";

afterEach(() => {
    pinnedLookup.mockReset();
    vi.restoreAllMocks();
});

const folder = "000137371526000001";
const sec = `https://www.sec.gov/Archives/edgar/data/1373715/${folder}/annual.htm`;
const copy = `https://mirror.example.com/filings/1373715/${folder}/document/annual.htm`;
const secondCopy = `https://investors.example.com/0001373715/0001373715-26-000001/annual.htm`;

type Fixture = Awaited<ReturnType<typeof seedCapturedSources>>;
type SecState = "read" | "unopened" | "failed";

/** A dossier that already lists the filing document at `url`. */
async function addKnown(
    f: Fixture,
    state: SecState,
    url = sec,
    origin: Doc<"sources">["origin"] = "sec",
) {
    return f.t.run(async (ctx) => {
        if (state === "read") {
            const { sourceId } = await cloneFixtureCapture(ctx, f, "known");
            await ctx.db.patch(sourceId, { canonicalUrl: url, origin });
            return sourceId;
        }
        const sourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId: f.runId,
            canonicalUrl: url,
            title: "Annual report",
            origin,
            category: "regulatory",
            secAccessionNumber: "0001373715-26-000001",
            secPrimaryDocument: "annual.htm",
            createdAt: 2,
        });
        if (state === "failed")
            await ctx.db.insert("sourceCaptures", {
                runId: f.runId,
                corpusRevisionId: f.corpusRevisionId,
                sourceId,
                executionGeneration: 4,
                captureKey: "failed-reading",
                requestInputHash: "failed-reading-input",
                status: "unavailable",
                requestedUrl: url,
                normalizerVersion: "test-v1",
                createdAt: 1,
                updatedAt: 1,
            });
        return sourceId;
    });
}

const published = (value: string) => ({
    kind: "publication" as const,
    precision: "day" as const,
    value,
    origin: {
        kind: "metadata" as const,
        label: "Exa search publishedDate",
        raw: value,
    },
});

function found(f: Fixture, urls: string[], origin: "exa" | "sec" = "exa") {
    return f.t.mutation(internal.sourceDiscovery.persistSearchResults, {
        runId: f.runId,
        corpusRevisionId: f.corpusRevisionId,
        executionGeneration: 4,
        operationKey: "discover:copies",
        searchResults: urls.map((canonicalUrl) => ({
            canonicalUrl,
            title: "Mirrored annual report",
            origin,
            category: "search_result",
            publishedDate: published("2026-06-18"),
        })),
    });
}

const stored = (f: Fixture, canonicalUrl: string) =>
    f.t.run(({ db }) =>
        db
            .query("sources")
            .withIndex("by_run_and_url", (q) =>
                q.eq("runId", f.runId).eq("canonicalUrl", canonicalUrl),
            )
            .unique(),
    );

test.each([
    "read",
    "unopened",
] as const)("a copy of a %s SEC filing document is returned as the known source", async (state) => {
    const f = await seedCapturedSources();
    const sourceId = await addKnown(f, state);
    const before = await stored(f, sec);

    const result = await found(f, [copy, secondCopy]);

    expect(result).toMatchObject({
        inserted: 0,
        total: 2,
        notAdded: 0,
        documents: [{ sourceId, status: "already_known", url: sec }],
    });
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]?.dates?.publication.status).toBe("unknown");
    expect(await stored(f, sec)).toEqual(before);
    expect(await stored(f, copy)).toBeNull();
});

test("a copy of a filing document whose SEC reading failed is added as a public fallback", async () => {
    const f = await seedCapturedSources();
    await addKnown(f, "failed");

    expect(await found(f, [copy])).toMatchObject({
        inserted: 1,
        documents: [{ status: "new", url: copy }],
    });
    expect(await stored(f, copy)).toMatchObject({ origin: "exa" });
});

test("a copy of an excluded filing document is not added, even after a failed reading", async () => {
    const f = await seedCapturedSources();
    const sourceId = await addKnown(f, "failed");
    await rejectFixtureSource({ ...f, sourceId }, "exclude-filing");

    expect(await found(f, [copy])).toMatchObject({
        inserted: 0,
        documents: [{ sourceId, status: "already_known", url: sec }],
    });
});

const otherFiler = (url: string) => url.replace("/1373715/", "/999999/");

test.each([
    ["the dossier company", copy, sec, "sec"],
    ["another filer", otherFiler(copy), otherFiler(sec), "exa"],
] as const)("the SEC address of %s is added beside a copy that is already known", async (_filer, known, address, origin) => {
    const f = await seedCapturedSources();
    await addKnown(f, "read", known, "exa");

    expect(await found(f, [address], origin)).toMatchObject({
        inserted: 1,
        documents: [{ status: "new", url: address }],
    });
    expect(await stored(f, known)).toMatchObject({ origin: "exa" });
});

test("two copies of one filing found together make one source", async () => {
    const f = await seedCapturedSources();

    const result = await found(f, [copy, secondCopy]);

    expect(result).toMatchObject({
        inserted: 1,
        documents: [{ status: "new", url: copy }],
    });
    expect(result.documents).toHaveLength(1);
});

test.each([
    ["another file", copy.replace("annual.htm", "exhibit.htm")],
    ["another accession", copy.replace(folder, "000137371525000001")],
])("a filing document at %s is added", async (_case, url) => {
    const f = await seedCapturedSources();
    await addKnown(f, "read");

    expect(await found(f, [url])).toMatchObject({
        inserted: 1,
        documents: [{ status: "new", url }],
    });
});

test("a copy of a known document does not count against a full dossier", async () => {
    const f = await seedCapturedSources();
    await addKnown(f, "unopened");
    await f.t.run(async ({ db }) => {
        for (let i = 2; i < MAX_HISTORICAL_SOURCE_CANDIDATES; i++)
            await db.insert("sources", {
                dateEvidence: [],
                runId: f.runId,
                canonicalUrl: `https://example.com/${i}`,
                title: `Candidate ${i}`,
                origin: "exa",
                category: "search_result",
                createdAt: 1,
            });
    });

    const result = await f.t.mutation(
        internal.sourceDiscovery.persistSearchResults,
        {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            preparationId: undefined,
            executionGeneration: 4,
            operationKey: "discover:full",
            searchResults: [copy, "https://example.com/extra"].map((url) => ({
                canonicalUrl: url,
                title: url,
                origin: "exa" as const,
                category: "search_result",
            })),
        },
    );

    expect(result).toMatchObject({ inserted: 0, notAdded: 1 });
    expect(result.documents).toMatchObject([{ url: sec }]);
});

/** A read page that links to the copy, and the request to open that link. */
async function linkToCopy(f: Fixture) {
    await f.t.run((ctx) =>
        ctx.db.patch(f.captureId, {
            observedDestinations: extractObservedDestinations(
                `<a href="${copy}">Annual report</a>`,
                "https://example.com",
            ),
        }),
    );
    const enqueue = (
        cause: string,
        input: Parameters<typeof dispatchReference>[1],
    ) => dispatchReference(f, input, cause);
    const read = await dispatchFixtureOperation(f.t, {
        requestId: await enqueue("observe-link", {
            kind: "read_in_context",
            reference: documentaryReference({
                issuer: "capture",
                captureId: f.captureId,
            }),
        }),
        expectedGeneration: 4,
    });
    assert(read.kind === "success", JSON.stringify(read));
    const [link] = JSON.parse(read.valueJson).observedDestinations;
    const open = async (cause: string) => ({
        requestId: await enqueue(cause, {
            kind: "acquire_document",
            reference: link.acquisitionReference,
        }),
        expectedGeneration: 4,
    });
    return open;
}

function dispatchReference(
    f: Fixture,
    input:
        | { kind: "read_in_context"; reference: string }
        | { kind: "acquire_document"; reference: string },
    cause: string,
) {
    return f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause,
        input,
    });
}

const requestOf = (f: Fixture, requestId: Id<"agentOperationRequests">) =>
    f.t.run(({ db }) => db.get(requestId));

function refuseSecReading() {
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
            : new Response(null, { status: 403 }),
    );
}

test("a link to a copy reads the known SEC source and keeps that target when its reading fails", async () => {
    const f = await seedCapturedSources();
    rateLimiterTest.register(f.t);
    const sourceId = await addKnown(f, "unopened");
    const open = await linkToCopy(f);
    refuseSecReading();

    const first = await open("open-link");
    expect(await requestOf(f, first.requestId)).toMatchObject({
        pin: { target: { canonicalUrl: sec } },
    });
    expect(await dispatchSourcesOperation(f.t, first)).toMatchObject({
        kind: "unavailable",
        code: "source_read_unavailable",
    });
    expect(await stored(f, copy)).toBeNull();
    const captures = () =>
        f.t.run(({ db }) =>
            db
                .query("sourceCaptures")
                .withIndex("by_source_and_updated_at", (q) =>
                    q.eq("sourceId", sourceId),
                )
                .collect(),
        );
    expect(await captures()).toMatchObject([{ status: "unavailable" }]);
    // The settled request still resolves to the document it was admitted for.
    expect(await dispatchFixtureOperation(f.t, first)).toMatchObject({
        kind: "unavailable",
        code: "source_read_unavailable",
    });

    // Asking for the link again takes the copy as a fallback.
    const second = await open("open-link-again");
    expect(await requestOf(f, second.requestId)).toMatchObject({
        pin: { target: { canonicalUrl: copy } },
    });
});

test("a link to a copy of an excluded filing document is refused", async () => {
    const f = await seedCapturedSources();
    const sourceId = await addKnown(f, "unopened");
    await rejectFixtureSource({ ...f, sourceId }, "exclude-filing");
    const open = await linkToCopy(f);

    const request = await open("open-excluded");
    expect(await dispatchFixtureOperation(f.t, request)).toMatchObject({
        code: "source_rejected",
    });
});

test("a link admitted before the SEC source was known still stores the page it shows", async () => {
    const f = await seedCapturedSources();
    const open = await linkToCopy(f);
    const request = await open("open-before-sec");
    await addKnown(f, "unopened");
    pinnedLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    simulatePublisher(() => new Response("The annual report text."));

    expect(await dispatchSourcesOperation(f.t, request)).toMatchObject({
        kind: "success",
    });
    expect(await stored(f, copy)).toMatchObject({
        category: "observed_destination",
    });
    await expect(
        f.t
            .withIdentity({ subject: f.userId })
            .query(api.sourcesWorkspace.listSources, { runId: f.runId }),
    ).resolves.toEqual(
        expect.arrayContaining([expect.objectContaining({ url: copy })]),
    );
});
