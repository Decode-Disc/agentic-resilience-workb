import { getEventListeners } from "node:events";
import { internal } from "@convex/_generated/api";
import {
    createSecCompanyResolver,
    parseSubmissionsFile,
} from "@convex/integrations/sec";
import { PROVIDER_RECOVERY_COOLDOWN_MS } from "@convex/resourcePolicy";
import schema from "@convex/schema";
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";

const issuerSubmission = {
    cik: "0001818201",
    name: "Fixture issuer",
    tickers: ["FIX"],
    exchanges: ["Nasdaq"],
};

const recentFilingColumns = {
    accessionNumber: ["0001818201-24-000011", "0001818201-24-000010"],
    form: ["8-K", "10-K"],
    filingDate: ["2024-03-01", "2024-02-29"],
    primaryDocument: ["report.htm", "annual.htm"],
};

const recentSubmission = {
    ...issuerSubmission,
    filings: { recent: recentFilingColumns },
};

describe("parseSubmissionsFile", () => {
    const expected = { kind: "recent", cik: "1818201" } as const;

    test("parses the company and complete filing metadata from a recent file", () => {
        expect(parseSubmissionsFile(recentSubmission, expected)).toEqual({
            company: {
                cik: "1818201",
                legalName: "Fixture issuer",
                ticker: "FIX",
                exchange: "NASDAQ",
                investorRelationsUrl: undefined,
                websiteUrl: undefined,
                websiteUrlSource: undefined,
            },
            rows: [
                {
                    accessionNumber: "0001818201-24-000011",
                    form: "8-K",
                    filingDate: "2024-03-01",
                    primaryDocument: "report.htm",
                },
                {
                    accessionNumber: "0001818201-24-000010",
                    form: "10-K",
                    filingDate: "2024-02-29",
                    primaryDocument: "annual.htm",
                },
            ],
            annexes: [],
            conflictingAccessions: [],
        });
    });

    test.each([
        {
            scenario: "a column has a different length",
            recent: { ...recentFilingColumns, form: ["8-K"] },
        },
        {
            scenario: "a required column is missing",
            recent: {
                accessionNumber: recentFilingColumns.accessionNumber,
                form: recentFilingColumns.form,
                filingDate: recentFilingColumns.filingDate,
            },
        },
        {
            scenario: "an accession is malformed",
            recent: {
                ...recentFilingColumns,
                accessionNumber: [
                    "0001818201-24-000011",
                    "0001818201-24000010",
                ],
            },
        },
    ])("rejects the filing list and keeps the company when $scenario", ({
        recent,
    }) => {
        expect(
            parseSubmissionsFile(
                { ...issuerSubmission, filings: { recent } },
                expected,
            ),
        ).toMatchObject({
            company: { cik: "1818201", legalName: "Fixture issuer" },
            rows: [],
            conflictingAccessions: [],
            filingsError: "sec_submissions_malformed",
        });
    });

    test("keeps the events SEC reports for a filing when it gives a nonempty string", () => {
        const parsed = parseSubmissionsFile(
            {
                ...issuerSubmission,
                filings: {
                    recent: {
                        accessionNumber: [
                            "0001818201-24-000012",
                            "0001818201-24-000011",
                            "0001818201-24-000010",
                        ],
                        form: ["8-K", "10-K", "8-K"],
                        filingDate: ["2024-03-02", "2024-03-01", "2024-02-29"],
                        primaryDocument: ["a.htm", "b.htm", "c.htm"],
                        items: ["1.01,9.01", "", 2.02],
                    },
                },
            },
            expected,
        );
        expect(parsed.rows.map((row) => row.items)).toEqual([
            "1.01,9.01",
            undefined,
            undefined,
        ]);
    });

    test.each([
        { column: "absent", recent: recentFilingColumns },
        {
            column: "shorter",
            recent: { ...recentFilingColumns, items: ["1.01"] },
        },
    ])("an $column events column leaves every filing listed", ({ recent }) => {
        const parsed = parseSubmissionsFile(
            { ...issuerSubmission, filings: { recent } },
            expected,
        );
        expect(parsed.rows).toEqual([
            {
                accessionNumber: "0001818201-24-000011",
                form: "8-K",
                filingDate: "2024-03-01",
                primaryDocument: "report.htm",
            },
            {
                accessionNumber: "0001818201-24-000010",
                form: "10-K",
                filingDate: "2024-02-29",
                primaryDocument: "annual.htm",
            },
        ]);
        expect(parsed.filingsError).toBeUndefined();
    });

    test("excludes a conflicting accession while keeping unrelated filings", () => {
        const parsed = parseSubmissionsFile(
            {
                ...issuerSubmission,
                filings: {
                    recent: {
                        accessionNumber: [
                            "0001818201-24-000011",
                            "0001818201-24-000010",
                            "000181820124000011",
                        ],
                        form: ["8-K", "10-K", "8-K"],
                        filingDate: ["2024-03-01", "2024-02-29", "2024-03-02"],
                        primaryDocument: [
                            "report.htm",
                            "annual.htm",
                            "report.htm",
                        ],
                    },
                },
            },
            expected,
        );
        expect(parsed.rows.map((row) => row.accessionNumber)).toEqual([
            "0001818201-24-000010",
        ]);
        expect(parsed.conflictingAccessions).toEqual(["0001818201-24-000011"]);
        expect(parsed.filingsError).toBeUndefined();
    });

    test.each([
        {
            field: "calendar date",
            recent: {
                ...recentFilingColumns,
                filingDate: ["2024-02-30", "2024-02-29"],
            },
        },
        {
            field: "form",
            recent: { ...recentFilingColumns, form: [" ", "10-K"] },
        },
        {
            field: "primary document",
            recent: {
                ...recentFilingColumns,
                primaryDocument: ["", "annual.htm"],
            },
        },
    ])("omits a row with an invalid $field", ({ recent }) => {
        const parsed = parseSubmissionsFile(
            { ...issuerSubmission, filings: { recent } },
            expected,
        );
        expect(parsed.rows.map((row) => row.accessionNumber)).toEqual([
            "0001818201-24-000010",
        ]);
        expect(parsed.filingsError).toBeUndefined();
    });

    test("admits unique annexes with the recent file's CIK and a valid date range", () => {
        const annex = {
            name: "CIK0001818201-submissions-001.json",
            filingFrom: "2019-01-02",
            filingTo: "2022-12-01",
        };
        const parsed = parseSubmissionsFile(
            {
                ...recentSubmission,
                filings: {
                    ...recentSubmission.filings,
                    files: [
                        {
                            ...annex,
                            name: "CIK0000320193-submissions-001.json",
                        },
                        {
                            ...annex,
                            name: "CIK0001818201-submissions-002.json",
                            filingFrom: "2023-01-01",
                        },
                        { ...annex, filingCount: 614 },
                        annex,
                    ],
                },
            },
            expected,
        );
        expect(parsed.annexes).toEqual([annex]);
        expect(parsed.rows).toHaveLength(2);
    });

    test("rejects a recent file for a different CIK", () => {
        expect(() =>
            parseSubmissionsFile(recentSubmission, {
                kind: "recent",
                cik: "320193",
            }),
        ).toThrow("sec_identity_mismatch");
    });

    test("reads a flat annex without a company identity", () => {
        // Synthetic fixture based on the documented annex shape, not a live capture.
        const annex = {
            accessionNumber: ["0001818201-20-000010"],
            form: ["10-K"],
            filingDate: ["2020-02-28"],
            reportDate: ["2019-12-31"],
            primaryDocument: ["annual.htm"],
        };
        expect(parseSubmissionsFile(annex, { kind: "annex" })).toEqual({
            rows: [
                {
                    accessionNumber: "0001818201-20-000010",
                    form: "10-K",
                    filingDate: "2020-02-28",
                    primaryDocument: "annual.htm",
                },
            ],
            annexes: [],
            conflictingAccessions: [],
        });
    });
});

