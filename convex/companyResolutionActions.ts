"use node";

import { companySnapshotValidator } from "@convex/domain/validators";
import { configuredExaWebsiteSearch } from "@convex/integrations/exaSdkSearch";
import { pinnedSecFetch } from "@convex/integrations/pinnedSecRequest";
import {
    classifyIrAsWebsite,
    createSecCompanyResolver,
    secIdentityConfigured,
} from "@convex/integrations/sec";
import {
    resolveWebsiteUrl,
    type WebsiteSource,
} from "@convex/integrations/websiteResolver";
import {
    lookupWikidataWebsite,
    WIKIDATA_USER_AGENT,
} from "@convex/integrations/wikidata";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { refreshCompanyFilings } from "@convex/secFilingIndexActions";
import { getAuthUserId } from "@convex-dev/auth/server";
import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, action, internalAction } from "./_generated/server";
import {
    backfillRunCompanyWebsiteWithResolver,
    type CompanyPreflightResult,
    preflightCompanyWithResolver,
    type SecCompanyMatch,
    searchCompaniesWithResolver,
    type WebsiteBackfillResult,
    withWebsiteTimeout,
} from "./companyResolution";
import {
    COMPANY_WEBSITE_CACHE_TTL_MS as WEBSITE_CACHE_TTL_MS,
    COMPANY_WEBSITE_TIMEOUT_MS as WEBSITE_TIMEOUT_MS,
} from "./resourcePolicy";

const WEBSITE_RESOLVER_VERSION = "wikidata-company-website-v2";

function createPublicCompanyResolver(ctx: ActionCtx, operationScope: string) {
    const deadlineAt = nodeActionGenerationDeadline(Date.now());
    return createSecCompanyResolver({
        fetch: pinnedSecFetch({
            deadlineAt,
            checkAuthority: async () => {
                if (
                    !(await ctx.runQuery(
                        internal.runWorkspace.authorizeProvider,
                        {},
                    ))
                )
                    throw new Error("paid_work_disabled");
            },
            reserveGrant: () =>
                ctx.runMutation(internal.providerCalls.reserveSecRateLimit, {}),
        }),
        now: Date.now,
        deadlineAt,
        recordAttempt: (attempt) =>
            ctx.runMutation(internal.providerCalls.recordAttempt, {
                service: "sec",
                ...attempt,
            }),
        operationScope,
    });
}

export const search = action({
    args: { query: v.string() },
    returns: v.array(companySnapshotValidator),
    handler: async (ctx, args): Promise<Array<SecCompanyMatch>> => {
        const authUserId = await getAuthUserId(ctx);
        if (!authUserId) {
            throw new Error("Not authenticated");
        }
        if (!(await ctx.runQuery(internal.runWorkspace.authorizeProvider, {})))
            throw new Error("paid_work_disabled");
        // Websites are not looked up here: the page reads them with `companyResolution.knownWebsites`, so results never wait on them.
        return [
            ...(await searchCompaniesWithResolver(args, {
                resolver: createPublicCompanyResolver(
                    ctx,
                    `search:${authUserId}:${Date.now()}`,
                ),
            })),
        ];
    },
});

/** Loads the SEC company list in the background when a session opens, so the first search does not pay for it. */
export const warmUp = action({
    args: {},
    returns: v.null(),
    handler: async (ctx): Promise<null> => {
        const authUserId = await getAuthUserId(ctx);
        if (!authUserId) throw new Error("Not authenticated");
        // Best-effort prefetch: without provider authority or a SEC identity there is
        // nothing to load, and the first real search reports that refusal itself.
        if (!(await ctx.runQuery(internal.runWorkspace.authorizeProvider, {})))
            return null;
        if (!secIdentityConfigured()) return null;
        await createPublicCompanyResolver(
            ctx,
            `warm-up:${authUserId}:${Date.now()}`,
        ).warmUp();
        return null;
    },
});

