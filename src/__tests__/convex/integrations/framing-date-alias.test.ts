import "@/__tests__/setup/public-dns";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { assert, expect, test, vi } from "vitest";
import {
    dispatchLookup,
    enqueueLookup,
    providerReceipts,
} from "@/__tests__/setup/framing-lookup";
import {
    secFiling,
    simulatePublisher,
} from "@/__tests__/setup/framing-publisher";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

vi.mock("@convex/sourceActions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@convex/sourceActions")>()),
    requestPinnedPublicSource: vi.fn(),
}));
restoreTestGlobalsAfterEach();

test("a public read uses known filing evidence for the date alias at a non-SEC URL", async () => {
    const url = "https://publisher.example/current-report";
    simulatePublisher(
        () =>
            new Response(
                '<meta property="article:published_time" content="2025-04-16"><p>Current report.</p>',
                { headers: { "content-type": "text/html" } },
            ),
    );
    const f = await enqueueLookup(url, 1, "read_public_context");
    await f.t.run((ctx) =>
        ctx.db.insert("sources", {
            runId: f.runId,
            canonicalUrl: url,
            title: "Current report",
            origin: "analyst_url",
            category: "analyst",
            dateEvidence: [
                {
                    kind: "filing",
                    value: "2025-04-15",
                    precision: "day",
                    origin: {
                        kind: "metadata",
                        label: "Filing date",
                        raw: "2025-04-15",
                    },
                },
            ],
            createdAt: Date.now(),
        }),
    );
    const result = await dispatchLookup(f);
    assert(result.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson).reference).toMatchObject({
        publishedAt: "2025-04-15T00:00:00.000Z",
        dates: {
            filing: { status: "known", evidence: [{ value: "2025-04-15" }] },
            publication: {
                status: "known",
                evidence: [{ value: "2025-04-16" }],
            },
        },
    });
    expect(requestPinnedPublicSource).toHaveBeenCalledOnce();
});

test("the directed framing definition does not admit the legacy verifier", async () => {
    const f = await enqueueLookup(
        secFiling,
        1,
        "verify_public_context",
        undefined,
        5,
    );
    expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toMatchObject({
        status: "completed",
        knownNotDispatched: true,
        outcome: { kind: "refused", code: "operation_not_allowed" },
    });
});

test("the legacy verifier reads both leads on one grant and attributes only the issuer filing's report date", async () => {
    const article = "https://publisher.example/current-report";
    const text =
        "Date of Report (Date of earliest event reported): April 9, 2025";
    const results = [
        { id: "filing", url: secFiling, title: "Issuer filing", text },
        { id: "article", url: article, title: "Quoted report", text },
    ];
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ results })),
    );
    const f = await enqueueLookup("issuer report");
    const outcome = await dispatchLookup(f);
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).toMatchObject({
        status: "observed",
        references: [
            {
                url: secFiling,
                dates: {
                    event: {
                        status: "known",
                        evidence: [
                            {
                                value: "2025-04-09",
                                origin: {
                                    kind: "metadata",
                                    label: "exa document: Date of Report (Date of earliest event reported)",
                                },
                            },
                        ],
                    },
                },
            },
            {
                url: article,
                dates: { event: { status: "unknown", evidence: [] } },
            },
        ],
    });
    expect(await providerReceipts(f)).toMatchObject([
        { operation: "framing_context_search", status: "succeeded" },
        { operation: "framing_context_read", status: "succeeded" },
    ]);
});
