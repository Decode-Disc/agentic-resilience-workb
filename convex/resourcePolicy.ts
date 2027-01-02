/** Authored application resource policy. No environment or deployment dependencies.
 * Counts, byte capacities and elapsed-time policies are distinct. Runtime callers
 * combine these defaults with immutable grants and actual provider capabilities;
 * changing a default never renews or enlarges an existing grant.
 */

/** Newly admitted work pins this contract; absent or unknown pins grant no dispatch authority. */
export const RESOURCE_POLICY_VERSION = "authority_native_v1";

/** Maximum consecutive JSON whitespace characters outside strings in a structured reply. */
export const STRUCTURED_OUTPUT_POLICY = {
    version: "structured_json_whitespace_v1",
    maxConsecutiveWhitespace: 4096,
} as const;
export type StructuredOutputPolicy = {
    version: string;
    maxConsecutiveWhitespace: number;
};
export function supportsStructuredOutputPolicy(
    policy: StructuredOutputPolicy | undefined,
): policy is StructuredOutputPolicy {
    return (
        policy?.version === STRUCTURED_OUTPUT_POLICY.version &&
        Number.isSafeInteger(policy.maxConsecutiveWhitespace) &&
        policy.maxConsecutiveWhitespace > 0
    );
}

/** Resolve immutable dispatch authority, never a guessed per-generation completion allowance. */
export function resolveGenerationAuthority(
    authority: { resourcePolicy?: string; deadlineAt?: number } | undefined,
    now: number,
    executionDeadlineAt?: number,
) {
    if (authority?.resourcePolicy !== RESOURCE_POLICY_VERSION)
        return {
            kind: "blocked" as const,
            code: "resource_policy_unsupported" as const,
        };
    const deadlineAt = authority.deadlineAt;
    if (
        typeof deadlineAt !== "number" ||
        !Number.isSafeInteger(deadlineAt) ||
        deadlineAt <= now
    )
        return {
            kind: "blocked" as const,
            code: "execution_deadline" as const,
        };
    if (
        executionDeadlineAt !== undefined &&
        (!Number.isSafeInteger(executionDeadlineAt) ||
            executionDeadlineAt <= now)
    )
        return {
            kind: "blocked" as const,
            code: "node_action_deadline" as const,
        };
    const effectiveDeadlineAt = Math.min(
        deadlineAt,
        executionDeadlineAt ?? Infinity,
    );
    return {
        kind: "ready" as const,
        deadlineAt: effectiveDeadlineAt,
        timeoutMs: effectiveDeadlineAt - now,
    };
}

/** Receipt fencing may outlive dispatch authority; this grace never permits I/O or adoption. */
export const MODEL_SETTLEMENT_GRACE_MS = 10_000;
/** Standard Convex Node action limit. Self-hosted overrides require verified deployment evidence.
 * Source: convex-backend d26741f4bfc42bf175f409e9bf1cba6a8e052c29, crates/common/src/knobs.rs NODE_ACTION_USER_TIMEOUT_SECS.
 */
export const CONVEX_NODE_ACTION_TIMEOUT_MS = 600_000;
/** Capture once at action entry, before preparation. Leave the existing receipt-settlement grace for controlled interruption. */
export function nodeActionGenerationDeadline(startedAt: number) {
    return (
        startedAt + CONVEX_NODE_ACTION_TIMEOUT_MS - MODEL_SETTLEMENT_GRACE_MS
    );
}
/**
 * Generation deadline of the acknowledgement, from the start of its action and capped by the
 * mission deadline. An acknowledgement arriving after the research has progressed is no longer useful.
 * Source: 20 measured calls, median 2.7 s, longest 4.5 s. Expiry stores no acknowledgement and leaves
 * the research unaffected.
 */
export const FIRST_REPLY_TIMEOUT_MS = 20_000;
/** Public controller catalogue retrieval only, never model generation completion. */
export const RESPONSE_CONTROL_METADATA_TIMEOUT_MS = 30_000;
/** Existing non-generative embedding receipt fence; expiry cannot authorize replay. */
export const SOURCE_EMBEDDING_PROVIDER_LEASE_MS = 70_000;

// Admission and bounded collection views. Exhaustion is handled by their domain owner.
export const MAX_ANALYSES_PER_VISITOR = 3;
export const BROWSER_QUALIFICATION_MAX_REQUESTS = 20;
export const BROWSER_QUALIFICATION_MAX_COST_USD = 0.5;
/** Historical aggregate Sources receipt envelope, including technical I/O. */
export const MAX_SOURCES_QUALIFICATION_RECEIPTS = 128;
/**
 * Maximum independent documentary controls (`submit_documentary_qualification` /
 * `request_documentary_check`) admitted concurrently within one Source preparation turn.
 * Kind: concurrency bound, not a work or time cutoff.
 * Purpose: allow independent captures submitted in the same turn to overlap while staying
 * within qualification budget reservation ceilings; controls of the same source or capture stay sequential,
 * and a budget that cannot hold one more reservation lowers the effective concurrency.
 * Unit: simultaneous in-flight documentary control operations per mission.
 * Source: 3-arm paid measurement on 6 recorded controls (`z-ai/glm-5.3-flash`, 2026-12-26):
 * concurrency=3 cut wall clock from 305.1 s to 155.9 s (1.96x speedup), while lighter
 * reasoning (`low`) yielded no speedup (326.4 s).
 * Exhaustion behavior: additional independent controls stay pending and start when one settles;
 * a direct dispatch past the ceiling receives `operation_in_progress`.
 */
export const MAX_CONCURRENT_DOCUMENTARY_CONTROLS = 3;
/**
 * Additional runs of a mutation that lost every attempt Convex makes for a call from an action.
 * Kind: anti-runaway bound, not a work or time cutoff.
 * Purpose: operations of one mission that settle together must not interrupt it by changing the
 * rows a sibling reads. A failed attempt committed nothing, so running it again repeats no effect.
 * Unit: runs of one mutation call, each with Convex's own five executions; delays in milliseconds.
 * Source: two interruptions observed on 2026-12-27 with three controls in flight, one in a paid run
 * and one in a free rehearsal on the local backend.
 * Exhaustion behavior: the conflict reaches the caller, which records an interruption.
 */
