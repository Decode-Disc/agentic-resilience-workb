import type {
    SecCompanyMatch,
    SecCompanyResolver,
} from "@convex/companyResolution";
import { parseProviderDate } from "@convex/domain/documentDates";
import { normalizeCik } from "@convex/domain/secUrls";
import {
    isTransientProviderHttpStatus,
    type ObserveProviderDispatch,
    preparationFailureCode,
    providerRetryAfterAt,
} from "@convex/domain/sourcePreparationAuthority";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import { companySearchResultLimit } from "@convex/resourceLimits";
import {
    DEFAULT_SEC_TIMEOUT_MS,
    MAX_APPROVED_SOURCE_BYTES,
    MAX_SEC_ATTEMPTS,
    SEC_COMPANY_INDEX_CACHE_TTL_MS,
} from "@convex/resourcePolicy";
import { ConvexError } from "convex/values";
import Fuse from "fuse.js";

type SecDispatchOutcome =
    | Parameters<ObserveProviderDispatch>[0]
    | "not_dispatched";

export type SecFetchInit = RequestInit & {
    observeDispatch?: (outcome: SecDispatchOutcome) => void;
    observeResponse?: (response: Response) => void;
};

type ProviderAttempt = {
    operation: "resolve_company" | "retrieve_filing_html";
    operationKey: string;
    status: "started" | "succeeded" | "failed";
    attempt: number;
    latencyMs?: number;
    errorCode?: string;
    dispatchOutcome?: SecDispatchOutcome;
    httpStatus?: number;
    retryAfterAt?: number;
};

type SecCompanyResolverDependencies = {
    fetch: typeof globalThis.fetch;
    now: () => number;
    recordAttempt: (
        attempt: ProviderAttempt,
    ) => Promise<{ shouldExecute: boolean; retryAt?: number }>;
    operationScope?: string;
    timeoutMs?: number;
    maxAttempts?: 1 | 2 | 3;
    firstAttempt?: 1 | 2 | 3;
    deadlineAt?: number;
    signal?: AbortSignal;
    companyIndexCacheTtlMs?: number;
};

const MAX_FUZZY_COMPANY_SCORE = 0.45;

type SecRetryTiming = {
    now: () => number;
    deadlineAt?: number;
    signal?: AbortSignal;
};

/** Uses the persisted retry time and stops at the caller's execution deadline. */
export async function waitForSecRetry(
    retryAt: number | undefined,
    timing: SecRetryTiming,
): Promise<boolean> {
    if (retryAt === undefined) return false;
    const { now, deadlineAt = Infinity, signal } = timing;
    const currentTime = now();
    if (retryAt >= deadlineAt) return false;
    signal?.throwIfAborted();
    if (retryAt > currentTime) {
        await new Promise<void>((resolve, reject) => {
            const finish = () => {
                signal?.removeEventListener("abort", abort);
                resolve();
            };
            const timer = setTimeout(finish, retryAt - currentTime);
            const abort = () => {
                clearTimeout(timer);
                reject(signal?.reason);
            };
            signal?.addEventListener("abort", abort, { once: true });
        });
    }
    signal?.throwIfAborted();
    return now() < deadlineAt;
}

/** A server cooldown refuses admission before a receipt or dispatch is created. */
export async function admitSecAttempt<T>(
    admit: () => Promise<T>,
    timing: SecRetryTiming,
): Promise<T> {
    while (true) {
        try {
            return await admit();
        } catch (error) {
            if (
                !(error instanceof ConvexError) ||
                preparationFailureCode(error) !== "recovery_cooldown" ||
                typeof error.data?.retryAt !== "number" ||
                typeof error.data?.retryAfterMs !== "number" ||
                !(await waitForSecRetry(
                    Math.max(
                        error.data.retryAt,
                        timing.now() + error.data.retryAfterMs,
                    ),
                    timing,
                ))
            )
                throw error;
        }
    }
}

export function secHttpFailureCode(status: number): string {
    return status === 429 ? "sec_rate_limit" : `http_${status}`;
}