export const preflight = action({
    args: { cik: v.string() },
    returns: v.object({
        preflightId: v.id("companyPreflights"),
        company: companySnapshotValidator,
        expiresAt: v.number(),
    }),
    handler: async (ctx, args): Promise<CompanyPreflightResult> => {
        const authUserId = await getAuthUserId(ctx);
        if (!authUserId) {
            throw new Error("Not authenticated");
        }
        if (!(await ctx.runQuery(internal.runWorkspace.authorizeProvider, {})))
            throw new Error("paid_work_disabled");
        const visitor = await ctx.runQuery(api.visitors.current, {});
        const filingIndexDeferred = !visitor?.admitted;
        return preflightCompanyWithResolver(args, {
            revalidate: async (cik) => {
                if (!filingIndexDeferred) {
                    return (
                        await refreshCompanyFilings(ctx, cik, {
                            kind: "preflight",
                            authUserId,
                        })
                    ).company;
                }
                const resolver = createPublicCompanyResolver(
                    ctx,
                    `preflight-identity:${authUserId}:${cik}:${Date.now()}`,
                );
                const [company] = await resolver.search(cik);
                if (!company)
                    throw new Error(
                        "Selected company identity could not be verified",
                    );
                return company;
            },
            now: Date.now,
            persist: (input) =>
                ctx.runMutation(internal.companyResolution.persistPreflight, {
                    ...input,
                    filingIndexDeferred,
                }),
            resolveWebsite: (company) =>
                resolveWebsiteForCompany(ctx, authUserId, company),
        });
    },
});

const websiteBackfillResultValidator = v.object({
    websiteUrl: v.optional(v.string()),
    websiteUrlSource: v.optional(
        v.union(
            v.literal("sec_ir"),
            v.literal("wikidata"),
            v.literal("exa"),
            v.literal("probe"),
        ),
    ),
});

type RunCompanyForWebsiteBackfill = {
    runId: Id<"researchRuns">;
    companyId: Id<"companies">;
    company: SecCompanyMatch;
    companySnapshot?: SecCompanyMatch;
};

const getRunCompanyForWebsiteBackfillRef = makeFunctionReference<
    "query",
    { runId: Id<"researchRuns"> },
    RunCompanyForWebsiteBackfill
>("companyResolution:getRunCompanyForWebsiteBackfill");

const persistRunCompanyWebsiteRef = makeFunctionReference<
    "mutation",
    {
        runId: Id<"researchRuns">;
        companyId: Id<"companies">;
        websiteUrl: string;
        websiteUrlSource?: WebsiteSource;
    },
    null
>("companyResolution:persistRunCompanyWebsite");

/**
 * Lazily enriches an admitted visitor's legacy run with a marketing website.
 * The UI calls this only when `listMine` projects a company without one. The
 * persistence mutation is idempotent, so reactive renders cannot duplicate
 * updates once a URL exists.
 */
export const ensureRunCompanyWebsite = action({
    args: { runId: v.id("researchRuns") },
    returns: websiteBackfillResultValidator,
    handler: async (ctx, args): Promise<WebsiteBackfillResult> => {
        if (
            !(await ctx.runQuery(internal.runWorkspace.authorizeProvider, {
                runId: args.runId,
            }))
        )
            throw new Error("paid_work_disabled");
        const authUserId = await getAuthUserId(ctx);
        if (!authUserId) {
            throw new Error("Not authenticated");
        }
        const runCompany: RunCompanyForWebsiteBackfill = await ctx.runQuery(
            getRunCompanyForWebsiteBackfillRef,
            { runId: args.runId },
        );
        return backfillRunCompanyWebsiteWithResolver(runCompany, {
            resolveWebsite: (company) =>
                resolveWebsiteForCompany(ctx, authUserId, company, args.runId),
            persist: async (input): Promise<void> => {
                await ctx.runMutation(persistRunCompanyWebsiteRef, input);
            },
        });
    },
});

type ExaWebsiteAdapter = NonNullable<
    ReturnType<typeof configuredExaWebsiteSearch>
>;
type ExaWebsiteBatch = Awaited<ReturnType<ExaWebsiteAdapter["search"]>>;

/**
 * Resolves the marketing website through one ordered cascade: SEC investor
 * relations, Wikidata by CIK, then Exa search. Every provider call is recorded
 * before its I/O, and a failure falls through instead of guessing.
 */