export const WRITE_CONFLICT_RETRY = {
    additionalAttempts: 6,
    initialDelayMs: 250,
    maximumDelayMs: 4_000,
} as const;
export const SOURCE_PREPARATION_WORK_LIMIT = 120;
export const SOURCE_PREPARATION_INCIDENT_LIMIT = 40;
export const COMPANY_SEARCH_RESULT_LIMIT = 40;
export const SOURCE_CANDIDATE_LIMIT = 48;
export const MAX_INITIAL_SOURCE_CANDIDATES = SOURCE_CANDIDATE_LIMIT;
export const SOURCE_RECOMMENDATION_CEILING = 24;
/** New preparations snapshot lexical retrieval; hybrid remains reachable only through explicit evaluation. */
export const SOURCE_RETRIEVAL_MODE = "lexical" as const;

// Transport/persistence capacities are bytes, not model-context tokens.
export const MAX_OPERATION_RESULT_BYTES = 64 * 1024;
/**
 * Platform constraint: a Convex document identifier encodes at most 23 bytes (5-byte table number, 16-byte
 * internal id, 2-byte footer) in unpadded base32, so it has at most 37 ASCII characters.
 * Source: get-convex/convex-backend@1868d1bc crates/value/src/id_v6.rs (MAX_BASE32_LEN).
 */
export const MAX_CONVEX_DOCUMENT_ID_CHARS = 37;
/**
 * Domain bound, in characters, on the research question that opens a dossier; the start screen states it and
 * dossier creation refuses above it as `message_capacity`.
 * The Research partner's dossier consultation can repeat the question three times (original request, analyst
 * request and conversation instruction) inside one result bounded by MAX_OPERATION_RESULT_BYTES. At three UTF-8
 * bytes per character those copies take at most 45,000 of its 65,536 bytes, leaving room for framing and sources.
 */
export const MAX_RESEARCH_REQUEST_CHARACTERS = 5_000;
// Storage layout only: larger logical responses are retained as verified fragments.
export const RETAINED_TEXT_INLINE_BYTES = 64 * 1024;
// Replaceable analyst preview; the complete response is retained and published separately.
export const CONVERSATION_PREVIEW_MAX_BYTES = 64 * 1024;
/**
 * Characters of visible reply text held back before the live preview starts.
 * Kind: display policy, not a resource limit; the reply itself is never shortened.
 * Purpose: while a response streams, nothing tells whether operations will follow its text, and
 * text beside operations is not shown, so short text is held until it is likely a reply.
 * Unit: UTF-16 code units (JavaScript string length) of the visible text; the preview starts above it.
 * Source: of 599 recorded intermediate texts 4 were longer than 1,000 characters and the median was
 * 207, while final answers run about 2,800 to 6,700 characters.
 * Exhaustion behavior: none; a shorter final answer simply appears when published.
 */
export const LIVE_PREVIEW_HOLD_CHARACTERS = 1_000;
/** Display bound for one retained replaced reply, so a turn's notes stay a small reactive read; the complete response stays in its invocation. */
export const TURN_NOTE_MAX_BYTES = 8 * 1024;
export const PREVIEW_CACHE_TTL_MS = 60 * 60 * 1000;
/** Larger screenshots remain returnable but are not retained in the preview cache. */
export const PREVIEW_CACHE_MAX_BYTES = 700 * 1024;
/** Preview render/HTTP/egress capacities. Exhaustion returns a typed preview error, never a truncated image. */
export const PREVIEW_POLICY = {
    maxConcurrentRenders: 3,
    renderTimeoutMs: 30_000,
    navigationTimeoutMs: 15_000,
    callerTimeoutMs: 35_000,
    maxRedirects: 5,
    maxResponseBytes: 10 * 1024 * 1024,
    maxConnections: 128,
    maxRequests: 256,
    maxTransferredBytes: 32 * 1024 * 1024,
    requestBodyBytes: 10_240,
    keepAliveTimeoutMs: 35_000,
    headersTimeoutMs: 36_000,
} as const;
export const MAX_APPROVED_SOURCE_BYTES = 16 * 1024 * 1024;
/**
 * Memory constraint: maximum `<` characters in one captured web page before DOM parsing,
 * a proxy for markup node count rather than bytes. Unit: occurrences of `<` in the decoded HTML.
 * Source: peak RSS of one page read in a standalone Node 26 process (2026-12-22, against
 * Convex's 512 MiB Node action limit): 2 MiB of ordinary paragraphs (about 87,000 tags) used
 * 363 MiB, 1 MiB of very dense markup (about 262,000 tags) used 614 MiB, while a real 2.7 MiB
 * news page used 214 MiB. Effect: over the limit, `readWebPage` skips DOM parsing and returns
 * the existing fallback text with no declarations.
 */
export const MAX_WEB_PAGE_MARKUP_TAGS = 100_000;
/**
 * Anti-runaway bound: maximum nested elements below `body` before Article selection is skipped.
 * Unit: element nesting depth under `body`. Source: measured on this module (2026-12-22, Node 26):
 * 256 levels took 1.7 s, 512 levels 8 s and 1,000 levels over 25 s, cubic cost that blocks the
 * event loop, while the nine real pages nest at most 35 levels. Effect: beyond the limit,
 * `readWebPage` returns the existing fallback text while keeping declarations read from the head
 * and JSON-LD, and never runs Readability.
 */
export const MAX_WEB_PAGE_ELEMENT_DEPTH = 256;
/**
 * Memory constraint: maximum length of one JSON-LD block read for declarations or publication dates.
 * Unit: UTF-16 code units (JavaScript string length) of one `application/ld+json` script's text.
 * Purpose: parsed objects take many times the size of their text, so one large block can exhaust
 * the action's heap while the surrounding page is ordinary.
 * Source: measured 2026-12-29 on Node 26 outside Convex, for the date reader alone: one 2 MiB
 * block of empty objects added 154 MiB and a 16 MiB page of such blocks 266 MiB, against 401 MiB
 * with 4 MiB blocks, for a 512 MiB Node action of which about 121 MiB is used before reading.
 * Effect: a longer block gives no date and no declaration; the rest of the page is read.
 * Not covered: article extraction, where Readability parses every block itself and the nodes of
 * all blocks are held together; several blocks of empty objects can still exceed the memory.
 */
export const MAX_JSON_LD_SOURCE_LENGTH = 2 * 1024 * 1024;
export const MAX_NORMALIZED_ARTIFACT_BYTES = 16 * 1024 * 1024;
/**
 * Detection threshold for a cut web page text.
 * Kind: heuristic detection bound, not a retrieval, storage or budget limit.
 * Purpose: the last non-empty line must be long enough that a reader stopping mid-sentence is
 * plausible before its missing closing punctuation counts as a cut. A shorter final line is
 * usually a heading, caption or navigation remnant, so it is not evidence either way.
 * Unit: UTF-16 code units (JavaScript string length) of that last non-empty line.
 * Source: measured on 24 real reader texts on 2026-12-22; 60 characters found 2 real cuts and
 * no false one. A cut exactly at a sentence end stays undetectable by design.
 */
