import type { Id } from "@convex/_generated/dataModel";
import { parseProviderDate } from "@convex/domain/documentDates";
import { sourcePreparationError } from "@convex/domain/sourcePreparationAuthority";
import { filingTitle } from "@convex/domain/sourceTitle";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { isExaConfigured } from "./integrations/exaConfiguration";

type SecFiling = {
    accessionNumber: string;
    form?: string;
    filingDate?: string;
    primaryDocument?: string;
    items?: string;
};

const ANNUAL_FORMS = new Set(["10-K", "20-F", "40-F"]);
const INTERIM_FORMS = new Set(["10-Q"]);
const MATERIAL_FORMS = new Set(["8-K", "6-K"]);
const GOVERNANCE_FORMS = new Set(["DEF 14A", "3", "4", "5", "144"]);
const FINANCING_FORMS = new Set(["S-1", "S-3", "S-8"]);

function normalizedBaseForm(form: string | undefined): string {
    return (form ?? "").trim().toUpperCase().replace(/\/A$/, "");
}

function filingDay(filing: SecFiling) {
    const date = parseProviderDate(filing.filingDate ?? "");
    return date?.precision === "day" ? date.value : undefined;
}

/** Carries the SEC index download's document identity and filing date into discovery. */
export function secFilingSearchResult(
    cik: string,
    filing: SecFiling,
    providerResultPosition: number,
    fetchId: Id<"secFilingIndexFetches">,
) {
    const accession = filing.accessionNumber.replaceAll("-", "");
    const day = filingDay(filing);
    return {
        canonicalUrl: `https://www.sec.gov/Archives/edgar/data/${cik}/${accession}/${filing.primaryDocument ?? ""}`,
        title: filingTitle({
            form: filing.form,
            day,
            accessionNumber: filing.accessionNumber,
            items: filing.items,
        }),
        origin: "sec" as const,
        category: "regulatory",
        publishedAt: day ? Date.parse(day) : undefined,
        ...(day
            ? {
                  publishedDate: {
                      kind: "filing",
                      value: day,
                      precision: "day",
                      origin: {
                          kind: "sec_field",
                          label: "filingDate",
                          raw: day,
                          fetchId,
                      },
                  } as const,
              }
            : {}),
        providerReference: filing.accessionNumber,
        secForm: filing.form,
        secAccessionNumber: filing.accessionNumber,
        secPrimaryDocument: filing.primaryDocument,
        providerResultPosition,
        discoveryQueryIndex: -1,
    };
}

export function selectSecFilingsForDiscovery(
    filings: ReadonlyArray<SecFiling>,
    limit: number,
    researchAngle?: string,
): Array<SecFiling> {
    const sorted = filings
        .map((filing) => ({ filing, day: filingDay(filing) ?? "" }))
        .sort((a, b) => b.day.localeCompare(a.day))
        .map((item) => item.filing);
    const selected: Array<SecFiling> = [];
    const addFirst = (forms: ReadonlySet<string>) => {
        const filing = sorted.find((candidate) =>
            forms.has(normalizedBaseForm(candidate.form)),
        );
        if (filing && !selected.includes(filing)) {
            selected.push(filing);
        }
    };

    addFirst(ANNUAL_FORMS);
    addFirst(INTERIM_FORMS);
    for (const filing of sorted) {
        if (
            selected.length >= limit ||
            !MATERIAL_FORMS.has(normalizedBaseForm(filing.form)) ||
            selected.includes(filing)
        ) {
            continue;
        }
        if (
            selected.filter((candidate) =>
                MATERIAL_FORMS.has(normalizedBaseForm(candidate.form)),
            ).length >= 3
        ) {
            break;
        }
        selected.push(filing);
    }
    const normalizedAngle = (researchAngle ?? "").toLocaleLowerCase("en");
    const includeGovernance = [
        "governance",
        "compensation",
        "remuneration",
        "ownership",
    ].some((term) => normalizedAngle.includes(term));
    const includeFinancing = ["financing", "funding", "capital raise"].some(
        (term) => normalizedAngle.includes(term),
    );
    for (const filing of sorted) {
        if (selected.length >= limit || selected.includes(filing)) {
            continue;
        }
        const form = normalizedBaseForm(filing.form);
        if (
            (includeGovernance && GOVERNANCE_FORMS.has(form)) ||
            (includeFinancing && FINANCING_FORMS.has(form))
        ) {
            selected.push(filing);
        }
    }
    return selected.slice(0, limit);
}

export const discoverForRun = internalAction({
    args: {
        runId: v.id("researchRuns"),
        skipWeb: v.optional(v.boolean()),
        cik: v.string(),
        fetchId: v.optional(v.id("secFilingIndexFetches")),
        filings: v.array(
            v.object({
                accessionNumber: v.string(),
                form: v.optional(v.string()),
                filingDate: v.optional(v.string()),
                primaryDocument: v.optional(v.string()),
                items: v.optional(v.string()),
            }),
        ),
    },
    returns: v.object({ total: v.number() }),
    handler: async (ctx, args): Promise<{ total: number }> => {
        const { fetchId } = args;
        if (args.filings.length && !fetchId)
            throw sourcePreparationError("discovery_result_invalid");
        const context = await ctx.runQuery(
            internal.researchPlanning.getDiscoveryContext,
            { runId: args.runId },
        );
        const initialCapacity = await ctx.runQuery(
            internal.sourceDiscovery.getSearchResultCapacity,
            {
                runId: args.runId,
                executionGeneration: context.executionGeneration,
            },
        );
        const searchResults = fetchId
            ? selectSecFilingsForDiscovery(
                  args.filings,
                  Math.min(8, initialCapacity.remaining),
                  context.researchAngle,
              ).map((filing, index) =>
                  secFilingSearchResult(args.cik, filing, index, fetchId),
              )
            : [];
        const result = await ctx.runMutation(
            internal.sourceDiscovery.persistSearchResults,
            {
                runId: args.runId,
                corpusRevisionId: context.corpusRevisionId,
                executionGeneration: context.executionGeneration,
                operationKey: `run:${args.runId}:workflow:2:generation:${context.executionGeneration}:corpus:${context.corpusRevisionId}:step:discover_sources:sec`,
                searchResults,
            },
        );
        if (result.total >= initialCapacity.limit) {
            return { total: result.total };
        }
        if (args.skipWeb) return { total: result.total };
        if (isExaConfigured()) {
            return ctx.runAction(internal.exaDiscoveryActions.discoverForRun, {
                runId: args.runId,
            });
        }
        await ctx.runMutation(
            internal.providerCalls.recordConfigurationFailure,
            {
                runId: args.runId,
                executionGeneration: context.executionGeneration,
                service: "exa",
                operation: "search",
                operationKey: `run:${args.runId}:generation:${context.executionGeneration}:exa:configuration`,
                errorCode: "exa_not_configured",
            },
        );
        return { total: result.total };
    },
});
