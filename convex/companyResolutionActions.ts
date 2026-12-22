"use node";

import { PUBLIC_READER_USER_AGENT } from "@convex/domain/publicReaderIdentity";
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
    WEBSITE_RESOLVER_VERSION,
    type WebsiteSource,
} from "@convex/integrations/websiteResolver";
import { lookupWikidataWebsite } from "@convex/integrations/wikidata";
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
    type CompanyWebsiteResolution,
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
    additionalWebsiteHosts: v.optional(v.array(v.string())),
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
        additionalWebsiteHosts?: string[];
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

async function settleWikidataFailure(
    ctx: ActionCtx,
    operationKey: string,
    attempt: number,
    startedAt: number,
    errorCode: string,
): Promise<void> {
    try {
        await ctx.runMutation(internal.providerCalls.recordAttempt, {
            service: "wikidata",
            operation: "resolve_company_website",
            operationKey,
            status: "failed",
            attempt,
            latencyMs: Date.now() - startedAt,
            errorCode,
        });
    } catch {
        // A terminal provider record from another replay wins.
    }
}

/**
 * One Wikidata step: authorization, provider receipt, bounded lookup and
 * settlement. Returns a persisted or replayed resolution, or null so the
 * caller can continue to the Exa search.
 */
async function resolveWikidataWebsiteForCompany(
    ctx: ActionCtx,
    company: SecCompanyMatch,
    runId?: Id<"researchRuns">,
): Promise<CompanyWebsiteResolution | null> {
    if (
        !(await ctx.runQuery(
            internal.runWorkspace.authorizeProvider,
            runId ? { runId } : {},
        ))
    )
        return null;
    const operationKey = `company:${company.cik}:resolver:${WEBSITE_RESOLVER_VERSION}:wikidata:window:${Math.floor(Date.now() / WEBSITE_CACHE_TTL_MS)}`;
    const attempt = await ctx.runQuery(
        internal.providerCalls.nextAttemptForOperationKey,
        { operationKey },
    );
    let lease: {
        providerCallId: Id<"providerCalls">;
        shouldExecute: boolean;
    };
    try {
        lease = await ctx.runMutation(internal.providerCalls.recordAttempt, {
            service: "wikidata",
            operation: "resolve_company_website",
            operationKey,
            status: "started",
            attempt,
        });
    } catch {
        return null;
    }
    if (!lease.shouldExecute) {
        const replayedCache = await ctx.runQuery(
            internal.companyResolution.getWebsiteCacheByCik,
            { cik: company.cik },
        );
        // A stale entry must not short-circuit the corrected search.
        if (
            !replayedCache ||
            replayedCache.websiteResolverVersion !== WEBSITE_RESOLVER_VERSION
        )
            return null;
        return {
            url: replayedCache.websiteUrl,
            source: (replayedCache.websiteUrlSource ??
                "wikidata") as WebsiteSource,
            additionalWebsiteHosts: replayedCache.additionalWebsiteHosts,
        };
    }
    const startedAt = Date.now();
    try {
        const outcome = await withWebsiteTimeout(
            lookupWikidataWebsite(company.cik, {
                fetch: (url, init) => fetch(url, init),
                userAgent: PUBLIC_READER_USER_AGENT,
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
                    additionalWebsiteHosts: outcome.additionalWebsiteHosts,
                    providerCallId: lease.providerCallId,
                    status: "succeeded",
                    latencyMs: Date.now() - startedAt,
                    accepted: 1,
                    rejected: 0,
                    resolverVersion: WEBSITE_RESOLVER_VERSION,
                },
            );
            return {
                url: outcome.url,
                source: "wikidata",
                additionalWebsiteHosts: outcome.additionalWebsiteHosts,
            };
        }
        await settleWikidataFailure(
            ctx,
            operationKey,
            attempt,
            startedAt,
            outcome.kind === "failed" ? outcome.errorCode : outcome.kind,
        );
        return null;
    } catch (error) {
        await settleWikidataFailure(
            ctx,
            operationKey,
            attempt,
            startedAt,
            error instanceof Error ? error.name : "UnknownProviderError",
        );
        return null;
    }
}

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
): Promise<CompanyWebsiteResolution | null> {
    const cache = await ctx.runQuery(
        internal.companyResolution.getWebsiteCacheByCik,
        { cik: company.cik },
    );
    const cachedResolution = cache
        ? {
              url: cache.websiteUrl,
              source: (cache.websiteUrlSource ?? "exa") as WebsiteSource,
              additionalWebsiteHosts: cache.additionalWebsiteHosts,
          }
        : null;
    const cachedIsCurrent =
        cachedResolution &&
        cache?.websiteResolverVersion === WEBSITE_RESOLVER_VERSION &&
        (cache.websiteResolvedAt === undefined ||
            cache.websiteResolvedAt > Date.now() - WEBSITE_CACHE_TTL_MS);
    if (cachedIsCurrent) {
        return cachedResolution;
    }
    const secWebsite = classifyIrAsWebsite(company.investorRelationsUrl);
    if (secWebsite) {
        return { url: secWebsite, source: "sec_ir" };
    }

    const wikidataResolution = await resolveWikidataWebsiteForCompany(
        ctx,
        company,
        runId,
    );
    if (wikidataResolution) return wikidataResolution;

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
    const attempt = await ctx.runQuery(
        internal.providerCalls.nextAttemptForOperationKey,
        { operationKey },
    );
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
            attempt,
        });
    } catch {
        return cachedResolution;
    }
    if (!lease.shouldExecute) {
        const replayedCache = await ctx.runQuery(
            internal.companyResolution.getWebsiteCacheByCik,
            { cik: company.cik },
        );
        return replayedCache?.websiteResolverVersion ===
            WEBSITE_RESOLVER_VERSION
            ? {
                  url: replayedCache.websiteUrl,
                  source: (replayedCache.websiteUrlSource ??
                      "exa") as WebsiteSource,
                  additionalWebsiteHosts: replayedCache.additionalWebsiteHosts,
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
                exaSearch: async () => batch.searchResults,
                classifyIr: () => undefined,
            },
        );
        if (!resolution) {
            await ctx.runMutation(internal.providerCalls.recordAttempt, {
                service: "exa",
                operation: "resolve_company_website",
                operationKey,
                status: "failed",
                attempt,
                latencyMs: Date.now() - startedAt,
                usage: {
                    accepted: batch.searchResults.length,
                    rejected: batch.rejected,
                    searchTime: batch.searchTime,
                },
                reportedCost: batch.costDollars,
                errorCode:
                    batch.searchResults.length === 0 && batch.rejected > 0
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
                accepted: batch.searchResults.length,
                rejected: batch.rejected,
                searchTime: batch.searchTime,
                reportedCost: batch.costDollars,
                resolverVersion: WEBSITE_RESOLVER_VERSION,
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
                attempt,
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