export const MIN_CUT_TEXT_LAST_LINE_CHARACTERS = 60;
/**
 * Detection threshold for a web page text shorter than its declared article.
 * Kind: heuristic detection bound, not a retrieval, storage or budget limit.
 * Purpose: a kept text holding fewer than this share of the words the page declares for its
 * article (`wordCount` or `articleBody`) is read as a teaser rather than the whole article.
 * Unit: share of declared words, both sides counted as `Intl.Segmenter` word-like segments.
 * Source: midway between two measured groups on 16 real pages: 13 whole articles kept at least
 * 97 % of the declared words, 3 teasers 26 %, 35 % and 47 %. Effect: below it, the reading is
 * partial, so the next reader is tried.
 */
export const MIN_DECLARED_ARTICLE_WORD_SHARE = 0.75;
export const MAX_CAPTURE_OBSERVED_METADATA_BYTES = 192 * 1024;
/**
 * Representation bound: maximum length of the label recorded beside one link seen in a page.
 * Unit: Unicode code points. Source: enough for an ordinary title while the
 * `MAX_OBSERVED_LINKS_PER_CAPTURE` links of one capture, at their longest address, literal
 * origin and label, stay within `MAX_CAPTURE_OBSERVED_METADATA_BYTES`. Effect: a longer label is cut at a code point; the
 * address is kept whole and nothing is refused.
 */
export const OBSERVED_LINK_LABEL_MAX_CHARACTERS = 80;
/**
 * Memory constraint: how much of one link text, `aria-label` or image `alt` is read to make a
 * label. Unit: UTF-16 code units, as written, of each run of blanks or of other characters in a
 * link's text, and of each whole `aria-label` or `alt` value.
 * Purpose: a value can be as long as the page, and cleaning it whole multiplies it in memory.
 * Source: several times what `OBSERVED_LINK_LABEL_MAX_CHARACTERS` can keep, so that leading
 * blanks are passed over. Effect: the rest of that run or value is not read, so an `aria-label`
 * or `alt` that starts with this many blank or invisible characters gives no label.
 */
export const OBSERVED_LINK_LABEL_SOURCE_MAX_LENGTH = 1024;
/**
 * Memory constraint: longest address, as a page writes it, that is resolved into a link.
 * Unit: UTF-16 code units. Purpose: resolving an address as long as the page encodes it into
 * several times its size. Source: links read from a 16 MiB page holding one Cyrillic address
 * peaked at 556 MiB of process memory (2026-12-29, Node 26), against Convex's 512 MiB Node
 * action limit; a recorded address is at most 2048 characters once resolved. Effect: a longer
 * one is not recorded; the other links of the page are.
 */
export const OBSERVED_LINK_ADDRESS_SOURCE_MAX_LENGTH = 64 * 1024;
/**
 * Domain bound: maximum links recorded for one capture. Unit: distinct addresses of one page.
 * Purpose: keeps the recorded links of one capture readable and, with each label and literal
 * origin, within `MAX_CAPTURE_OBSERVED_METADATA_BYTES`. Source: `extractObservedDestinations`
 * and the finalization of a capture. Effect: the first addresses kept after filtering stay and
 * later ones are not recorded; a capture that submits more is refused as `capture_invalid`.
 */
export const MAX_OBSERVED_LINKS_PER_CAPTURE = 64;
export const MAX_EVIDENCE_ARTIFACT_BYTES = 16 * 1024 * 1024;
export const MAX_PREPARATION_DIAGNOSTIC_BYTES = 64 * 1024;
/**
 * Buffered untrusted provider JSON bound (bytes) for one Wikidata API response.
 * Purpose: the CIK search (at most two hits), the producer searches (one page of
 * items, with their English labels and aliases for the candidates) and the
 * single-property claims of one entity, where each claim carries a value, a rank,
 * optional qualifiers and references. Unit: UTF-8 bytes of the decoded body.
 * Source: the documented `query` search and `wbgetclaims` shapes, with headroom
 * for reference snaks. Exhaustion: typed `response_too_large`; the company
 * lookup falls back to the Exa search, the producer lookup fails.
 */
export const WIKIDATA_RESPONSE_MAX_BYTES = 64 * 1024;

// Extraction capacities; overflow must remain explicit, never an implied complete reading.
export const MAX_PASSAGES_PER_SOURCE = 512;
export const MAX_QUOTATION_CHARS = 4000;
export const MAX_REDIRECTS = 5;
/** Immutable research window of the existing Sources qualification contract, not a generation timeout. */
export const SOURCES_QUALIFICATION_RESEARCH_WINDOW_MS = 15 * 60_000;
export const MAX_HISTORICAL_SOURCE_CANDIDATES = 60;

// Domain input capacities: counts and UTF-16 code units, not byte or token quantities.
export const MAX_CLAIMS_PER_RUN = 128;
export const MAX_EVIDENCE_PER_CLAIM = 32;
export const MAX_DIMENSION_LINKS_PER_CLAIM = 10;
export const MAX_CLAIM_STATEMENT_CHARS = 1000;
export const MAX_CLAIM_RATIONALE_CHARS = 2000;
export const MAX_CLAIM_INPUT_PASSAGES = 4096;

// Embedding representation and conservative exposure; these are not measured token charges.
export const SOURCE_EMBEDDING_DIMENSIONS = 1024;
export const MAX_SOURCE_EMBEDDING_BATCH_TEXTS = 32;
export const MAX_SOURCE_EMBEDDING_TEXT_BYTES = 6000;
export const SOURCE_EMBEDDING_PRICE_CEILING_PER_MILLION_TOKENS = 0.012;
export const MAX_SOURCE_EMBEDDING_INPUT_BYTES = Math.floor(
    (0.01 * 1_000_000) / SOURCE_EMBEDDING_PRICE_CEILING_PER_MILLION_TOKENS,
);
export const MAX_SOURCE_EMBEDDING_ATTEMPTS = 128;
export const MAX_CONCURRENT_SOURCE_EMBEDDING_CALLS = 2;
export const MAX_SOURCE_SEARCH_RESULTS = 20_000;
export const MAX_SOURCE_SEARCH_BLOCKS = 100_000;

// Replay storage capacity and writer renewal are independent of generation deadlines.
export const PI_SESSION_MAX_BYTES = 32 * 1024 * 1024;
export const PI_COMMIT_MAX_BYTES = 512 * 1024;
export const PI_LEASE_RENEW_INTERVAL_MS = 25_000;
export const PI_SESSION_LEASE_MS = 90_000;
export const PI_REPLAY_PAGE_SIZE = 256;
export const PI_REPLAY_PAGE_MAX_BYTES = 2 * 1024 * 1024;
/**
 * Age after which a worker hands over instead of starting another model request. Kind: scheduling policy; exhaustion
 * reopens the session in a new worker, which reloads the whole retained log. The Node action limit still leaves a
 * request started at the end more than five minutes, and the longest measured one took 52 seconds.
 */