class SecHttpError extends Error {
    constructor(
        message: string,
        readonly httpStatus: number,
        readonly retryAfterAt?: number,
    ) {
        super(message);
        this.name = "SecHttpError";
    }
}

class SecTimeoutError extends Error {
    constructor() {
        super("SEC request exceeded its application timeout");
        this.name = "SecTimeoutError";
    }
}

type CompanyIndexEntry = {
    cik: string;
    legalName: string;
    ticker: string;
    exchange: string;
    /** Precomputed at index load so a warm search never re-normalizes every name. */
    normalizedName: string;
    normalizedTicker: string;
};

type CachedCompanyIndex = {
    expiresAt: number;
    companies: ReadonlyArray<CompanyIndexEntry>;
    fuse: Fuse<CompanyIndexEntry>;
};

/**
 * SEC requires every client to identify itself and answers an undeclared or unacceptable identity with a definitive 403, so without `SEC_USER_AGENT` no SEC request is sent and no cached SEC data is served.
 * Read on every use because Convex can replace the environment between Node invocations.
 */
function configuredSecUserAgent(): string | undefined {
    return process.env.SEC_USER_AGENT?.trim() || undefined;
}

/** Whether the deployment declares a SEC identity; best-effort callers check this instead of catching `sec_not_configured`. */
export function secIdentityConfigured(): boolean {
    return configuredSecUserAgent() !== undefined;
}

/** The SEC client identity the pinned transport sends; refuses with `sec_not_configured` when the deployment declares none. */
export function secUserAgent(): string {
    const userAgent = configuredSecUserAgent();
    if (!userAgent) throw executionError("sec_not_configured");
    return userAgent;
}

let cachedCompanyIndex: CachedCompanyIndex | null = null;
let inFlightCompanyIndex: Promise<CachedCompanyIndex> | null = null;

export function resetSecCompanyIndexCache(): void {
    cachedCompanyIndex = null;
    inFlightCompanyIndex = null;
}

export type SecCompanyEvidenceResolver = Pick<SecCompanyResolver, "search"> & {
    /** Loads the shared company index ahead of the first search; a no-op while it is cached. */
    warmUp(): Promise<void>;
    retrieveDocumentHtml(
        url: string,
        options?: { maxBytes?: number },
    ): Promise<string>;
};

function normalizeExchange(value: string): string {
    return value.trim().toUpperCase();
}

function normalizeSearchText(value: string): string {
    return value
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .replace(/\s+/g, " ");
}

function deterministicSearchScore(
    entry: CompanyIndexEntry,
    normalizedQuery: string,
    searchedCik: string | null,
): number | null {
    const normalizedName = entry.normalizedName;
    const normalizedTicker = entry.normalizedTicker;
    if (entry.cik === searchedCik) {
        return 0;
    }
    if (normalizedTicker === normalizedQuery) {
        return 1;
    }
    if (normalizedName === normalizedQuery) {
        return 2;
    }
    if (normalizedName.startsWith(normalizedQuery)) {
        return 3;
    }
    if (normalizedTicker.startsWith(normalizedQuery)) {
        return 4;
    }
    if (normalizedName.includes(normalizedQuery)) {
        return 5;
    }
    return null;
}

/** Search candidates expose only the snapshot fields; the precomputed search keys stay inside the index. */
function toSearchCandidate(company: CompanyIndexEntry): SecCompanyMatch {
    return {
        cik: company.cik,
        legalName: company.legalName,
        ticker: company.ticker,
        exchange: company.exchange,
        investorRelationsUrl: undefined,
        websiteUrl: undefined,
        websiteUrlSource: undefined,
    };
}

/** The SEC index lists a company once per ticker; a dossier is about the company, so ranked results keep each CIK's best-ranked row. */
function oncePerCompany(
    ranked: ReadonlyArray<CompanyIndexEntry>,
): CompanyIndexEntry[] {
    const seen = new Set<string>();
    return ranked.filter(({ cik }) => !seen.has(cik) && seen.add(cik));
}

