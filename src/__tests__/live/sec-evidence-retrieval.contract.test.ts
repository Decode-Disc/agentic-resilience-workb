import type { Id } from "@convex/_generated/dataModel";
import {
    SEC_NORMALIZER_VERSION,
    SEC_RETRIEVAL_VERSION,
} from "@convex/domain/evidenceArtifacts";
import {
    LOCATOR_VERSION,
    preparePassageReproduction,
} from "@convex/domain/sourcePassages";
import type { ApprovedSourceRetrievalInput } from "@convex/integrations/approvedSourceRetrieval";
import { pinnedSecFetch } from "@convex/integrations/pinnedSecRequest";
import { createSecCompanyResolver } from "@convex/integrations/sec";
import { retrieveAndNormalizeSecFiling } from "@convex/integrations/secEvidence";
import {
    MAX_APPROVED_SOURCE_BYTES,
    MAX_PASSAGES_PER_SOURCE,
} from "@convex/resourcePolicy";
import { afterEach, expect, test, vi } from "vitest";

// Verified against SEC submissions for this CIK: the 2023 annual report filed
// on 2024-02-28. Offline workflow fixtures may use synthetic accession numbers.
const FROZEN_CCC_CIK = "1818201";
const FROZEN_CCC_ACCESSION = "0000950170-24-022253";
const FROZEN_CCC_PRIMARY_DOCUMENT = "cccs-20231231.htm";
const FROZEN_SEC_ARCHIVES_URL = `https://www.sec.gov/Archives/edgar/data/${FROZEN_CCC_CIK}/${FROZEN_CCC_ACCESSION.replaceAll("-", "")}/${FROZEN_CCC_PRIMARY_DOCUMENT}`;

// Mirror of the production retry bound in convex/integrations/sec.ts
// (MAX_SEC_ATTEMPTS = 2).
const SEC_MAX_FETCH_ATTEMPTS = 2;

afterEach(() => vi.unstubAllEnvs());

/** Builds the production resolver over the real pinned SEC transport, which alone adds the SEC identity. */
function liveSecResolver(
    operationScope: string,
    companyIndexCacheTtlMs?: number,
) {
    const requestedUrls: string[] = [];
    const statuses: number[] = [];
    const dispatches: string[] = [];
    const attempts: { errorCode?: string; dispatchOutcome?: string }[] = [];
    const fetch = pinnedSecFetch({
        checkAuthority: async () => {},
        reserveGrant: async () => ({}),
        observeDispatch: (outcome) => dispatches.push(outcome),
        observeResponse: (response) => statuses.push(response.status),
    });
    const resolver = createSecCompanyResolver({
        fetch: (input, init) => {
            requestedUrls.push(String(input));
            return fetch(input, init);
        },
        now: Date.now,
        recordAttempt: async (attempt) => {
            if (attempt.status !== "started") attempts.push(attempt);
            return { shouldExecute: true };
        },
        operationScope,
        companyIndexCacheTtlMs,
    });
    return { resolver, requestedUrls, statuses, dispatches, attempts };
}

function requireConfiguredIdentity() {
    if (!process.env.SEC_USER_AGENT?.trim()) {
        throw new Error(
            "SEC_USER_AGENT is required for live SEC contract tests",
        );
    }
}

test("finds a company by name through the pinned SEC transport", async () => {
    requireConfiguredIdentity();
    const live = liveSecResolver("live-contract-search");
    const startedAt = Date.now();
    const matches = await live.resolver.search("Apple");
    console.info(
        "LIVE_PROVIDER_EVIDENCE",
        JSON.stringify({
            provider: "sec-company-search",
            utcDateTime: new Date().toISOString(),
            requestedHosts: live.requestedUrls.map((url) => new URL(url).host),
            httpStatuses: live.statuses,
            dispatches: live.dispatches,
            latencyMs: Date.now() - startedAt,
            matchCount: matches.length,
            firstCik: matches[0]?.cik,
        }),
    );
    expect(live.statuses.length).toBeGreaterThanOrEqual(1);
    expect(live.statuses.every((status) => status === 200)).toBe(true);
    expect(live.dispatches).toContain("response_received");
    expect(matches.map((match) => Number(match.cik))).toContain(320193);
}, 60_000);