export const PI_WORKER_SLICE_MS = 240_000;
/** Consecutive identical settled refusals in simulation before the worker stops. Scope: simulated Pi generations only; live corrections stay bounded by budget authority. Operations refusals are stateless for a given input, so two repeats prove the loop. Completion corrections may legitimately repeat while a stub advances a snapshot counter (evidenced legitimate streak: four, sources completion-correction fixture), so completions allow that maximum plus one. Exhaustion: mission blocked with repetition_stop. */
export const SIMULATION_REPETITION_LIMITS = {
    operations: 2,
    completions: 5,
} as const;
export const PI_RETAINED_OPERATION_BATCH = 20;
export const PI_OPERATION_WAIT_POLL_MS = 30_000;
/**
 * How long a worker stays for a background result before a new worker takes over. Source: 25 measured documentary
 * controls took 10 to 97 seconds, 21 of them under 45; giving up earlier reloads the mission for each one.
 */
export const PI_IN_SLICE_WAIT_MS = 45_000;
export const PI_IN_SLICE_POLL_INTERVAL_MS = 300;
export const PI_SLICE_YIELD_SAFETY_MS = 1_000;

// Whole-mission authority, bounded history and structured-transport representations.
// These byte capacities are not native model-context token limits.
export const EXECUTION_WINDOW_MS = 15 * 60 * 1000;
export const HISTORY_PAGE_SIZE = 20;
/** Recent operation rows per conversation/mission preview; overflow remains inspectable in history. */
export const WORKBENCH_OPERATION_PREVIEW_SIZE = 32;
/** Completed operations one Research partner Reply may record; reaching it blocks the turn as out of context capacity. */
export const MAX_WORKBENCH_TURN_OPERATIONS = 128;
export const MAX_OBSERVABLE_OUTPUT_BYTES = 512 * 1024;
export const MAX_WORKING_NOTES_BYTES = 16 * 1024;
export const MAX_CONVERSATION_SCAN = 4096;
/** Per-page Convex database read ceiling (bytes) while scanning processed conversation deliveries; refuses as history_scan_capacity rather than splitting message content. */
export const MAX_CONVERSATION_SCAN_BYTES = 512 * 1024;
/**
 * Convex persistence capacity (bytes) for one response-control check entry on `agentConversationTurns`.
 * Bounded by Convex's 1 MiB document limit across `checksPerTurn = 2` (`factsJson`, `requestJson`,
 * `draft.text`, `wording` fit); overflows refuse as `context_capacity` or `review_capacity`.
 * This is a storage bound, not a model context token window (which is governed by the configured Decisions model).
 */
export const RESPONSE_CONTROL_MAX_INPUT_BYTES = 128 * 1024;
/**
 * Maximum buffered non-streaming Decisions HTTP response body (bytes) retained in private turn audit
 * (`agentConversationTurns.responseControl`). Overflow discards `rawResponseJson` with `response_capacity`.
 */
export const RESPONSE_CONTROL_MAX_RESPONSE_BYTES = 32 * 1024;

// Acquisition and metadata clocks/retries, not generation completion estimates.
export const MAX_SEC_ATTEMPTS = 2;
export const DEFAULT_SEC_TIMEOUT_MS = 10_000;
export const MAX_EXA_CONTENTS_ATTEMPTS = 2;
export const MAX_EXA_TEXT_CHARACTERS = 1_000_000;
export const DEFAULT_EXA_CONTENTS_TIMEOUT_MS = 120_000;
/**
 * Provider request timeout for one Firecrawl page scrape.
 * Kind: execution timeout for an external read, not a generation or storage limit.
 * Source: chosen (not the SDK default) so a blocked page does not hold the analyst
 * and the page can still be read through Exa within the same operation. The caller
 * sends the smaller of this value and the reading's remaining time, and waits
 * longer than it so Firecrawl's own answer and cost are normally received.
 */
export const DEFAULT_FIRECRAWL_SCRAPE_TIMEOUT_MS = 60_000;
export const COMPANY_PREFLIGHT_TTL_MS = 15 * 60 * 1000;
export const SEC_COMPANY_INDEX_CACHE_TTL_MS = 15 * 60 * 1000;
export const COMPANY_WEBSITE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const COMPANY_WEBSITE_TIMEOUT_MS = 5_000;
/**
 * Execution bounds of the background lookup of a document producer's official sites (Wikidata Action API).
 * `timeoutMs`: milliseconds for one whole lookup, a series of small requests (one search, one read per matching
 * organization, then the publisher search and its hits). It is not a provider limit: it ends a stalled series so
 * that its receipt can be settled. `maxAttempts`: lookups per document and delivery, aligned with the other I/O
 * attempt limits. `retryDelayMs`: wait after a failed lookup without a valid Retry-After, the minute over which
 * Wikimedia counts its request limits. Exhaustion: the outcome `lookup_unavailable`, which a later delivery
 * checks again.
 * Source: https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits
 */
export const PRODUCER_SITE_LOOKUP_POLICY = {
    timeoutMs: 60_000,
    maxAttempts: 2,
    retryDelayMs: 60_000,
} as const;
/**
 * Results asked of the one paid title search on a document producer's site: a domain bound, the most that the
 * base price of a search covers. Fewer matches are simply returned; a match beyond them is missed.
 * Source: https://exa.ai/pricing (Auto Search base price, with up to 10 results), checked 2026-12-22.
 */
export const PRODUCER_TITLE_SEARCH_RESULT_LIMIT = 10;
export const MANUAL_SOURCE_MAX_REDIRECTS = 5;
export const MANUAL_SOURCE_METADATA_MAX_BYTES = 2 * 1024 * 1024;
export const MANUAL_SOURCE_METADATA_TIMEOUT_MS = 10_000;
export const MANUAL_SOURCE_PREPARATION_TTL_MS = 10 * 60_000;