function extractCikSearch(query: string): string | null {
    const trimmedQuery = query.trim();
    if (/^\d+$/.test(trimmedQuery)) {
        return normalizeCik(trimmedQuery);
    }

    try {
        const url = new URL(trimmedQuery);
        if (
            url.protocol !== "https:" ||
            !(url.hostname === "sec.gov" || url.hostname.endsWith(".sec.gov"))
        ) {
            return null;
        }
        const cikParameter = url.searchParams.get("CIK");
        const pathCik =
            /\/data\/0*(\d+)(?:\/|$)/i.exec(url.pathname)?.[1] ??
            /CIK0*(\d+)/i.exec(url.pathname)?.[1];
        const cik = cikParameter ?? pathCik;
        return cik && /^\d+$/.test(cik) ? normalizeCik(cik) : null;
    } catch {
        return null;
    }
}

function parseCompanyIndex(value: unknown): ReadonlyArray<CompanyIndexEntry> {
    if (
        typeof value !== "object" ||
        value === null ||
        !("fields" in value) ||
        !Array.isArray(value.fields) ||
        !("data" in value) ||
        !Array.isArray(value.data)
    ) {
        throw new Error("SEC company index response is invalid");
    }
    const fields = value.fields;
    const cikIndex = fields.indexOf("cik");
    const nameIndex = fields.indexOf("name");
    const tickerIndex = fields.indexOf("ticker");
    const exchangeIndex = fields.indexOf("exchange");
    if ([cikIndex, nameIndex, tickerIndex, exchangeIndex].includes(-1)) {
        throw new Error("SEC company index fields are incomplete");
    }

    return value.data.flatMap((row): ReadonlyArray<CompanyIndexEntry> => {
        if (!Array.isArray(row)) {
            return [];
        }
        const cik = row[cikIndex];
        const legalName = row[nameIndex];
        const ticker = row[tickerIndex];
        const exchange = row[exchangeIndex];
        if (
            (typeof cik !== "string" && typeof cik !== "number") ||
            typeof legalName !== "string" ||
            typeof ticker !== "string" ||
            typeof exchange !== "string"
        ) {
            return [];
        }
        const upperTicker = ticker.toUpperCase();
        return [
            {
                cik: normalizeCik(cik),
                legalName,
                ticker: upperTicker,
                exchange: normalizeExchange(exchange),
                normalizedName: normalizeSearchText(legalName),
                normalizedTicker: upperTicker.toLowerCase(),
            },
        ];
    });
}

const IR_SUBDOMAIN_PREFIXES = ["investor.", "investors.", "ir."];
const IR_VENDOR_HOSTS = new Set(["q4ir.com", "q4inc.com", "nasdaqomx.com"]);

/**
 * Decides whether a SEC `investorWebsite` URL can double as the company's
 * marketing/customer website. Returns the URL only when it is HTTPS, hosted on
 * a non-IR subdomain, and not on a known IR-vendor host (q4ir, q4inc,
 * nasdaqomx). Otherwise returns `undefined` so the website cascade can move on
 * to Exa / HEAD-probe / fallback.
 *
 * Note: this is a conservative filter. Some companies host their IR page on a
 * /investors path of the root domain (e.g. acme.com/investors); those are
 * accepted as the marketing website, since the host is the company root.
 */
export function classifyIrAsWebsite(
    investorRelationsUrl: string | undefined,
): string | undefined {
    if (!investorRelationsUrl) {
        return undefined;
    }
    let url: URL;
    try {
        url = new URL(investorRelationsUrl);
    } catch {
        return undefined;
    }
    if (url.protocol !== "https:") {
        return undefined;
    }
    const hostname = url.hostname.toLowerCase();
    if (IR_SUBDOMAIN_PREFIXES.some((prefix) => hostname.startsWith(prefix))) {
        return undefined;
    }
    const bosslessHost = hostname.replace(/^www\./, "");
    const baseDomain = bosslessHost.split(".").slice(-2).join(".");
    if (IR_VENDOR_HOSTS.has(baseDomain) || IR_VENDOR_HOSTS.has(bosslessHost)) {
        return undefined;
    }
    return investorRelationsUrl;
}

