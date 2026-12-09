"use node";

import { companySnapshotValidator } from "@convex/domain/validators";
import { configuredExaWebsiteSearch } from "@convex/integrations/exaSdkSearch";
import {
    classifyIrAsWebsite,
    createSecCompanyResolver,
} from "@convex/integrations/sec";
import { resolveWebsiteUrl } from "@convex/integrations/websiteResolver";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { refreshCompanyFilings } from "@convex/secFilingIndexActions";
import { pinnedSecFetch } from "@convex/sources/pinnedSecRequest";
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
import { COMPANY_WEBSITE_CACHE_TTL_MS as WEBSITE_CACHE_TTL_MS } from "./resourcePolicy";

const WEBSITE_RESOLVER_VERSION = "exa-company-website-v1";

function createPublicCompanyResolver(ctx: ActionCtx, operationScope: string) {
    const userAgent = process.env.SEC_USER_AGENT?.trim();
    if (!userAgent) {
        throw new Error("SEC company resolution is not configured");
    }
    const deadlineAt = nodeActionGenerationDeadline(Date.now());
    return createSecCompanyResolver({
        fetch: pinnedSecFetch({
            userAgent,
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
        userAgent,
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
        const results = [
            ...(await searchCompaniesWithResolver(args, {
                resolver: createPublicCompanyResolver(
                    ctx,
                    `search:${authUserId}:${Date.now()}`,
                ),
            })),
        ];
        // Best-effort cache-only enrichment during search/typeahead: reuse any
        // website already persisted on the `companies` record (or SEC IR root)
        // without consuming the user's Exa website quota on intermediate
        // search keystrokes. External Exa resolution runs on `preflight`.
        try {
            const uncachedCiks = results
                .filter((candidate) => !candidate.websiteUrl)
                .map((candidate) => candidate.cik);
            if (uncachedCiks.length > 0) {
                const cachedEntries = await ctx.runQuery(
                    internal.companyResolution.getWebsiteCachesByCiks,
                    { ciks: uncachedCiks },
                );
                const cacheByCik = new Map(
                    cachedEntries.map((entry) => [entry.cik, entry]),
                );
                for (let i = 0; i < results.length; i += 1) {
                    const candidate = results[i];
                    if (!candidate || candidate.websiteUrl) continue;
                    const cached = cacheByCik.get(candidate.cik);
                    if (cached) {
                        results[i] = {
                            ...candidate,
                            websiteUrl: cached.websiteUrl,
                            ...(cached.websiteUrlSource
                                ? { websiteUrlSource: cached.websiteUrlSource }
                                : {}),
                        };
                        continue;
                    }
                    const secWebsite = classifyIrAsWebsite(
                        candidate.investorRelationsUrl,
                    );
                    if (secWebsite) {
                        results[i] = {
                            ...candidate,
                            websiteUrl: secWebsite,
                            websiteUrlSource: "sec_ir",
                        };
                    }
                }
            }
        } catch {
            // Enrichment is best-effort; core search results are still valid.
        }
        return results;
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
        const filingIndexDeferred = visitor?.status !== "active";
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
        v.union(v.literal("sec_ir"), v.literal("exa"), v.literal("probe")),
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
    { runId: Id<"researchRuns">; authUserId: Id<"users"> },
    RunCompanyForWebsiteBackfill
>("companyResolution:getRunCompanyForWebsiteBackfill");

const persistRunCompanyWebsiteRef = makeFunctionReference<
    "mutation",
    {
        runId: Id<"researchRuns">;
        companyId: Id<"companies">;
        websiteUrl: string;
        websiteUrlSource?: "sec_ir" | "exa" | "probe";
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
            { runId: args.runId, authUserId },
        );
        return backfillRunCompanyWebsiteWithResolver(runCompany, {
            resolveWebsite: (company) =>
                resolveWebsiteForCompany(ctx, authUserId, company),
            persist: async (input): Promise<void> => {
                await ctx.runMutation(persistRunCompanyWebsiteRef, input);
            },
        });
    },
});

async function resolveWebsiteForCompany(
    ctx: ActionCtx,
    authUserId: Id<"users">,
    company: SecCompanyMatch,
): Promise<{ url: string; source: "sec_ir" | "exa" | "probe" } | null> {
    const cache = await ctx.runQuery(
        internal.companyResolution.getWebsiteCacheByCik,
        { cik: company.cik },
    );
    const cachedResolution = cache
        ? {
              url: cache.websiteUrl,
              source: cache.websiteUrlSource ?? ("exa" as const),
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
    const adapter = configuredExaWebsiteSearch();
    if (!adapter) {
        return cachedResolution;
    }
    try {
        await ctx.runMutation(
            internal.providerCalls.reserveExaWebsiteRateLimit,
            { authUserId },
        );
    } catch {
        return cachedResolution;
    }
    const operationKey = `company:${company.cik}:resolver:${WEBSITE_RESOLVER_VERSION}:window:${Math.floor(Date.now() / WEBSITE_CACHE_TTL_MS)}`;
    let lease: {
        providerCallId: Id<"providerCalls">;
        shouldExecute: boolean;
        status: "started" | "succeeded" | "partial" | "failed";
    };
    try {
        lease = await ctx.runMutation(internal.providerCalls.recordAttempt, {
            service: "exa",
            operation: "resolve_company_website",
            operationKey,
            status: "started",
            attempt: 1,
        });
    } catch {
        return cachedResolution;
    }
    if (!lease.shouldExecute) {
        const replayedCache = await ctx.runQuery(
            internal.companyResolution.getWebsiteCacheByCik,
            { cik: company.cik },
        );
        return replayedCache
            ? {
                  url: replayedCache.websiteUrl,
                  source: replayedCache.websiteUrlSource ?? ("exa" as const),
              }
            : cachedResolution;
    }

    const startedAt = Date.now();
    try {
        const batch = await withWebsiteTimeout(
            adapter.search(`${company.legalName} official website`),
        );
        const resolution = await resolveWebsiteUrl(
            {
                legalName: company.legalName,
                ticker: company.ticker,
                investorRelationsUrl: undefined,
            },
            {
                exaSearch: async () => batch.candidates,
                classifyIr: () => undefined,
            },
        );
        if (!resolution) {
            await ctx.runMutation(internal.providerCalls.recordAttempt, {
                service: "exa",
                operation: "resolve_company_website",
                operationKey,
                status: "failed",
                attempt: 1,
                latencyMs: Date.now() - startedAt,
                usage: {
                    accepted: batch.candidates.length,
                    rejected: batch.rejected,
                    searchTime: batch.searchTime,
                },
                reportedCost: batch.costDollars,
                errorCode:
                    batch.candidates.length === 0 && batch.rejected > 0
                        ? "invalid_provider_response"
                        : "website_not_resolved",
            });
            return cachedResolution;
        }
        await ctx.runMutation(
            internal.companyResolution.persistWebsiteResolution,
            {
                company,
                websiteUrl: resolution.url,
                websiteUrlSource: resolution.source,
                providerCallId: lease.providerCallId,
                status: batch.rejected > 0 ? "partial" : "succeeded",
                latencyMs: Date.now() - startedAt,
                accepted: batch.candidates.length,
                rejected: batch.rejected,
                searchTime: batch.searchTime,
                reportedCost: batch.costDollars,
            },
        );
        return resolution;
    } catch (error) {
        try {
            await ctx.runMutation(internal.providerCalls.recordAttempt, {
                service: "exa",
                operation: "resolve_company_website",
                operationKey,
                status: "failed",
                attempt: 1,
                latencyMs: Date.now() - startedAt,
                errorCode:
                    error instanceof Error
                        ? error.name
                        : "UnknownProviderError",
            });
        } catch {
            // A terminal provider record from another replay wins.
        }
        return cachedResolution;
    }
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