/** Per-boundary abuse and provider-rate admission. Periods are milliseconds; rates are event counts. */
export const RATE_LIMITS = {
    secRequests: { kind: "token bucket", rate: 8, period: 1000 },
    exaWebsiteGlobal: { kind: "fixed window", rate: 25, period: 15 * 60_000 },
    exaWebsitePerUser: { kind: "fixed window", rate: 12, period: 15 * 60_000 },
    sourceMetadataGlobal: {
        kind: "fixed window",
        rate: 60,
        period: 15 * 60_000,
    },
    sourceMetadataPerUser: {
        kind: "fixed window",
        rate: 12,
        period: 15 * 60_000,
    },
    invitationClaimGlobal: {
        kind: "fixed window",
        rate: 25,
        period: 15 * 60_000,
    },
    invitationClaimPerUser: {
        kind: "fixed window",
        rate: 5,
        period: 15 * 60_000,
    },
    previewRender: { kind: "fixed window", rate: 2, period: 30_000 },
} as const;

export const ADMIN_RECENT_EVENT_LIMIT = 50;
/** Rows an administration total reads before reporting "N+"; bounds the read of a count shown beside paged lists. */
export const ADMIN_COUNT_LIMIT = 1000;

/**
 * Centralized string/payload bounds for policy evaluations and the bounded
 * deterministic verifier. Enforced at the verifier registration/execution
 * boundary and at the policy commit boundary before any row is written.
 * Keeping the ceilings here gives the shared responsibility a single owner.
 */
export const MAX_POLICY_RULE_ID_CHARS = 64;

export const MAX_POLICY_REASON_CODE_CHARS = 64;

export const MAX_POLICY_SOURCE_ID_CHARS = 128;

export const MAX_POLICY_SOURCE_CATEGORY_CHARS = 64;

export const MAX_POLICY_PUBLISHER_IDENTITY_CHARS = 128;

export const MAX_POLICY_SOURCE_SEC_FORM_CHARS = 64;

export const MAX_POLICY_INPUT_HASH_CHARS = 128;

export const MAX_VERIFIER_STATEMENT_CHARS = 1000;

export const MAX_VERIFIER_REFERENCE_IDENTITY_CHARS = 256;

export const MAX_VERIFIER_INPUT_HASH_CHARS = 128;

// Shared cap on verifier output evidence reference arrays, enforced at both
// the adapter boundary and the policy commit boundary before any insert.
export const MAX_VERIFIER_EVIDENCE_REFERENCES = 32;

/** Throws when a string is longer than the configured ceiling for its field. */
export function assertWithinLength(
    value: string,
    max: number,
    label: string,
): void {
    if (typeof value !== "string" || value.length > max) {
        throw new Error(`${label} exceeds upper bound of ${max} chars`);
    }
}

export const MAX_FRAMING_AUTHORITY_REVISIONS = 128;

// Reserve the remaining result budget for documentary permissions and observed-link previews.
export const MAX_SAVED_MATERIAL_SEARCH_RESULT_BYTES = 30 * 1024;

/** Passage contexts one verified reading request may name; a caller needing more issues several requests. */
export const SOURCE_CONTEXT_MAX_PASSAGES = 128;

// Context selection and page sizes use UTF-16 offsets in verified capture text.
export const SOURCE_CONTEXT_NEIGHBOR_CHARACTERS = 512;
export const SOURCE_CONTEXT_PAGE_CHARACTERS = 6000;

export const MAX_INSPECTED_CAPTURES = 64;

export const SOURCE_COMPARISON_MAX_FINDINGS = 15;

export const SOURCE_COMPARISON_MAX_OUTPUT_BYTES = 700 * 1024;

export const MAX_QUALIFICATION_FINDINGS = 15;

/** Leaves room under Convex's transaction ceilings for authority, preparation and lifecycle reads. */
export const SOURCES_HANDOFF_READ_CAPACITY = {
    bytes: 10 * 1024 * 1024,
    ranges: 3072,
} as const;

/**
 * Domain capacity bound: exact passages cited by one qualification contribution or targeted documentary check.
 * Purpose: keep a submission analyst-readable and refuse unbounded model array emissions cleanly.
 * Scope/unit: one `documentaryEvidenceSelectionValidator` entry per `changes[].contribution.evidence`
 * or `request_documentary_check.evidence` call; an item count, not a byte ceiling.
 * Source: domain acceptance in `sources.ts` and `sourcesMission.ts` has always required 1–8 references.
 * Exhaustion: the tool JSON Schema declares `minItems`/`maxItems` from this constant, and domain validation rejects with
 * `qualification_invalid` or `documentary_check_invalid`; this creates no new resource allowance.
 */
export const SOURCES_MAX_EVIDENCE_REFERENCES = 8;

/** Longest explanation the documentary examiner's output schema accepts for one finding or restriction. */
export const DOCUMENTARY_DIAGNOSTIC_MAX_CHARS = 2000;

/** Analyst reader excerpts: cited passages with one neighbour each side, or the opening of an unqualified capture. The original stays one link away. */
export const SOURCES_READER_CONTEXT_PASSAGES = 1;
export const SOURCES_READER_OPENING_PASSAGES = 12;

/** Records removed per dossier-purge transaction; a byte-safe batch under Convex write limits, not a purge allowance. */
export const DOSSIER_PURGE_BATCH = 100;
// Leave transaction capacity for journal children and retained fragments.
export const DOSSIER_PURGE_PARENT_SCAN_BYTES = 2 * 1024 * 1024;

/**
 * Domain/anti-runaway bound: caps the contribution changes of one `submit_documentary_qualification` call
 * so a runaway array emission fails cleanly.
 * Source: a runaway `glm-5.3-flash` generation emitted 126 despite planning 7 (issue #37). At 15, two of
 * twelve recorded replies (2026-12-31) reached the bound, one by regrouping contributions only to fit it, so it stands
 * above the submissions observed. The model reads it as what one call accepts, not as a number to reach.
 * Exhaustion: enforced in the tool JSON Schema (`minItems`/`maxItems`) and domain validation (`qualification_invalid`).
 * It is not a total per capture (issue #156): later submissions add to the same qualification, whose growth is bounded by the
 * approved `controls` allowance and by the retention, completion, read and model capacities checked where they apply.
 */
export const SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS = 30;

/** Maximum authored documentary search length before provider dispatch. */
export const DOCUMENTARY_SEARCH_QUERY_MAX_CHARS = 512;

/**
 * Length, in Unicode code points, of the excerpt of one search result that an agent reads to choose what to open.
 * A domain bound that keeps one search answer readable beside its titles and addresses.
 * Source: Exa's own claim, a vendor benchmark not verified here, that 500 characters of
 * highlights answer as accurately as 8,000 characters of page text
 * (https://exa.ai/docs/search/highlights, read 2026-12-29).
 * Exhaustion: the number is requested from Exa and applied again by the application, which cuts the excerpt there;
 * the result is kept and the rest of its excerpt is not seen.
 */
export const SEARCH_EXCERPT_MAX_CHARACTERS = 500;

