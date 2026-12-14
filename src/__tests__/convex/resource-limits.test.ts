import { executionFailureCode } from "@convex/execution/errors";
import { sourcePreparationWindowMs } from "@convex/resourceLimits";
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
    requiredPositiveInteger,
    SOURCE_CANDIDATE_LIMIT,
    SOURCE_PREPARATION_INCIDENT_LIMIT,
    SOURCE_PREPARATION_WORK_LIMIT,
    SOURCE_RECOMMENDATION_CEILING,
    SOURCE_RETRIEVAL_MODE,
} from "@convex/resourcePolicy";
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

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

test("requiredPositiveInteger distinguishes a missing setting from an invalid one", () => {
    expect(requiredPositiveInteger(undefined, "Window", 10)).toBeUndefined();
    expect(requiredPositiveInteger("  ", "Window", 10)).toBeUndefined();
    expect(requiredPositiveInteger("4", "Window", 10)).toBe(4);
    for (const invalid of ["0", "1.5", "11"]) {
        expect(() => requiredPositiveInteger(invalid, "Window", 10)).toThrow(
            "Window must be an integer between 1 and 10",
        );
    }
});

test("sourcePreparationWindowMs requires a valid minute window whose milliseconds stay safe", () => {
    vi.stubEnv("SOURCES_PREPARATION_WINDOW_MINUTES", "30");
    expect(sourcePreparationWindowMs()).toBe(30 * 60_000);
    for (const invalid of [
        "",
        "   ",
        "0",
        "-5",
        "1.5",
        String(Number.MAX_SAFE_INTEGER),
    ]) {
        vi.stubEnv("SOURCES_PREPARATION_WINDOW_MINUTES", invalid);
        let caught: unknown;
        try {
            sourcePreparationWindowMs();
        } catch (error) {
            caught = error;
        }
        expect(executionFailureCode(caught)).toBe(
            "sources_configuration_unavailable",
        );
    }
});
