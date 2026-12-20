export * from "./sourceQualificationVersions";

import {
    SOURCE_COVERAGE_ROLES,
    SOURCE_DOCUMENT_KINDS,
} from "@convex/domain/sourceSelectionPolicy";
import {
    MAX_QUALIFICATION_FINDINGS,
    MAX_QUOTATION_CHARS,
} from "@convex/resourcePolicy";
import { z } from "zod";

const quotationSchema = z
    .object({
        passageKey: z.string().min(1).max(100),
        quotation: z.string().min(1).max(MAX_QUOTATION_CHARS),
    })
    .strict();

const restrictionRoles = z
    .array(z.enum(SOURCE_COVERAGE_ROLES))
    .min(1)
    .max(SOURCE_COVERAGE_ROLES.length);
function createRestrictionScopeSchema(passageKey: z.ZodType<string>) {
    return z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("document") }).strict(),
        z
            .object({ kind: z.literal("roles"), roles: restrictionRoles })
            .strict(),
        z
            .object({
                kind: z.literal("passages"),
                passageKeys: z.array(passageKey).min(1).max(3),
                roles: restrictionRoles.nullable(),
            })
            .strict(),
    ]);
}

export const sourceQualificationSchema = z
    .object({
        companyMatch: z.enum([
            "subject",
            "incidental_mention",
            "unrelated",
            "uncertain",
        ]),
        companyPassages: z.array(quotationSchema).max(3),
        documentKind: z.enum(SOURCE_DOCUMENT_KINDS),
        reportingPeriodEnd: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .nullable(),
        reportingPeriodPassages: z.array(quotationSchema).max(3),
        findings: z
            .array(
                z
                    .object({
                        role: z.enum(SOURCE_COVERAGE_ROLES),
                        kind: z.enum([
                            "asserted_fact",
                            "attributed_argument",
                            "forecast",
                            "reported_outcome",
                            "mixed_or_uncertain",
                        ]),
                        summary: z.string().min(1).max(600),
                        relevance: z.string().trim().min(1).max(400).optional(),
                        scope: z.string().trim().min(1).max(400).optional(),
                        passages: z.array(quotationSchema).min(1).max(3),
                        period: z.enum([
                            "current",
                            "historical",
                            "unspecified",
                        ]),
                        periodPassages: z.array(quotationSchema).max(3),
                        dependsOnFlaggedAssertion: z.boolean(),
                    })
                    .strict(),
            )
            .max(MAX_QUALIFICATION_FINDINGS),
        limitations: z
            .array(
                z
                    .object({
                        code: z.enum([
                            "unverified_assertion",
                            "factual_conflict",
                            "historical",
                            "period_unestablished",
                            "partial_reading",
                            "publisher_unverified",
                            "dependency_unclear",
                            "no_substantive_content",
                        ]),
                        explanation: z.string().min(1).max(600),
                        passages: z.array(quotationSchema).max(3),
                        scope: createRestrictionScopeSchema(
                            z.string().min(1).max(100),
                        ).optional(),
                    })
                    .strict(),
            )
            .max(8),
    })
    .strict();

export type SourceQualification = z.infer<typeof sourceQualificationSchema>;