function parseSubmission(value: unknown): SecCompanyMatch {
    if (
        typeof value !== "object" ||
        value === null ||
        !("cik" in value) ||
        (typeof value.cik !== "string" && typeof value.cik !== "number") ||
        !("name" in value) ||
        typeof value.name !== "string" ||
        !("tickers" in value) ||
        !Array.isArray(value.tickers) ||
        typeof value.tickers[0] !== "string" ||
        !("exchanges" in value) ||
        !Array.isArray(value.exchanges) ||
        typeof value.exchanges[0] !== "string"
    ) {
        throw new Error("SEC company submission response is invalid");
    }
    const investorRelationsUrl =
        "investorWebsite" in value &&
        typeof value.investorWebsite === "string" &&
        value.investorWebsite.length > 0
            ? value.investorWebsite
            : undefined;
    // Today: SEC IR url doubles as the marketing website only when it isn't an
    // IR-vendor subdomain (investor./ir./q4ir./…). The Exa + HEAD-probe
    // cascade is the next slice and will populate websiteUrl for the long
    // tail of companies whose SEC IR url is a vendor subdomain.
    const websiteUrl = classifyIrAsWebsite(investorRelationsUrl);
    return {
        cik: normalizeCik(value.cik),
        legalName: value.name,
        ticker: value.tickers[0].toUpperCase(),
        exchange: normalizeExchange(value.exchanges[0]),
        investorRelationsUrl,
        websiteUrl,
        websiteUrlSource: websiteUrl ? "sec_ir" : undefined,
    };
}

export type SecFilingRow = {
    accessionNumber: string;
    form: string;
    filingDate: string;
    primaryDocument: string;
};

type SecFilingList = {
    rows: SecFilingRow[];
    conflictingAccessions: string[];
    filingsError?: "sec_submissions_malformed";
};

type SecAnnex = {
    name: string;
    filingFrom: string;
    filingTo: string;
};

type SecSubmissionsFile = SecFilingList & {
    company?: SecCompanyMatch;
    annexes: SecAnnex[];
};

/** SEC archive paths use compact accessions, while filing records use dashed accessions. */
export function canonicalSecAccession(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    if (/^\d{10}-\d{2}-\d{6}$/.test(value)) return value;
    if (!/^\d{18}$/.test(value)) return undefined;
    return `${value.slice(0, 10)}-${value.slice(10, 12)}-${value.slice(12)}`;
}

function secObject(value: unknown): Record<string, unknown> | undefined {
    if (typeof value === "object" && value !== null && !Array.isArray(value))
        return value as Record<string, unknown>;
    return undefined;
}

function isSecFilingDay(value: unknown): value is string {
    return (
        typeof value === "string" &&
        parseProviderDate(value)?.precision === "day"
    );
}

function parseFilingColumns(value: unknown): SecFilingList {
    const { accessionNumber, form, filingDate, primaryDocument } =
        secObject(value) ?? {};
    const malformed = {
        rows: [],
        conflictingAccessions: [],
        filingsError: "sec_submissions_malformed",
    } satisfies SecFilingList;
    if (
        !Array.isArray(accessionNumber) ||
        !Array.isArray(form) ||
        !Array.isArray(filingDate) ||
        !Array.isArray(primaryDocument) ||
        form.length !== accessionNumber.length ||
        filingDate.length !== accessionNumber.length ||
        primaryDocument.length !== accessionNumber.length
    ) {
        return malformed;
    }

    const rows = new Map<string, SecFilingRow>();
    const dates = new Map<string, string>();
    const conflicts = new Set<string>();
    for (let index = 0; index < accessionNumber.length; index++) {
        const accession = canonicalSecAccession(accessionNumber[index]);
        if (!accession) return malformed;
        const date: unknown = filingDate[index];
        if (typeof date !== "string") continue;
        const previousDate = dates.get(accession);
        if (previousDate !== undefined && previousDate !== date)
            conflicts.add(accession);
        dates.set(accession, date);

        const filingForm: unknown = form[index];
        const document: unknown = primaryDocument[index];
        if (
            !rows.has(accession) &&
            isSecFilingDay(date) &&
            typeof filingForm === "string" &&
            filingForm.trim().length > 0 &&
            typeof document === "string" &&
            document.trim().length > 0
        ) {
            rows.set(accession, {
                accessionNumber: accession,
                form: filingForm,
                filingDate: date,
                primaryDocument: document,
            });
        }
    }

    return {
        rows: [...rows.values()].filter(
            (row) => !conflicts.has(row.accessionNumber),
        ),
        conflictingAccessions: [...conflicts],
    };
}