export const MAX_EXA_DISCOVERY_ATTEMPTS = 2;

export const EXA_DISCOVERY_TIMEOUT_MS = 10_000;

// Convex database representation limits, independent of generation and provider budgets.
export const CONVEX_MAX_DOCUMENT_BYTES = 1_048_576;
export const CONVEX_MAX_ARRAY_VALUES = 8192;
// Convex scheduled function argument limit, checked 2026-12-08: https://docs.convex.dev/production/state/limits#execution-time-and-scheduling
export const CONVEX_MAX_SCHEDULED_ARGUMENT_BYTES = 4 * 1024 * 1024;

// A fragment stays comfortably below Convex's document and argument limits.
export const TEXT_FRAGMENT_CHARACTERS = 60 * 1024;
/** Fragments staged by one mutation: at three UTF-8 bytes per code unit, under the 5 MiB a Node action may send. */
export const TEXT_FRAGMENTS_PER_BATCH = 16;

// Domain bound: the smallest context window, provider-advertised or administrator-declared, that can hold an agent mission.
export const MIN_MODEL_CONTEXT_WINDOW_TOKENS = 32768;
/**
 * Minimum administrator-chosen history summarization threshold for one model revision.
 * Kind: admission bound, not a generation cutoff or a token budget.
 * Unit: estimated request context tokens.
 * Scope: one prepared model revision. A floor against absurd values, not a recommended size: after a
 * summary, the recent messages, the summary, instructions, tools and state left requests of 47,611 to
 * 67,865 tokens in the first Claude Haiku 5.5 dossier, so a size near this floor summarizes again
 * every turn or two.
 * Source: `@earendil-works/pi-durable` `keepRecentTokens` default 20,000, summary output cap
 * `floor(0.8 * 16,384) = 13,107`, and the requests recorded in that dossier on January 2, 2027.
 * Exhaustion behavior: a lower number is refused as `invalid_model_configuration` before any write.
 */
export const MIN_HISTORY_SUMMARY_THRESHOLD_TOKENS = 64_000;
/**
 * Default compaction reserve, used when no administrator threshold is in force.
 * Kind: harness policy constant, not an application resource ceiling.
 * Unit: context tokens held back from the context window before a blocking summary starts.
 * Scope: one invocation's compaction policy; the reserve also bounds the summary output cap.
 * Source: `@earendil-works/pi-durable` `compactionPolicy` default `reserveTokens` 16,384.
 * Exhaustion behavior: a threshold at or above `contextWindow - PI_COMPACTION_RESERVE_TOKENS` is
 * refused as `summary_threshold_too_high`, so the request still fits after summarizing.
 */
export const PI_COMPACTION_RESERVE_TOKENS = 16_384;
/** Summary output ceiling, fixed by the default reserve whatever threshold triggers the summary. */
export const PI_SUMMARY_MAX_TOKENS = Math.floor(
    0.8 * PI_COMPACTION_RESERVE_TOKENS,
);

/** Ceiling of entries whose prices were never approved explicitly. */
export const BASE_APPROVED_MODEL_PRICES = { input: 0.15, output: 0.6 } as const;

export const MAX_QUALIFICATION_CONTEXT_DURATION_MS = 2 * 60 * 60 * 1000;

export const SOURCE_SELECTION_PROPOSAL_MAX_ATTEMPTS = 2;

export const SOURCE_SELECTION_PROPOSAL_TIMEOUT_MS = 10_000;

/** Non-generative default receipt fences retain existing settlement headroom. These are not generation deadlines. */
export const IO_SETTLEMENT_GRACE_MS = 5_000;
export const EXA_CONTENTS_SETTLEMENT_GRACE_MS = 30_000;
export const IO_PROVIDER_LEASE_MS = {
    sec: DEFAULT_SEC_TIMEOUT_MS + IO_SETTLEMENT_GRACE_MS,
    exa: EXA_DISCOVERY_TIMEOUT_MS + IO_SETTLEMENT_GRACE_MS,
    url_metadata: MANUAL_SOURCE_METADATA_TIMEOUT_MS + IO_SETTLEMENT_GRACE_MS,
    exaContents:
        DEFAULT_EXA_CONTENTS_TIMEOUT_MS + EXA_CONTENTS_SETTLEMENT_GRACE_MS,
    companyWebsite: COMPANY_WEBSITE_TIMEOUT_MS + IO_SETTLEMENT_GRACE_MS,
    producerSites:
        PRODUCER_SITE_LOOKUP_POLICY.timeoutMs + IO_SETTLEMENT_GRACE_MS,
    // The SDK waits 5 s beyond the timeout it sends; the grace covers that wait and settlement.
    firecrawl: DEFAULT_FIRECRAWL_SCRAPE_TIMEOUT_MS + 2 * IO_SETTLEMENT_GRACE_MS,
} as const;
/** Billing lookup exclusivity/recheck interval, never evidence that a generation finished. */
export const BILLING_LOOKUP_LEASE_MS = 30_000;

/** Buffered non-streaming provider responses (JSON/error bodies); streaming text/event-stream is governed by model capacity, budget and deadlines. */
export const MODEL_NON_STREAMING_RESPONSE_MAX_BYTES = 1024 * 1024;
export const REVIEW_REPORT_MAX_BYTES = 256 * 1024;
/** Local frozen-evidence paging/retention, not native context capacity. Overflow is explicit or cursor-backed. */
export const REVIEW_EVIDENCE_POLICY = {
    inventoryPageSize: 50,
    maxInventoryPageSize: 100,
    searchPageSize: 50,
    maxSearchResults: 100,
    maxSearchFiles: 100,
    maxSearchPatternBytes: 8192,
    searchPreviewCharacters: 8192,
    searchLeadingCharacters: 100,
    defaultReadBytes: 8192,
    maxPageBytes: 50 * 1024,
    maxFileBytes: 64 * 1024 * 1024,
    maxSnapshotBytes: 256 * 1024 * 1024,
} as const;

/** Execution bound: minimum wait before the recovery attempt after a confirmed transient provider failure; a longer Retry-After wins. */
export const PROVIDER_RECOVERY_COOLDOWN_MS = 15_000;

/**
 * Durable Pi generation retry for a confirmed transient model failure (HTTP 408, 429 or 5xx): one recovery attempt on the
 * same route after the recovery cooldown, as the provider attempt policy in context/TECH.md admits.
 */
export const MODEL_TRANSIENT_RETRY_POLICY = {
    enabled: true,
    maxRetries: 1,
    baseDelayMs: PROVIDER_RECOVERY_COOLDOWN_MS,
    maxAgentDelayMs: PROVIDER_RECOVERY_COOLDOWN_MS,
} as const;