async function resolveWebsiteForCompany(
    ctx: ActionCtx,
    authUserId: Id<"users">,
    company: SecCompanyMatch,
    runId?: Id<"researchRuns">,
): Promise<{ url: string; source: WebsiteSource } | null> {
    const cache = await ctx.runQuery(
        internal.companyResolution.getWebsiteCacheByCik,
        { cik: company.cik },
    );
    const cachedResolution = cache
        ? {
              url: cache.websiteUrl,
              source: (cache.websiteUrlSource ?? "exa") as WebsiteSource,
          }
        : null;
    if (
        cachedResolution &&
        (cache?.websiteResolvedAt === undefined ||
            cache.websiteResolvedAt > Date.now() - WEBSITE_CACHE_TTL_MS)
    ) {
        return cachedResolution;
    }
    const secWebsite = classifyIrAsWebsite(company.investorRelationsUrl);
    if (secWebsite) {
        return { url: secWebsite, source: "sec_ir" };
    }
    // Website enrichment stays disabled when its search provider is not
    // configured, so no provider is contacted for a half-configured cascade.
    const exaAdapter = configuredExaWebsiteSearch();
    if (!exaAdapter) return cachedResolution;

    const window = Math.floor(Date.now() / WEBSITE_CACHE_TTL_MS);
    const wikidataOperationKey = `company:${company.cik}:resolver:${WEBSITE_RESOLVER_VERSION}:wikidata:window:${window}`;
    const exaOperationKey = `company:${company.cik}:resolver:${WEBSITE_RESOLVER_VERSION}:window:${window}`;
    let exaAttempt:
        | {
              providerCallId: Id<"providerCalls">;
              startedAt: number;
              batch?: ExaWebsiteBatch;
              errorCode?: string;
          }
        | undefined;
    let replayedResolution: { url: string; source: WebsiteSource } | null =
        null;

    const resolution = await resolveWebsiteUrl(
        {
            cik: company.cik,
            legalName: company.legalName,
            ticker: company.ticker,
        },
        {
            classifyIr: () => undefined,
            wikidataWebsite: async (cik) => {
                if (
                    !(await ctx.runQuery(
                        internal.runWorkspace.authorizeProvider,
                        runId ? { runId } : {},
                    ))
                )
                    return undefined;
                let lease: {
                    providerCallId: Id<"providerCalls">;
                    shouldExecute: boolean;
                };
                try {
                    lease = await ctx.runMutation(
                        internal.providerCalls.recordAttempt,
                        {
                            service: "wikidata",
                            operation: "resolve_company_website",
                            operationKey: wikidataOperationKey,
                            status: "started",
                            attempt: 1,
                        },
                    );
                } catch {
                    return undefined;
                }
                if (!lease.shouldExecute) return undefined;
                const startedAt = Date.now();
                try {
                    const outcome = await withWebsiteTimeout(
                        lookupWikidataWebsite(cik, {
                            fetch: (url, init) => fetch(url, init),
                            userAgent: WIKIDATA_USER_AGENT,
                            signal: AbortSignal.timeout(WEBSITE_TIMEOUT_MS),
                        }),
                    );
                    if (outcome.kind === "resolved") {
                        await ctx.runMutation(
                            internal.companyResolution.persistWebsiteResolution,
                            {
                                company,
                                websiteUrl: outcome.url,
                                websiteUrlSource: "wikidata",
                                providerCallId: lease.providerCallId,
                                status: "succeeded",
                                latencyMs: Date.now() - startedAt,
                                accepted: 1,
                                rejected: 0,
                            },
                        );
                        return { url: outcome.url };
                    }
                    await ctx.runMutation(
                        internal.providerCalls.recordAttempt,
                        {
                            service: "wikidata",
                            operation: "resolve_company_website",
                            operationKey: wikidataOperationKey,
                            status: "failed",
                            attempt: 1,
                            latencyMs: Date.now() - startedAt,
                            errorCode:
                                outcome.kind === "failed"
                                    ? outcome.errorCode
                                    : outcome.kind,
                        },
                    );
                    return undefined;
                } catch (error) {
                    await ctx.runMutation(
                        internal.providerCalls.recordAttempt,
                        {
                            service: "wikidata",
                            operation: "resolve_company_website",
                            operationKey: wikidataOperationKey,
                            status: "failed",
                            attempt: 1,
                            latencyMs: Date.now() - startedAt,
                            errorCode:
                                error instanceof Error
                                    ? error.name
                                    : "UnknownProviderError",
                        },
                    );
                    return undefined;
                }
            },
            exaSearch: async (query) => {
                try {
                    await ctx.runMutation(
                        internal.providerCalls.reserveExaWebsiteRateLimit,
                        { authUserId },
                    );
                } catch {
                    return [];
                }
                let lease: {
                    providerCallId: Id<"providerCalls">;
                    shouldExecute: boolean;
                };
                try {
                    lease = await ctx.runMutation(
                        internal.providerCalls.recordAttempt,
                        {
                            service: "exa",
                            operation: "resolve_company_website",
                            operationKey: exaOperationKey,
                            status: "started",
                            attempt: 1,
                        },
                    );
                } catch {
                    return [];
                }
                if (!lease.shouldExecute) {
                    const replayedCache = await ctx.runQuery(
                        internal.companyResolution.getWebsiteCacheByCik,
                        { cik: company.cik },
                    );
                    if (replayedCache)
                        replayedResolution = {
                            url: replayedCache.websiteUrl,
                            source: (replayedCache.websiteUrlSource ??
                                "exa") as WebsiteSource,
                        };
                    return [];
                }
                const startedAt = Date.now();
                exaAttempt = {
                    providerCallId: lease.providerCallId,
                    startedAt,
                };
                try {
                    const batch = await withWebsiteTimeout(
                        exaAdapter.search(query),
                    );
                    exaAttempt.batch = batch;
                    return batch.searchResults;
                } catch (error) {
                    exaAttempt.errorCode =
                        error instanceof Error
                            ? error.name
                            : "UnknownProviderError";
                    throw error;
                }
            },
        },
    );

    const attempt = exaAttempt;
    let exaSettled = false;
    if (attempt?.batch && resolution?.source === "exa") {
        const batch = attempt.batch;
        try {
            await ctx.runMutation(
                internal.companyResolution.persistWebsiteResolution,
                {
                    company,
                    websiteUrl: resolution.url,
                    websiteUrlSource: "exa",
                    providerCallId: attempt.providerCallId,
                    status: batch.rejected > 0 ? "partial" : "succeeded",
                    latencyMs: Date.now() - attempt.startedAt,
                    accepted: batch.searchResults.length,
                    rejected: batch.rejected,
                    searchTime: batch.searchTime,
                    reportedCost: batch.costDollars,
                },
            );
            exaSettled = true;
        } catch {
            // Keep the previous cache rather than claim an unpersisted result.
        }
        if (exaSettled) return resolution;
    }
    if (attempt && !exaSettled) {
        const batch = attempt.batch;
        try {
            await ctx.runMutation(internal.providerCalls.recordAttempt, {
                service: "exa",
                operation: "resolve_company_website",
                operationKey: exaOperationKey,
                status: "failed",
                attempt: 1,
                latencyMs: Date.now() - attempt.startedAt,
                ...(batch
                    ? {
                          usage: {
                              accepted: batch.searchResults.length,
                              rejected: batch.rejected,
                              searchTime: batch.searchTime,
                          },
                          reportedCost: batch.costDollars,
                      }
                    : {}),
                errorCode:
                    attempt.errorCode ??
                    (batch &&
                    batch.searchResults.length === 0 &&
                    batch.rejected > 0
                        ? "invalid_provider_response"
                        : "website_not_resolved"),
            });
        } catch {
            // A terminal provider record from another replay wins.
        }
    }
    return resolution ?? replayedResolution ?? cachedResolution;
}