export function secSubmissionsFileIdentity(name: string) {
    const match = /^CIK(\d{10})(-submissions-\d{3})?\.json$/.exec(name);
    if (!match?.[1]) return undefined;
    return {
        cik: normalizeCik(match[1]),
        source: match[2] ? ("annex" as const) : ("recent" as const),
    };
}

function parseAnnexes(value: unknown, cik: string): SecAnnex[] {
    if (!Array.isArray(value)) return [];
    const annexes = new Map<string, SecAnnex>();
    for (const entry of value) {
        const { name, filingFrom, filingTo } = secObject(entry) ?? {};
        if (typeof name !== "string" || annexes.has(name)) continue;
        const file = secSubmissionsFileIdentity(name);
        if (
            file?.cik === cik &&
            file.source === "annex" &&
            isSecFilingDay(filingFrom) &&
            isSecFilingDay(filingTo) &&
            filingFrom <= filingTo
        ) {
            annexes.set(name, { name, filingFrom, filingTo });
        }
    }
    return [...annexes.values()];
}

function parseRecentSubmissions(value: unknown, expectedCik: string) {
    const company = parseSubmission(value);
    if (company.cik !== normalizeCik(expectedCik))
        throw new Error("sec_identity_mismatch");
    const filings = secObject(secObject(value)?.filings);
    return {
        company,
        ...parseFilingColumns(filings?.recent),
        annexes: parseAnnexes(filings?.files, company.cik),
    };
}

/** Annexes carry no company identity. Their CIK must come from the validated recent file. */
export function parseSubmissionsFile(
    value: unknown,
    expected: { kind: "recent"; cik: string } | { kind: "annex" },
): SecSubmissionsFile {
    return expected.kind === "recent"
        ? parseRecentSubmissions(value, expected.cik)
        : { ...parseFilingColumns(value), annexes: [] };
}

async function readSecBody(
    response: Response,
    maxBytes: number,
    signal: AbortSignal,
    aborted: Promise<never>,
): Promise<string> {
    const declared = Number(response.headers.get("content-length"));
    if (declared > maxBytes) {
        await response.body?.cancel();
        throw new Error(
            `Document exceeds declared limit of ${maxBytes} bytes (got ${declared})`,
        );
    }
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
        while (true) {
            const { done, value } = await Promise.race([
                reader.read(),
                aborted,
            ]);
            if (done) break;
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
                await reader.cancel();
                throw new Error(
                    `Document exceeds limit of ${maxBytes} bytes during streaming`,
                );
            }
            chunks.push(value);
        }
    } finally {
        if (signal.aborted) void reader.cancel(signal.reason).catch(() => {});
        reader.releaseLock();
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    const text = new TextDecoder().decode(merged);
    if (new TextEncoder().encode(text).byteLength > maxBytes)
        throw new Error(
            `Document exceeds limit of ${maxBytes} bytes after decoding`,
        );
    return text;
}

/**
 * Creates the SEC transport adapter. It maps provider JSON into application
 * types and delegates rate limiting and attempt persistence to the Action.
 */