describe("createSecCompanyResolver", () => {
    const filingUrl =
        "https://www.sec.gov/Archives/edgar/data/1818201/000181820124000010/annual.htm";

    test("shares one company list across independently configured fetch functions", async () => {
        const dependencies = {
            now: () => 1_000,
            recordAttempt: async () => ({ shouldExecute: true }),
        };
        const first = createSecCompanyResolver({
            ...dependencies,
            fetch: async () =>
                Response.json({
                    fields: ["cik", "name", "ticker", "exchange"],
                    data: [[1818201, "Fixture Company", "FIX", "NYSE"]],
                }),
        });
        const secondFetch = vi.fn(async () => {
            throw new Error("Company list should already be available");
        });
        const second = createSecCompanyResolver({
            ...dependencies,
            fetch: secondFetch,
        });
        const expected = [expect.objectContaining({ ticker: "FIX" })];
        expect(await first.search("FIX")).toEqual(expected);
        expect(await second.search("FIX")).toEqual(expected);
        expect(secondFetch).not.toHaveBeenCalled();
    });

    test.each([
        408, 501,
    ])("SEC filing HTTP %s only retries a confirmed transient response", async (status) => {
        const filingHtml = "<p>Annual report</p>";
        const external = vi
            .fn()
            .mockResolvedValueOnce(new Response(null, { status }))
            .mockResolvedValueOnce(new Response(filingHtml));
        const resolver = createSecCompanyResolver({
            fetch: external,
            now: () => 1_000,
            recordAttempt: async (attempt) => ({
                shouldExecute: attempt.status === "started",
                retryAt: 1_000,
            }),
        });
        if (status === 408) {
            await expect(
                resolver.retrieveDocumentHtml(filingUrl),
            ).resolves.toBe(filingHtml);
            expect(external).toHaveBeenCalledTimes(2);
        } else {
            await expect(
                resolver.retrieveDocumentHtml(filingUrl),
            ).rejects.toThrow("501");
            expect(external).toHaveBeenCalledOnce();
        }
    });

    test("waits again when the server still sees one millisecond of cooldown", async () => {
        vi.useFakeTimers();
        try {
            const t = convexTest(schema, import.meta.glob("/convex/**/*.ts"));
            const dispatches: number[] = [];
            const resolver = createSecCompanyResolver({
                fetch: async () => {
                    dispatches.push(Date.now());
                    if (dispatches.length === 1)
                        return new Response(null, { status: 503 });
                    return Response.json({
                        fields: ["cik", "name", "ticker", "exchange"],
                        data: [[1818201, "Fixture Company", "FIX", "NYSE"]],
                    });
                },
                now: () => Date.now() + 1,
                recordAttempt: (attempt) =>
                    t.mutation(internal.providerCalls.recordAttempt, {
                        service: "sec",
                        ...attempt,
                    }),
            });
            const result = resolver.search("FIX");
            void result.catch(() => {});
            await Promise.race([
                result,
                vi.waitFor(
                    async () => {
                        const first = await t.run((ctx) =>
                            ctx.db.query("providerCalls").first(),
                        );
                        expect(first?.status).toBe("failed");
                    },
                    { timeout: 3_000 },
                ),
            ]);
            expect(dispatches).toHaveLength(1);
            const settled = await t.run((ctx) =>
                ctx.db.query("providerCalls").first(),
            );
            if (settled?.completedAt === undefined)
                throw new Error("Missing SEC settlement");
            const retryAt = settled.completedAt + PROVIDER_RECOVERY_COOLDOWN_MS;
            await vi.advanceTimersByTimeAsync(retryAt - Date.now() - 1);
            expect(dispatches).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(1);
            await expect(result).resolves.toMatchObject([{ cik: "1818201" }]);
            expect(dispatches[1]).toBe(retryAt);
            expect(
                await t.run((ctx) => ctx.db.query("providerCalls").collect()),
            ).toMatchObject([
                { attempt: 1, status: "failed", httpStatus: 503 },
                { attempt: 2, status: "succeeded", httpStatus: 200 },
            ]);
        } finally {
            vi.useRealTimers();
        }
    });

    test("does not wait or retry when Retry-After meets the execution deadline", async () => {
        vi.useFakeTimers();
        try {
            const t = convexTest(schema, import.meta.glob("/convex/**/*.ts"));
            vi.setSystemTime(new Date("2026-12-08T00:00:00Z"));
            const deadlineAt = Date.now() + 30_000;
            const fetch = vi.fn(
                async () =>
                    new Response(null, {
                        status: 503,
                        headers: { "Retry-After": "30" },
                    }),
            );
            const resolver = createSecCompanyResolver({
                fetch,
                now: Date.now,
                deadlineAt,
                recordAttempt: (attempt) =>
                    t.mutation(internal.providerCalls.recordAttempt, {
                        service: "sec",
                        ...attempt,
                    }),
            });
            await expect(resolver.search("FIX")).rejects.toThrow("503");
            expect(fetch).toHaveBeenCalledOnce();
            expect(
                await t.run((ctx) => ctx.db.query("providerCalls").collect()),
            ).toMatchObject([
                {
                    attempt: 1,
                    status: "failed",
                    httpStatus: 503,
                    retryAfterAt: deadlineAt,
                },
            ]);
        } finally {
            vi.useRealTimers();
        }
    });

    test("returns at most the configured 40 ranked company candidates", async () => {
        const companies = Array.from({ length: 52 }, (_, index) => [
            2_000_000 + index,
            `Ranked Company ${String(index + 1).padStart(2, "0")}`,
            `R${index + 1}`,
            "Nasdaq",
        ]);
        const resolver = createSecCompanyResolver({
            fetch: vi.fn(async () =>
                Promise.resolve(
                    new Response(
                        JSON.stringify({
                            fields: ["cik", "name", "ticker", "exchange"],
                            data: companies,
                        }),
                        { status: 200 },
                    ),
                ),
            ),
            now: () => 1_000,
            recordAttempt: vi.fn(async (attempt: { status: string }) => ({
                shouldExecute: attempt.status === "started",
            })),
        });

        const results = await resolver.search("ranked company");

        expect(results).toHaveLength(40);
        expect(results.at(0)?.legalName).toBe("Ranked Company 01");
        expect(results.at(-1)?.legalName).toBe("Ranked Company 40");
    });

    test("returns ranked company candidates for a partial name without revalidating each result", async () => {
        const fetchImplementation = vi.fn(
            async (input: string | URL | Request) => {
                const url = String(input);
                if (url.endsWith("/files/company_tickers_exchange.json")) {
                    return new Response(
                        JSON.stringify({
                            fields: ["cik", "name", "ticker", "exchange"],
                            data: [
                                [
                                    1818201,
                                    "CCC Intelligent Solutions Holdings Inc.",
                                    "CCCS",
                                    "Nasdaq",
                                ],
                                [
                                    1000001,
                                    "Intelligent Systems Corporation",
                                    "INS",
                                    "NYSE",
                                ],
                            ],
                        }),
                        { status: 200 },
                    );
                }
                throw new Error(`Unexpected SEC request: ${url}`);
            },
        );
        const recordAttempt = vi.fn(async (attempt: { status: string }) => ({
            shouldExecute: attempt.status === "started",
        }));
        const resolver = createSecCompanyResolver({
            fetch: fetchImplementation,
            now: () => 1_000,
            recordAttempt,
        });

        await expect(resolver.search("intelligent")).resolves.toEqual([
            {
                cik: "1000001",
                legalName: "Intelligent Systems Corporation",
                ticker: "INS",
                exchange: "NYSE",
                investorRelationsUrl: undefined,
                websiteUrl: undefined,
                websiteUrlSource: undefined,
            },
            {
                cik: "1818201",
                legalName: "CCC Intelligent Solutions Holdings Inc.",
                ticker: "CCCS",
                exchange: "NASDAQ",
                investorRelationsUrl: undefined,
                websiteUrl: undefined,
                websiteUrlSource: undefined,
            },
        ]);
        expect(fetchImplementation).toHaveBeenCalledTimes(1);
        expect(recordAttempt).toHaveBeenCalledWith(
            expect.objectContaining({
                operation: "resolve_company",
                status: "succeeded",
            }),
        );
    });

    test("reuses the cached SEC company index across searches within its TTL without reserving additional SEC requests", async () => {
        let currentTime = 1_000;
        const fetchImplementation = vi.fn(
            async () =>
                new Response(
                    JSON.stringify({
                        fields: ["cik", "name", "ticker", "exchange"],
                        data: [
                            [1373715, "ServiceNow, Inc.", "NOW", "NYSE"],
                            [
                                1818201,
                                "CCC Intelligent Solutions Holdings Inc.",
                                "CCCS",
                                "Nasdaq",
                            ],
                        ],
                    }),
                    { status: 200 },
                ),
        );
        const recordAttempt = vi.fn(async (attempt: { status: string }) => ({
            shouldExecute: attempt.status === "started",
        }));
        const resolver = createSecCompanyResolver({
            fetch: fetchImplementation,
            now: () => currentTime,
            recordAttempt,
            companyIndexCacheTtlMs: 60_000,
        });

        await expect(resolver.search("serv")).resolves.toEqual([
            expect.objectContaining({ ticker: "NOW" }),
        ]);
        currentTime = 5_000;
        await expect(resolver.search("cccs")).resolves.toEqual([
            expect.objectContaining({ ticker: "CCCS" }),
        ]);
        expect(fetchImplementation).toHaveBeenCalledTimes(1);

        currentTime = 62_000;
        await expect(resolver.search("now")).resolves.toEqual([
            expect.objectContaining({ ticker: "NOW" }),
        ]);
        expect(fetchImplementation).toHaveBeenCalledTimes(2);
    });

    test("a warm-up loads the company index so the next search, from another action, needs no SEC request", async () => {
        const fetchImplementation = vi.fn(async () =>
            Response.json({
                fields: ["cik", "name", "ticker", "exchange"],
                data: [[1373715, "ServiceNow, Inc.", "NOW", "NYSE"]],
            }),
        );
        const dependencies = {
            fetch: fetchImplementation,
            now: () => 1_000,
            recordAttempt: vi.fn(async (attempt: { status: string }) => ({
                shouldExecute: attempt.status === "started",
            })),
            companyIndexCacheTtlMs: 60_000,
        };

        await createSecCompanyResolver(dependencies).warmUp();
        expect(fetchImplementation).toHaveBeenCalledTimes(1);

        await expect(
            createSecCompanyResolver(dependencies).search("now"),
        ).resolves.toEqual([expect.objectContaining({ ticker: "NOW" })]);
        expect(fetchImplementation).toHaveBeenCalledTimes(1);
    });

    test.each([
        "service now",
        "servce now",
    ])("finds a concatenated company name from %s", async (query) => {
        const resolver = createSecCompanyResolver({
            fetch: vi.fn(async () =>
                Promise.resolve(
                    new Response(
                        JSON.stringify({
                            fields: ["cik", "name", "ticker", "exchange"],
                            data: [
                                [1373715, "ServiceNow, Inc.", "NOW", "NYSE"],
                                [
                                    1713683,
                                    "ServiceTitan, Inc.",
                                    "TTAN",
                                    "Nasdaq",
                                ],
                            ],
                        }),
                        { status: 200 },
                    ),
                ),
            ),
            now: () => 1_000,
            recordAttempt: vi.fn(async (attempt: { status: string }) => ({
                shouldExecute: attempt.status === "started",
            })),
        });

        await expect(resolver.search(query)).resolves.toEqual([
            {
                cik: "1373715",
                legalName: "ServiceNow, Inc.",
                ticker: "NOW",
                exchange: "NYSE",
                investorRelationsUrl: undefined,
                websiteUrl: undefined,
                websiteUrlSource: undefined,
            },
        ]);
    });

    test("lists a company once, under its best-ranked ticker, when the SEC index has several tickers for it", async () => {
        const resolver = createSecCompanyResolver({
            fetch: vi.fn(async () =>
                Response.json({
                    fields: ["cik", "name", "ticker", "exchange"],
                    data: [
                        [3000000, "Dual Class Inc.", "DUALW", "Nasdaq"],
                        [3000000, "Dual Class Inc.", "DUAL", "Nasdaq"],
                        [3000001, "Dualite Corp.", "DLT", "NYSE"],
                    ],
                }),
            ),
            now: () => 1_000,
            recordAttempt: vi.fn(async (attempt: { status: string }) => ({
                shouldExecute: attempt.status === "started",
            })),
            companyIndexCacheTtlMs: 0,
        });

        const results = await resolver.search("dual");

        expect(results.map(({ cik, ticker }) => ({ cik, ticker }))).toEqual([
            { cik: "3000000", ticker: "DUAL" },
            { cik: "3000001", ticker: "DLT" },
        ]);
    });

    test("does not add fuzzy noise to deterministic name matches", async () => {
        const resolver = createSecCompanyResolver({
            fetch: vi.fn(async () =>
                Promise.resolve(
                    new Response(
                        JSON.stringify({
                            fields: ["cik", "name", "ticker", "exchange"],
                            data: [
                                [1373715, "ServiceNow, Inc.", "NOW", "NYSE"],
                                [
                                    1713683,
                                    "ServiceTitan, Inc.",
                                    "TTAN",
                                    "Nasdaq",
                                ],
                                [1631574, "FirstService Corp", "FSV", "Nasdaq"],
                            ],
                        }),
                        { status: 200 },
                    ),
                ),
            ),
            now: () => 1_000,
            recordAttempt: vi.fn(async (attempt: { status: string }) => ({
                shouldExecute: attempt.status === "started",
            })),
        });

        await expect(resolver.search("servicenow")).resolves.toEqual([
            expect.objectContaining({
                legalName: "ServiceNow, Inc.",
                ticker: "NOW",
            }),
        ]);
    });

    test.each([
        "CCCS",
        "0001818201",
        "https://www.sec.gov/edgar/browse/?CIK=0001818201",
        "https://www.sec.gov/Archives/edgar/data/1818201/0001/index.html",
    ])("finds the indexed company from %s", async (query) => {
        const resolver = createSecCompanyResolver({
            fetch: vi.fn(async () =>
                Promise.resolve(
                    new Response(
                        JSON.stringify({
                            fields: ["cik", "name", "ticker", "exchange"],
                            data: [
                                [
                                    1818201,
                                    "CCC Intelligent Solutions Holdings Inc.",
                                    "CCCS",
                                    "Nasdaq",
                                ],
                            ],
                        }),
                        { status: 200 },
                    ),
                ),
            ),
            now: () => 1_000,
            recordAttempt: vi.fn(async (attempt: { status: string }) => ({
                shouldExecute: attempt.status === "started",
            })),
        });

        await expect(resolver.search(query)).resolves.toEqual([
            expect.objectContaining({
                cik: "1818201",
                legalName: "CCC Intelligent Solutions Holdings Inc.",
                ticker: "CCCS",
            }),
        ]);
    });

    test("does not repeat an already-recorded external attempt", async () => {
        const fetchImplementation = vi.fn();
        const resolver = createSecCompanyResolver({
            fetch: fetchImplementation,
            now: () => 1_000,
            recordAttempt: vi.fn(async () => ({ shouldExecute: false })),
            operationScope: "run:one:generation:1",
        });

        await expect(resolver.retrieveDocumentHtml(filingUrl)).rejects.toThrow(
            "already recorded",
        );
        expect(fetchImplementation).not.toHaveBeenCalled();
    });

    test("settles a transport failure without another dispatch", async () => {
        const fetchImplementation = vi
            .fn()
            .mockRejectedValueOnce(new TypeError("temporary network failure"))
            .mockResolvedValueOnce(new Response("<p>Unexpected retry</p>"));
        const recordAttempt = vi.fn(async (attempt: { status: string }) => ({
            shouldExecute: attempt.status === "started",
        }));
        const resolver = createSecCompanyResolver({
            fetch: fetchImplementation,
            now: () => 1_000,
            recordAttempt,
            operationScope: "run:one:generation:1",
        });

        await expect(resolver.retrieveDocumentHtml(filingUrl)).rejects.toThrow(
            "temporary network failure",
        );
        expect(fetchImplementation).toHaveBeenCalledTimes(1);
        expect(recordAttempt).toHaveBeenLastCalledWith(
            expect.objectContaining({
                status: "failed",
                attempt: 1,
                dispatchOutcome: "unknown",
            }),
        );
    });

    test("bounds SEC requests with an abort signal", async () => {
        const filingHtml = "<p>Annual report</p>";
        const fetchImplementation = vi.fn(
            async (_input: string | URL | Request, init?: RequestInit) => {
                expect(init?.signal).toBeInstanceOf(AbortSignal);
                return new Response(filingHtml);
            },
        );
        const resolver = createSecCompanyResolver({
            fetch: fetchImplementation,
            now: () => 1_000,
            recordAttempt: vi.fn(async (attempt: { status: string }) => ({
                shouldExecute: attempt.status === "started",
            })),
        });

        await expect(resolver.retrieveDocumentHtml(filingUrl)).resolves.toBe(
            filingHtml,
        );
    });

    test("aborts timed-out SEC requests within the bounded retry budget", async () => {
        const fetchImplementation = vi.fn(
            (_input: string | URL | Request, init?: RequestInit) =>
                new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener("abort", () =>
                        reject(new DOMException("Aborted", "AbortError")),
                    );
                }),
        );
        const recordAttempt = vi.fn(async (attempt: { status: string }) => ({
            shouldExecute: attempt.status === "started",
        }));
        const resolver = createSecCompanyResolver({
            fetch: fetchImplementation,
            now: Date.now,
            recordAttempt,
            timeoutMs: 5,
        });

        await expect(resolver.retrieveDocumentHtml(filingUrl)).rejects.toThrow(
            "application timeout",
        );
        expect(fetchImplementation).toHaveBeenCalledTimes(1);
        expect(recordAttempt).toHaveBeenLastCalledWith(
            expect.objectContaining({
                status: "failed",
                attempt: 1,
                errorCode: "SecTimeoutError",
            }),
        );
    });

    test("retrieves SEC document HTML and records provider attempts", async () => {
        const fetchImplementation = vi.fn(
            async (_input: string | URL | Request, init?: RequestInit) => {
                expect(init?.headers).toMatchObject({
                    Accept: "text/html,application/xhtml+xml,text/plain,*/*",
                });
                return new Response(
                    "<html><body><h1>ITEM 1</h1><p>Business</p></body></html>",
                    {
                        status: 200,
                        headers: { "Content-Type": "text/html; charset=utf-8" },
                    },
                );
            },
        );
        const recordAttempt = vi.fn(async (attempt: { status: string }) => ({
            shouldExecute: attempt.status === "started",
        }));
        const resolver = createSecCompanyResolver({
            fetch: fetchImplementation,
            now: () => 1_000,
            recordAttempt,
            operationScope: "run:test:gen:1",
        });

        const html = await resolver.retrieveDocumentHtml(
            "https://www.sec.gov/Archives/edgar/data/1818201/000181820124000010/cccs-20231231.htm",
        );

        expect(html).toContain("ITEM 1");
        expect(recordAttempt).toHaveBeenCalledWith(
            expect.objectContaining({
                operation: "retrieve_filing_html",
                status: "started",
                attempt: 1,
            }),
        );
        expect(recordAttempt).toHaveBeenCalledWith(
            expect.objectContaining({
                operation: "retrieve_filing_html",
                status: "succeeded",
                attempt: 1,
            }),
        );
    });

    test("rejects SEC document HTML exceeding declared 16 MiB limit", async () => {
        const fetchImplementation = vi.fn(
            async () =>
                new Response("too big", {
                    status: 200,
                    headers: {
                        "Content-Type": "text/html",
                        "Content-Length": String(17 * 1024 * 1024),
                    },
                }),
        );
        const resolver = createSecCompanyResolver({
            fetch: fetchImplementation,
            now: () => 1_000,
            recordAttempt: vi.fn(async (a: { status: string }) => ({
                shouldExecute: a.status === "started",
            })),
        });

        await expect(
            resolver.retrieveDocumentHtml("https://www.sec.gov/doc.htm"),
        ).rejects.toThrow("exceeds declared limit");
    });

    test("rejects streamed body exceeding 16 MiB limit without declared Content-Length", async () => {
        const chunk1 = new Uint8Array(10 * 1024 * 1024);
        const chunk2 = new Uint8Array(7 * 1024 * 1024);
        let chunkIndex = 0;
        const chunks = [chunk1, chunk2];

        const stream = new ReadableStream({
            pull(controller) {
                if (chunkIndex < chunks.length) {
                    controller.enqueue(chunks[chunkIndex++]);
                } else {
                    controller.close();
                }
            },
        });

        const fetchImplementation = vi.fn(
            async () =>
                new Response(stream, {
                    status: 200,
                    headers: {
                        "Content-Type": "text/html",
                    },
                }),
        );
        const resolver = createSecCompanyResolver({
            fetch: fetchImplementation,
            now: () => 1_000,
            recordAttempt: vi.fn(async (a: { status: string }) => ({
                shouldExecute: a.status === "started",
            })),
        });

        await expect(
            resolver.retrieveDocumentHtml("https://www.sec.gov/huge.htm"),
        ).rejects.toThrow("exceeds limit of 16777216 bytes during streaming");
    });

    test("aborts timed-out body streaming under deadline", async () => {
        const fetchImplementation = vi.fn(
            async () =>
                new Response(
                    new ReadableStream({
                        pull(_controller) {
                            // Hang indefinitely
                            return new Promise(() => {});
                        },
                    }),
                    {
                        status: 200,
                        headers: {
                            "Content-Type": "text/html",
                        },
                    },
                ),
        );
        const recordAttempt = vi.fn(async (attempt: { status: string }) => ({
            shouldExecute: attempt.status === "started",
        }));
        const resolver = createSecCompanyResolver({
            fetch: fetchImplementation,
            now: Date.now,
            recordAttempt,
            timeoutMs: 10,
        });

        await expect(
            resolver.retrieveDocumentHtml("https://www.sec.gov/hanging.htm"),
        ).rejects.toThrow("application timeout");
        expect(recordAttempt).toHaveBeenLastCalledWith(
            expect.objectContaining({
                status: "failed",
                attempt: 1,
                errorCode: "SecTimeoutError",
            }),
        );
    });

    test("removes abort listener on stream settle and does not leak listeners across chunks", async () => {
        const chunk1 = new TextEncoder().encode("<div>First Chunk</div>");
        const chunk2 = new TextEncoder().encode("<div>Second Chunk</div>");
        const chunk3 = new TextEncoder().encode("<div>Third Chunk</div>");
        let chunkIndex = 0;
        const chunks = [chunk1, chunk2, chunk3];
        let requestSignal: AbortSignal | undefined;
        const listenerCounts: number[] = [];

        const stream = new ReadableStream({
            pull(controller) {
                if (requestSignal)
                    listenerCounts.push(
                        getEventListeners(requestSignal, "abort").length,
                    );
                if (chunkIndex < chunks.length) {
                    controller.enqueue(chunks[chunkIndex++]);
                } else {
                    controller.close();
                }
            },
        });

        const fetchImplementation = vi.fn(
            async (_input: string | URL | Request, init?: RequestInit) => {
                if (!init?.signal) throw new Error("Missing request signal");
                requestSignal = init.signal;
                return new Response(stream, {
                    status: 200,
                    headers: {
                        "Content-Type": "text/html",
                    },
                });
            },
        );
        const resolver = createSecCompanyResolver({
            fetch: fetchImplementation,
            now: () => 1_000,
            recordAttempt: vi.fn(async (a: { status: string }) => ({
                shouldExecute: a.status === "started",
            })),
        });

        const result = await resolver.retrieveDocumentHtml(
            "https://www.sec.gov/multi-chunk.htm",
        );
        expect(result).toBe(
            "<div>First Chunk</div><div>Second Chunk</div><div>Third Chunk</div>",
        );
        expect(listenerCounts.length).toBeGreaterThan(1);
        expect(listenerCounts.every((count) => count === 1)).toBe(true);
        if (!requestSignal) throw new Error("No SEC request was made");
        expect(getEventListeners(requestSignal, "abort")).toHaveLength(0);
    });
});