export const revalidateRun = internalAction({
    args: { runId: v.id("researchRuns") },
    returns: v.object({
        cik: v.string(),
        secFilingCount: v.number(),
        investorRelationsPresent: v.boolean(),
        fetchId: v.optional(v.id("secFilingIndexFetches")),
        filings: v.array(
            v.object({
                accessionNumber: v.string(),
                form: v.optional(v.string()),
                filingDate: v.optional(v.string()),
                primaryDocument: v.optional(v.string()),
            }),
        ),
    }),
    handler: async (
        ctx,
        args,
    ): Promise<{
        cik: string;
        secFilingCount: number;
        investorRelationsPresent: boolean;
        fetchId?: Id<"secFilingIndexFetches">;
        filings: Array<{
            accessionNumber: string;
            form?: string;
            filingDate?: string;
            primaryDocument?: string;
        }>;
    }> => {
        const current = await ctx.runQuery(
            internal.companyResolution.getRunCompany,
            args,
        );
        const simulation = await ctx.runQuery(
            internal.sourcesSimulation.enabled,
            args,
        );
        if (simulation) {
            const valid = await ctx.runMutation(
                internal.companyResolution.verifyRevalidation,
                {
                    runId: args.runId,
                    executionGeneration: current.executionGeneration,
                    resolved: current.company,
                },
            );
            if (!valid) throw new Error("Confirmed company identity changed");
            return {
                cik: current.company.cik,
                secFilingCount: 0,
                investorRelationsPresent: true,
                filings: [],
            };
        }
        const evidence = await refreshCompanyFilings(ctx, current.company.cik, {
            kind: "revalidation",
            runId: args.runId,
            executionGeneration: current.executionGeneration,
        });
        const valid = await ctx.runMutation(
            internal.companyResolution.verifyRevalidation,
            {
                runId: args.runId,
                executionGeneration: current.executionGeneration,
                resolved: evidence.company,
            },
        );
        if (!valid) {
            throw new Error("Confirmed company identity changed");
        }
        return {
            cik: evidence.company.cik,
            secFilingCount: evidence.filings.length,
            investorRelationsPresent: Boolean(
                evidence.company.investorRelationsUrl,
            ),
            filings: evidence.filings,
            fetchId: evidence.fetchId,
        };
    },
});