export function createSecCompanyResolver(
    dependencies: SecCompanyResolverDependencies,
): SecCompanyEvidenceResolver {
    const resultLimit = companySearchResultLimit();
    const maxAttempts = dependencies.maxAttempts ?? MAX_SEC_ATTEMPTS;
    async function request<T>(
        operation: ProviderAttempt["operation"],
        url: string,
        media: "json" | "filing_document",
        maxBytes: number,
        decode: (text: string) => T,
    ): Promise<T> {
        const operationKey = `${dependencies.operationScope ?? "sec"}:${operation}:${url}`;
        for (
            let attempt = dependencies.firstAttempt ?? 1;
            attempt <= maxAttempts;
            attempt++
        ) {
            dependencies.signal?.throwIfAborted();
            if (dependencies.now() >= (dependencies.deadlineAt ?? Infinity))
                throw new SecTimeoutError();
            const lease = await admitSecAttempt(
                () =>
                    dependencies.recordAttempt({
                        operation,
                        operationKey,
                        attempt,
                        status: "started",
                    }),
                dependencies,
            );
            if (!lease.shouldExecute)
                throw new Error("SEC provider attempt was already recorded");

            const startedAt = dependencies.now();
            const remaining = (dependencies.deadlineAt ?? Infinity) - startedAt;
            let responseStatus: number | undefined;
            let retryAfterAt: number | undefined;
            let dispatchOutcome: SecDispatchOutcome = "unknown";
            const controller = new AbortController();
            const timeout = setTimeout(
                () => controller.abort(new SecTimeoutError()),
                Math.min(
                    remaining,
                    dependencies.timeoutMs ?? DEFAULT_SEC_TIMEOUT_MS,
                ),
            );
            const signal = dependencies.signal
                ? AbortSignal.any([controller.signal, dependencies.signal])
                : controller.signal;
            let abort: (() => void) | undefined;
            const aborted = new Promise<never>((_, reject) => {
                abort = () => reject(signal.reason);
                if (signal.aborted) abort();
                else signal.addEventListener("abort", abort, { once: true });
            });
            const observeResponse = (response: Response) => {
                if (responseStatus !== undefined) return;
                responseStatus = response.status;
                dispatchOutcome = "response_received";
                retryAfterAt = providerRetryAfterAt(
                    response.headers.get("retry-after"),
                    dependencies.now(),
                );
            };
            const init: SecFetchInit = {
                headers: {
                    Accept:
                        media === "json"
                            ? "application/json"
                            : "text/html,application/xhtml+xml,text/plain,*/*",
                },
                redirect: "manual",
                signal,
                observeDispatch: (outcome) => {
                    dispatchOutcome = outcome;
                },
                observeResponse,
            };
            let result: { value: T } | { error: unknown };
            try {
                const response = signal.aborted
                    ? await aborted
                    : await Promise.race([
                          dependencies.fetch(url, init),
                          aborted,
                      ]);
                observeResponse(response);
                if (!response.ok) {
                    await Promise.race([response.body?.cancel(), aborted]);
                    throw new SecHttpError(
                        `SEC request failed with ${response.status}`,
                        response.status,
                        retryAfterAt,
                    );
                }
                result = {
                    value: decode(
                        await readSecBody(response, maxBytes, signal, aborted),
                    ),
                };
            } catch (error) {
                result = { error: signal.aborted ? signal.reason : error };
            } finally {
                clearTimeout(timeout);
                if (abort) signal.removeEventListener("abort", abort);
            }

            const telemetry = {
                operation,
                operationKey,
                attempt,
                latencyMs: Math.max(0, dependencies.now() - startedAt),
                dispatchOutcome,
                httpStatus: responseStatus,
                retryAfterAt,
            };
            if ("value" in result) {
                await dependencies.recordAttempt({
                    ...telemetry,
                    status: "succeeded",
                });
                return result.value;
            }

            const { error } = result;
            const settlement = await dependencies.recordAttempt({
                ...telemetry,
                status: "failed",
                errorCode:
                    error instanceof SecHttpError
                        ? secHttpFailureCode(error.httpStatus)
                        : (preparationFailureCode(error) ??
                          executionFailureCode(error) ??
                          (error instanceof Error
                              ? error.name
                              : "UnknownProviderError")),
            });
            if (
                !(error instanceof SecHttpError) ||
                !isTransientProviderHttpStatus(error.httpStatus) ||
                attempt === maxAttempts ||
                !(await waitForSecRetry(settlement.retryAt, dependencies))
            )
                throw error;
        }
        throw new Error("SEC request exhausted its retry budget");
    }

    function retrieveDocumentHtml(
        url: string,
        options: { maxBytes?: number } = {},
    ) {
        return request(
            "retrieve_filing_html",
            url,
            "filing_document",
            options.maxBytes ?? MAX_APPROVED_SOURCE_BYTES,
            (text) => text,
        );
    }

    async function loadCompanyIndex(): Promise<CachedCompanyIndex> {
        const ttlMs =
            dependencies.companyIndexCacheTtlMs ??
            SEC_COMPANY_INDEX_CACHE_TTL_MS;
        const now = dependencies.now();
        // Without an identity the cache is bypassed, so the request path refuses and records the attempt like every other SEC caller.
        const reusable = ttlMs > 0 && configuredSecUserAgent() !== undefined;
        if (
            reusable &&
            cachedCompanyIndex !== null &&
            now < cachedCompanyIndex.expiresAt
        ) {
            return cachedCompanyIndex;
        }
        if (reusable && inFlightCompanyIndex) return inFlightCompanyIndex;
        const loadPromise = (async () => {
            const value = await request(
                "resolve_company",
                "https://www.sec.gov/files/company_tickers_exchange.json",
                "json",
                MAX_APPROVED_SOURCE_BYTES,
                (text): unknown => JSON.parse(text),
            );
            const companies = parseCompanyIndex(value);
            const fuse = new Fuse(companies, {
                keys: ["legalName"],
                includeScore: true,
                threshold: 0.3,
                ignoreLocation: true,
                ignoreDiacritics: true,
                minMatchCharLength: 2,
                useTokenSearch: true,
                tokenMatch: "all",
            });
            const entry: CachedCompanyIndex = {
                expiresAt: dependencies.now() + Math.max(0, ttlMs),
                companies,
                fuse,
            };
            if (ttlMs > 0) {
                cachedCompanyIndex = entry;
            }
            return entry;
        })();
        if (ttlMs > 0) {
            inFlightCompanyIndex = loadPromise;
        }
        try {
            return await loadPromise;
        } finally {
            if (inFlightCompanyIndex === loadPromise) {
                inFlightCompanyIndex = null;
            }
        }
    }

    return {
        retrieveDocumentHtml,
        async warmUp() {
            await loadCompanyIndex();
        },
        async search(query) {
            const { companies, fuse } = await loadCompanyIndex();
            const normalizedQuery = normalizeSearchText(query);
            const searchedCik = extractCikSearch(query);
            const deterministicMatches = companies
                .flatMap((entry) => {
                    const score = deterministicSearchScore(
                        entry,
                        normalizedQuery,
                        searchedCik,
                    );
                    return score === null ? [] : [{ score, company: entry }];
                })
                .sort(
                    (left, right) =>
                        left.score - right.score ||
                        left.company.legalName.localeCompare(
                            right.company.legalName,
                        ),
                );
            if (deterministicMatches.length > 0) {
                return oncePerCompany(
                    deterministicMatches.map(({ company }) => company),
                )
                    .slice(0, resultLimit)
                    .map(toSearchCandidate);
            }

            const fuzzyMatches = fuse
                .search(normalizedQuery, {
                    limit: resultLimit,
                })
                .filter(
                    ({ score }) =>
                        score !== undefined && score <= MAX_FUZZY_COMPANY_SCORE,
                )
                .map(({ item }) => item);

            return oncePerCompany(fuzzyMatches).map(toSearchCandidate);
        },
    };
}