test("without SEC_USER_AGENT, the pinned SEC transport refuses and sends nothing", async () => {
    vi.stubEnv("SEC_USER_AGENT", "");
    // The process keeps the company index for a few minutes; bypass it so this search must reach the transport.
    const live = liveSecResolver("live-contract-unconfigured", 0);
    await expect(live.resolver.search("Apple")).rejects.toMatchObject({
        data: { code: "sec_not_configured" },
    });
    console.info(
        "LIVE_PROVIDER_EVIDENCE",
        JSON.stringify({
            provider: "sec-company-search-unconfigured",
            utcDateTime: new Date().toISOString(),
            httpStatuses: live.statuses,
            dispatches: live.dispatches,
            attempts: live.attempts.map(({ errorCode, dispatchOutcome }) => ({
                errorCode,
                dispatchOutcome,
            })),
        }),
    );
    expect(live.statuses).toEqual([]);
    expect(live.dispatches).toEqual([]);
    expect(live.attempts).toMatchObject([
        { errorCode: "sec_not_configured", dispatchOutcome: "not_dispatched" },
    ]);
});

test("retrieves and normalizes one frozen CCC SEC filing through the production adapter", async () => {
    requireConfiguredIdentity();
    const live = liveSecResolver("live-contract");
    const { resolver, requestedUrls } = live;
    const requestCount = () => requestedUrls.length;

    const input: ApprovedSourceRetrievalInput = {
        runId: "live-sec-run" as Id<"researchRuns">,
        corpusRevisionId: "live-sec-corpus" as Id<"corpusRevisions">,
        sourceId: "live-sec-source" as Id<"sources">,
        acceptedDecisionId: "live-sec-decision" as Id<"sourceDecisions">,
        executionGeneration: 1,
        canonicalUrl: FROZEN_SEC_ARCHIVES_URL,
        origin: "sec",
        providerReference: FROZEN_CCC_ACCESSION,
        secAccessionNumber: FROZEN_CCC_ACCESSION,
        secForm: "10-K",
        secPrimaryDocument: FROZEN_CCC_PRIMARY_DOCUMENT,
        companyCik: FROZEN_CCC_CIK,
    };

    const startedAt = Date.now();
    const result = await retrieveAndNormalizeSecFiling(resolver, input);
    const latencyMs = Date.now() - startedAt;

    let locatorReproduction = "none";
    if (result.status === "succeeded") {
        expect(requestCount()).toBeGreaterThanOrEqual(1);
        expect(requestCount()).toBeLessThanOrEqual(SEC_MAX_FETCH_ATTEMPTS);
        expect(result.normalizedText?.length).toBeGreaterThan(0);
        expect(result.byteCount).toBeGreaterThan(0);
        expect(result.byteCount).toBeLessThanOrEqual(MAX_APPROVED_SOURCE_BYTES);
        expect(result.passages?.length ?? 0).toBeGreaterThan(0);
        expect(result.passages?.length ?? 0).toBeLessThanOrEqual(
            MAX_PASSAGES_PER_SOURCE,
        );
        expect(result.canonicalUrl).toBe(FROZEN_SEC_ARCHIVES_URL);
        const requestedUrl = requestedUrls[0];
        expect(requestedUrl).toBeDefined();
        const url = new URL(requestedUrl ?? "");
        expect(url.hostname).toBe("www.sec.gov");
        expect(url.pathname).toBe(
            "/Archives/edgar/data/1818201/000095017024022253/cccs-20231231.htm",
        );

        const firstPassage = result.passages?.[0];
        if (!firstPassage) {
            throw new Error("Expected at least one normalized passage");
        }
        const reproduced = preparePassageReproduction(
            result.normalizedText ?? "",
        )(firstPassage.locator);
        expect(reproduced).toBe(firstPassage.exactQuotation);
        locatorReproduction = "exact_match";
    }

    console.info(
        "LIVE_PROVIDER_EVIDENCE",
        JSON.stringify({
            provider: "sec-evidence-retrieval",
            sourceUrl: FROZEN_SEC_ARCHIVES_URL,
            sourceIdentity: {
                cik: FROZEN_CCC_CIK,
                accessionNumber: FROZEN_CCC_ACCESSION,
                primaryDocument: FROZEN_CCC_PRIMARY_DOCUMENT,
            },
            utcDateTime: new Date().toISOString(),
            adapterVersion: SEC_RETRIEVAL_VERSION,
            locatorVersion: LOCATOR_VERSION,
            normalizerVersion: SEC_NORMALIZER_VERSION,
            requests: requestCount(),
            httpStatuses: live.statuses,
            latencyMs,
            byteCount: result.byteCount ?? 0,
            passageCount: result.passages?.length ?? 0,
            locatorReproduction,
            outcome: result.status,
            ...(result.status === "failed"
                ? {
                      externalLimitation: result.errorCode ?? "unknown",
                      httpStatus: /SEC request failed with (\d{3})/.exec(
                          result.failureReason ?? "",
                      )?.[1],
                  }
                : {}),
        }),
    );

    expect(
        result.status,
        `live SEC contract failed: errorCode=${result.errorCode ?? "none"}`,
    ).toBe("succeeded");
}, 60_000);