// Default safety window before cleanup may delete an unattached storage object
// or mark an expired upload lease reconciled. Crashed/abandoned uploads are
// tolerated only inside this window; recent in-flight uploads are always kept.
export const ARTIFACT_CLEANUP_SAFETY_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const ARTIFACT_CLEANUP_PAGE_SIZE = 100;

export const MAX_EXTRACTION_TASK_SCAN = 16;

export const MAX_POLICY_EVAL_SCAN = 16;

export const CANCELLATION_MISSION_BATCH = 4;

export const CANCELLATION_REQUEST_BATCH = 4;

/** Maximum independent repairs returned in one model-visible refusal. */
export const MAX_VALIDATION_FEEDBACK_ISSUES = 16;
export const MAX_VALIDATION_FEEDBACK_FIELD_CHARS = 256;

export const MAX_PROGRESS_FACTS = 256;

export const MAX_POLICY_RULES = 16;

export const MAX_POLICY_REASON_CODES = 16;

/** Persisted Source preparation envelopes retain their granted counts; these are admission/representation ceilings. */
export const SOURCES_ENVELOPE_MAX_COUNT = 160;
export const SOURCES_ENVELOPE_MAX_ACQUISITIONS = 60;
export const SOURCES_WORK_ENTRY_CAPACITY = 160;
/** Code defaults behind the administrator-owned deployment budgets; an absent settings field resolves to these. */
export const DEFAULT_PUBLIC_CONTEXT_BUDGET = {
    searches: 5,
    readings: 5,
} as const;
export const DEFAULT_SOURCES_ENVELOPE = {
    version: 1,
    maxNeeds: 4,
    initialSearches: 2,
    complementSearches: 1,
    acquisitions: 6,
    controls: 8,
} as const;
export const DEFAULT_SOURCES_PREPARATION_WINDOW_MINUTES = 15;
/** Administrator-owned fallback reader order for public web pages; the direct publisher read always comes first. */
export const DEFAULT_WEB_PAGE_READER = {
    fallback: "exa",
    firecrawlAccess: "automatic",
} as const;

/** Scheduling, publication recovery and known-terminal settlement; none grants model dispatch authority. */
export const NATIVE_WORKER_POLICY = {
    publicationRecoveryMaxWorkers: 16,
    publicationHoldPollMs: 5_000,
    resumeDelayMs: 1_000,
    settlementMaxAttempts: 3,
    settlementRetryBaseMs: 1_000,
} as const;

/** Runner wait/capture capacities, separate from generation deadlines and immutable campaign authority. */
export const QUALIFICATION_TOOLING_POLICY = {
    observationExportConcurrency: 4,
    // Anti-runaway bound for observation reads refused by the local backend's function time limit under host load.
    // Each entry permits one more attempt after that delay; exhaustion fails the capture with its location.
    // Heuristic values, not derived from measured host recovery: revisit with the hostLoad recorded on retries (#73).
    observationTimeoutRetryDelaysMs: [5_000, 15_000],
    assessmentSubmitMaxAttempts: 3,
    assessmentSubmitRetryDelayMs: 500,
    // Each failed provider dispatch remains charged. Only these two delays permit another attempt under the same mandate.
    reviewerRetryDelaysMs: [1_000, 3_000],
    worktreeLookupMaxBufferBytes: 256 * 1024,
    candidateValidationTimeoutMs: 300_000,
    localCommandTimeoutMs: 30_000,
    backendCommandTimeoutMs: 120_000,
    archiveCommandTimeoutMs: 120_000,
    captureDownloadTimeoutMs: 30_000,
    backendRequestTimeoutMs: 120_000,
    sessionRefreshAheadMs: 30_000,
    admissionInteractionTimeoutMs: 30_000,
    preflightChecksTimeoutMs: 40 * 60_000,
    browserInteractionTimeoutMs: 20_000,
    liveObservationTimeoutMs: 900_000,
    // A rehearsal controls three documents; a loaded host needed over 137 s on 2026-12-27. A preparation that blocked itself ends the wait earlier.
    deterministicObservationTimeoutMs: 300_000,
    sourcePauseTimeoutMs: 120_000,
    legacyMissionSettleTimeoutMs: 240_000,
    legacyContextDurationMs: 35 * 60_000,
    sourcesContextDurationMs: 40 * 60_000,
    gateObservationTimeoutMs: 65_000,
    refusalRecoveryMaxWaitMs: 60_000,
    publishedSnapshotMaxBytes: 262_144,
    relayGateTimeoutMs: 20_000,
    relayGatePollMs: 25,
    relayRefusalCooldownMs: 15_000,
    observationIntervalsMs: [500, 1_000],
    gateObservationIntervalsMs: [100, 500],
} as const;

/** Non-generative network clocks: catalogues, billing facts, embeddings and public-address validation. */
export const MODEL_METADATA_REQUEST_TIMEOUT_MS = 15_000;
export const MODEL_CATALOG_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
export const MODEL_CATALOG_MAX_ROWS = 8192;
export const MODEL_CATALOG_MAX_ENDPOINTS = 256;
/** Bounded Convex transaction chunk for native input profile reads and writes. */
export const NATIVE_PROFILE_BATCH_SIZE = 256;
/** CPU-only native request-profile preparation, not provider generation. */
export const NATIVE_PROFILE_PREPARATION_TIMEOUT_MS = 60_000;
/**
 * Automatic stale-profile refresh detection latency, in minutes, for the Convex cron in
 * `convex/crons.ts`. The cron only starts work; each scan is one bounded catalog read, so this
 * bounds how soon after a deploy an unprepared catalog is picked up again.
 */
export const NATIVE_PROFILE_AUTO_REFRESH_INTERVAL_MINUTES = 5;
/**
 * Claim lease for one automatic profile-refresh pagination page, in milliseconds. It must exceed
 * one revision's preparation timeout plus scheduling margin so a live page is not duplicated; the
 * run renews the fenced lease after each page, so a legitimately long run is not reclaimed, while
 * expiry lets a crashed run be reclaimed by a later cron tick. This is a concurrency lease, not a
 * work deadline.
 */
export const NATIVE_PROFILE_AUTO_REFRESH_LEASE_MS = 5 * 60_000;
/**
 * Delay before retrying a catalog whose automatic profile refresh failed, in milliseconds. The
 * recorded failure stays visible meanwhile; expiry of the delay permits the next attempt.
 */
