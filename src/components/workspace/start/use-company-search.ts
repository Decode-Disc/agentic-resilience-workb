import type { api } from "@convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useRef, useState } from "react";
import { usePagination } from "@/hooks/use-pagination";

export type CompanyCandidate = FunctionReturnType<
    typeof api.companyResolutionActions.search
>[number];

/** What the company search can tell the analyst right now; copy is chosen by the presenting view. */
export type CompanySearchStatus =
    | "idle"
    | "preparing"
    | "searching"
    | "results"
    | "empty"
    | "failed";

const PAGE_SIZE = 5;
/** The search action returns at most this many ranked candidates. */
export const COMPANY_SEARCH_RESULT_LIMIT = 40;
const DEBOUNCE_MS = 350;
/** After a first completed search the SEC index is loaded server-side, so refinements can fire sooner. */
const WARM_DEBOUNCE_MS = 150;
const MIN_CHARS = 2;

function normalize(raw: string) {
    return raw.trim().replace(/\s+/g, " ");
}

function isSearchable(normalized: string) {
    return normalized.length >= MIN_CHARS || /^\d+$/.test(normalized);
}

/**
 * Single owner of company search for the Start composer: debounced search as the analyst types,
 * stale responses ignored, the previous matches kept on screen until the next ones arrive, five
 * results per page and an honest result label. Both the inline `@`
 * mention and the company slot read and drive the same instance.
 */
export function useCompanySearch({
    search,
    ready,
}: {
    search: (args: { query: string }) => Promise<readonly CompanyCandidate[]>;
    ready: boolean;
}) {
    const [query, setQueryState] = useState("");
    const [candidates, setCandidates] = useState<CompanyCandidate[]>([]);
    const [status, setStatus] = useState<CompanySearchStatus>("idle");
    const [revision, setRevision] = useState(0);
    const requestKey = useRef(0);
    const hasCompletedSearch = useRef(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastSearchedKey = useRef<string | null>(null);
    const pagination = usePagination({
        items: candidates,
        pageSize: PAGE_SIZE,
        resetKey: `${query}:${revision}`,
    });

    const cancelPending = () => {
        if (timer.current !== null) {
            clearTimeout(timer.current);
            timer.current = null;
        }
        requestKey.current += 1;
    };

    useEffect(
        () => () => {
            if (timer.current !== null) clearTimeout(timer.current);
        },
        [],
    );

    const run = async (normalized: string) => {
        cancelPending();
        const key = requestKey.current;
        setStatus("searching");
        try {
            const results = await search({ query: normalized });
            if (requestKey.current !== key) return;
            lastSearchedKey.current = normalized.toLowerCase();
            hasCompletedSearch.current = true;
            setCandidates([...results]);
            setRevision((value) => value + 1);
            setStatus(results.length > 0 ? "results" : "empty");
        } catch {
            if (requestKey.current !== key) return;
            lastSearchedKey.current = null;
            setStatus("failed");
        }
    };

    const schedule = (raw: string) => {
        const normalized = normalize(raw);
        if (!isSearchable(normalized)) {
            cancelPending();
            lastSearchedKey.current = null;
            setCandidates([]);
            setStatus("idle");
            return;
        }
        if (
            lastSearchedKey.current === normalized.toLowerCase() &&
            (status === "results" || status === "empty")
        ) {
            return;
        }
        cancelPending();
        if (!ready) {
            setCandidates([]);
            setStatus("preparing");
            return;
        }
        setStatus("searching");
        timer.current = setTimeout(
            () => {
                timer.current = null;
                void run(normalized);
            },
            hasCompletedSearch.current ? WARM_DEBOUNCE_MS : DEBOUNCE_MS,
        );
    };

    // biome-ignore lint/correctness/useExhaustiveDependencies: resumes a waiting search only when the workspace becomes ready.
    useEffect(() => {
        if (ready && status === "preparing") void run(normalize(query));
    }, [ready]);

    const resultLabel =
        status !== "results"
            ? null
            : candidates.length === COMPANY_SEARCH_RESULT_LIMIT
              ? `Top ${COMPANY_SEARCH_RESULT_LIMIT} matches — keep typing to narrow`
              : `${candidates.length} ${candidates.length === 1 ? "match" : "matches"}`;

    return {
        query,
        status,
        candidates,
        pageItems: pagination.pageItems,
        page: pagination.page,
        pageCount: pagination.pageCount,
        setPage: pagination.setPage,
        resultLabel,
        /** Updates the query and searches after the analyst pauses typing. */
        setQuery: (next: string) => {
            setQueryState(next);
            schedule(next);
        },
        /** Searches the current query again immediately, after a failure. */
        retry: () => {
            const normalized = normalize(query);
            if (isSearchable(normalized) && ready) void run(normalized);
        },
        /** Forgets the query, results and any request still in flight. */
        reset: () => {
            cancelPending();
            lastSearchedKey.current = null;
            setQueryState("");
            setCandidates([]);
            setStatus("idle");
            setRevision((value) => value + 1);
        },
    };
}

export type CompanySearch = ReturnType<typeof useCompanySearch>;

/**
 * Adds the websites already known for the companies on screen, which arrive after the results so
 * search never waits on them; rows without one keep their initials until it does.
 */
export function withKnownWebsites(
    search: CompanySearch,
    websites: ReadonlyArray<{ cik: string; websiteUrl: string }> | undefined,
): CompanySearch {
    if (!websites || websites.length === 0) return search;
    const byCik = new Map(
        websites.map((entry) => [entry.cik, entry.websiteUrl]),
    );
    const enrich = (candidate: CompanyCandidate) => {
        const websiteUrl = byCik.get(candidate.cik);
        return websiteUrl && !candidate.websiteUrl
            ? { ...candidate, websiteUrl }
            : candidate;
    };
    return {
        ...search,
        candidates: search.candidates.map(enrich),
        pageItems: search.pageItems.map(enrich),
    };
}
