import {
    COMPANY_SEARCH_RESULT_LIMIT,
    MAX_APPROVED_SOURCE_BYTES,
    MAX_EVIDENCE_ARTIFACT_BYTES,
    MAX_NORMALIZED_ARTIFACT_BYTES,
    MAX_PASSAGES_PER_SOURCE,
    MAX_PDF_PAGES,
    MAX_QUOTATION_CHARS,
    MAX_REDIRECTS,
    PREVIEW_CACHE_TTL_MS,
    SOURCE_CANDIDATE_LIMIT,
    SOURCE_PREPARATION_INCIDENT_LIMIT,
    SOURCE_PREPARATION_WORK_LIMIT,
    SOURCE_RECOMMENDATION_CEILING,
    SOURCE_RETRIEVAL_MODE,
} from "@convex/resourcePolicy";
import { expect, test } from "vitest";

test("exports Phase 5 locked resource limits", () => {
    expect(MAX_APPROVED_SOURCE_BYTES).toBe(16 * 1024 * 1024);
    expect(MAX_NORMALIZED_ARTIFACT_BYTES).toBe(16 * 1024 * 1024);
    expect(MAX_EVIDENCE_ARTIFACT_BYTES).toBe(16 * 1024 * 1024);
    expect(MAX_PDF_PAGES).toBe(400);
    expect(MAX_PASSAGES_PER_SOURCE).toBe(512);
    expect(MAX_QUOTATION_CHARS).toBe(4000);
    expect(MAX_REDIRECTS).toBe(5);
});

test("exports the constant collection, preparation and retrieval limits", () => {
    expect(SOURCE_PREPARATION_WORK_LIMIT).toBe(120);
    expect(SOURCE_PREPARATION_INCIDENT_LIMIT).toBe(40);
    expect(SOURCE_CANDIDATE_LIMIT).toBe(48);
    expect(SOURCE_RECOMMENDATION_CEILING).toBe(24);
    expect(COMPANY_SEARCH_RESULT_LIMIT).toBe(40);
    expect(PREVIEW_CACHE_TTL_MS).toBe(3_600_000);
    expect(SOURCE_RETRIEVAL_MODE).toBe("lexical");
});