export const NATIVE_PROFILE_AUTO_REFRESH_RETRY_MS = 15 * 60_000;
export const MODEL_CATALOG_REFRESH_TIMEOUT_MS = 60_000;
export const GENERATION_BILLING_LOOKUP_TIMEOUT_MS = 15_000;
export const GENERATION_BILLING_MAX_RESPONSE_BYTES = 64 * 1024;
export const SOURCE_EMBEDDING_REQUEST_TIMEOUT_MS = 30_000;
export const SOURCE_EMBEDDING_MAX_RESPONSE_BYTES = 1024 * 1024;
/** Milliseconds for one pre-Contents DNS check. Retains the existing single-read timeout, then reports source_url_unavailable. */
export const DOCUMENT_READING_DNS_TIMEOUT_MS = 10_000;
/** Milliseconds for the existing discovery and Contents batch validation window, then aborts the candidate group. */
export const SOURCE_PUBLIC_ADDRESS_TIMEOUT_MS = 20_000;

/** Independent cursor-backed database pages. A page size is not a total-work cutoff. */
export const PERSISTENCE_PAGE_SIZE = {
    transcriptFragments: 4,
    sourceRetrieval: 64,
    runContextCleanup: 20,
    nativeInputs: 20,
    qualificationAccounting: 32,
    qualificationLots: 32,
    qualificationFixtures: 32,
    researchResumeRequests: 20,
    nativeRebind: 20,
    modelRevisionRefreshScan: 128,
} as const;
export const SOURCES_HANDOFF_BASE_READ_RESERVE_BYTES = 64 * 1024;

/** Local process/ownership probes and archive subprocesses; independent from application mission authority. */
export const GIT_METADATA_TIMEOUT_MS = 5_000;
export const LOCAL_RUNTIME_POLICY = {
    maxStartupTimeoutMs: 600_000,
    /** Post-backend web readiness for test:e2e; Convex typechecking belongs to the quality job. */
    e2eWebStartupTimeoutMs: 120_000,
    portReservationTimeoutMs: 20_000,
    unlockTimeoutMs: 2_000,
    backendIdentityTimeoutMs: 3_000,
    webIdentityTimeoutMs: 2_000,
    previewIdentityTimeoutMs: 2_000,
    manifestWriteTimeoutMs: 5_000,
    portInspectionTimeoutMs: 5_000,
    portInspectionMaxBufferBytes: 4 * 1024 * 1024,
    processStopPollMs: 25,
    interruptGraceMs: 1_500,
    terminateGraceMs: 1_000,
    killGraceMs: 500,
    backendReadinessPollMs: 250,
    previewReadinessPollMs: 100,
    webReadinessPollMs: 150,
    previewReadinessProbeTimeoutMs: 1_000,
} as const;
export const EVALUATION_ARCHIVE_POLICY = {
    commandTimeoutMs: 120_000,
    commandMaxBufferBytes: 1024 * 1024,
} as const;

/** Evaluation metadata, local retrieval transport and log collection, not experimental generation conditions. */
export const EVALUATION_IO_POLICY = {
    catalogRequestTimeoutMs: 30_000,
    inspectionIdentityTimeoutMs: 5_000,
    inspectionBackendRequestTimeoutMs: 180_000,
    nativeLogPageTimeoutMs: 30_000,
    nativeLogIdlePollMs: 250,
    nativeLogFailureBackoffMs: 1_000,
    preparationObservationPollMs: 1_000,
    workflowStepInspectionPageSize: 1_000,
} as const;

/** Local publication subprocess budget; outer coordination still derives its guard headroom. */
export const LOCAL_PUBLICATION_TIMEOUT_MS = 10 * 60_000;
export const LOCAL_PUBLICATION_GUARD_TIMEOUT_MS = 5_000;
export const LOCAL_PUBLICATION_MAX_BUFFER_BYTES = 4 * 1024 * 1024;
/** Lock-owning parent includes publisher plus the existing six identity/guard/startup probes. */
export const LOCAL_PUBLICATION_COMMAND_TIMEOUT_MS =
    LOCAL_PUBLICATION_TIMEOUT_MS + 6 * LOCAL_PUBLICATION_GUARD_TIMEOUT_MS;
export const WORKSPACE_DOSSIER_INITIAL_PAGE_SIZE = 12;
export const ADMIN_BACKFILL_PAGE_MAX_ITEMS = 10;
export const ADMIN_JOURNAL_PAGE_MAX_ITEMS = 20;
/** Initial cursor pages; changing these does not truncate the complete collection. */
export const CLIENT_PAGE_SIZE = {
    adminDossiers: 20,
    adminReservations: 20,
    adminProviderCalls: 20,
    adminJournalEvents: ADMIN_JOURNAL_PAGE_MAX_ITEMS,
    invocationPayloadFragments: 1,
    evidenceMatrix: 10,
} as const;
/** Admission ceiling for a separately authorized analysis window, never a per-call timer. */
export const MAX_REVIEW_AUTHORITY_DURATION_MS = 15 * 60_000;

/** Recommendation capacity: prepared dossiers cap at the ceiling; legacy discovery keeps half its pool (rounded up). */
export function resolveSourceRecommendedTarget(
    candidateLimit: number,
    preparation = false,
): number {
    return preparation
        ? Math.min(SOURCE_RECOMMENDATION_CEILING, candidateLimit)
        : Math.ceil(candidateLimit / 2);
}

/** Written justification required for administrative and recovery actions recorded in the audit log. */
export const MIN_AUDIT_REASON_CHARS = 12;
export const MAX_AUDIT_REASON_CHARS = 500;

/** Evidence volume never makes a save fail: the read budget of its review excludes what the rest of the transaction needs. */
export function framingAdvisoryReadLimits(
    metrics: import("convex/server").TransactionMetrics,
) {
    // The review runs after preparation and before the framing writes and settlement, which read authority,
    // pin and journal again. Twice the observed reads stays reserved for them (measured at about 1.2 times).
    // A review that exceeds its limit has consumed all of it, including the crossing row. If even a full-size document cannot fit beyond work already done, keep the base save.
    if (
        metrics.bytesWritten.remaining - metrics.bytesWritten.used <=
            CONVEX_MAX_DOCUMENT_BYTES ||
        metrics.documentsWritten.remaining <= metrics.documentsWritten.used
    )
        return { documentsRead: 0, bytesRead: 0, databaseQueries: 0 };
    const spare = (
        { used, remaining }: { used: number; remaining: number },
        crossingRow: number,
    ) => Math.max(0, remaining - 2 * used - crossingRow);
    return {
        documentsRead: spare(metrics.documentsRead, 1),
        bytesRead: spare(metrics.bytesRead, CONVEX_MAX_DOCUMENT_BYTES),
        databaseQueries: spare(metrics.databaseQueries, 1),
    };
}
