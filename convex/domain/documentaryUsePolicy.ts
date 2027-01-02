import { DOCUMENTARY_DIAGNOSTIC_MAX_CHARS } from "@convex/resourcePolicy";
import type {
    DocumentaryContribution,
    DocumentaryControlV3,
    DocumentaryUse,
} from "./sourcesContracts";
import { documentaryUseOrder } from "./sourcesContracts";

/** Legal control permissions depend on the submitted documentary role, not wording or model preference. */
function documentaryPermittedUses(kind: DocumentaryContribution["kind"]) {
    return kind === "forecast" || kind === "attributed_argument"
        ? ([
              documentaryUseOrder[1],
              documentaryUseOrder[2],
              documentaryUseOrder[3],
          ] as const satisfies readonly DocumentaryUse[])
        : (documentaryUseOrder satisfies readonly DocumentaryUse[]);
}

function intersectDocumentaryUse(
    left: DocumentaryUse,
    right: DocumentaryUse,
): DocumentaryUse {
    if (left === "documentary") return right;
    if (right === "documentary" || left === right) return left;
    return "blocked";
}

const documentaryControlExplanations = {
    documentary_control_identity_invalid:
        "Return exactly one finding for every submitted contribution ID, without missing, repeated or extra IDs.",
    documentary_control_restriction_invalid:
        "Give each restriction at least one target and a nonblank explanation (or null).",
    documentary_control_target_invalid:
        "Use only submitted contribution IDs and their declared need IDs (or null for the whole contribution); do not repeat a target within a restriction.",
    documentary_control_permission_invalid:
        "Use only permissions allowed for the contribution's role; forecasts and attributed arguments cannot receive documentary factual use.",
    documentary_control_conclusion_use_conflict:
        "A finding that is not supported must use blocked globally and for every declared need.",
    documentary_control_need_invalid:
        "Return exactly the declared need IDs for this contribution, without missing, repeated or extra needs.",
    documentary_control_restriction_required:
        "Add a restriction targeting this contribution and need, explaining the narrower need use; otherwise reassess the use against the evidence. Do not silently broaden permissions.",
    json_invalid:
        "Return valid JSON matching the supplied response schema, without surrounding prose or unfinished syntax.",
    schema_invalid:
        "Return a complete JSON object matching the supplied response schema, including every required field, permitted enum values and no extra fields.",
};

/** Formats retained rejection data without treating the previous model reply as instructions. */
export function documentaryControlFeedback(diagnostic: {
    reason: string;
    explanation?: string;
    output?: string;
    truncated: boolean;
}) {
    const explanations: Readonly<Record<string, string>> =
        documentaryControlExplanations;
    return {
        reason: diagnostic.reason,
        explanation:
            diagnostic.explanation ??
            explanations[diagnostic.reason] ??
            "Correct the previous reply to satisfy the supplied response schema and documentary rules.",
        ...(diagnostic.output !== undefined
            ? { previousReply: diagnostic.output }
            : {}),
        truncated: diagnostic.truncated,
    };
}

function controlIssue(
    code: keyof typeof documentaryControlExplanations,
    contributionId?: string,
    needId?: string | null,
) {
    return {
        code,
        explanation: [
            documentaryControlExplanations[code],
            contributionId ? `Contribution: ${contributionId}.` : "",
            needId !== undefined
                ? `Need: ${needId ?? "whole contribution"}.`
                : "",
        ]
            .filter(Boolean)
            .join(" "),
    };
}

type ControlFinding = DocumentaryControlV3["findings"][string];

/** The examiner's answer: lists identified by field, so its schema never grows with the contributions examined. */
type DocumentaryControlReply = {
    findings: Array<
        Omit<ControlFinding, "needs"> & {
            contributionId: string;
            needs: Array<{ needId: string; use: DocumentaryUse }>;
        }
    >;
    restrictions: DocumentaryControlV3["restrictions"];
};

/**
 * Turns the examiner's answer into the control to retain, or the reason to refuse it.
 * A repeated identity is refused here because the keyed record would silently overwrite it.
 */
export function documentaryControlFromReply(
    contributions: readonly DocumentaryContribution[],
    reply: DocumentaryControlReply,
):
    | { control: DocumentaryControlV3 }
    | { issue: { code: string; explanation: string } } {
    const findings = new Map<string, ControlFinding>();
    for (const { contributionId, needs, ...finding } of reply.findings) {
        if (findings.has(contributionId))
            return {
                issue: controlIssue(
                    "documentary_control_identity_invalid",
                    contributionId,
                ),
            };
        const uses = new Map<string, DocumentaryUse>();
        for (const { needId, use } of needs) {
            if (uses.has(needId))
                return {
                    issue: controlIssue(
                        "documentary_control_need_invalid",
                        contributionId,
                        needId,
                    ),
                };
            uses.set(needId, use);
        }
        findings.set(contributionId, {
            ...finding,
            needs: Object.fromEntries(uses),
        });
    }
    const control = mergeRepeatedRestrictions({
        findings: Object.fromEntries(findings),
        restrictions: reply.restrictions,
    });
    const issue = documentaryControlIssue(contributions, control);
    return issue ? { issue } : { control };
}

/**
 * Merges restrictions sharing a maximum use and explanation into one restriction.
 * Effective uses are unchanged, so a repeated restriction never costs another examination.
 * A restriction repeating a target within itself is kept apart for validation to refuse.
 */
function mergeRepeatedRestrictions(
    control: DocumentaryControlV3,
): DocumentaryControlV3 {
    type Restriction = DocumentaryControlV3["restrictions"][number];
    const targetKey = (target: Restriction["targets"][number]) =>
        JSON.stringify([target.contributionId, target.needId]);
    const restrictions: Restriction[] = [];
    const merged = new Map<string, Restriction>();
    for (const restriction of control.restrictions) {
        const keys = restriction.targets.map(targetKey);
        const reason = JSON.stringify([
            restriction.maximumUse,
            restriction.diagnostic?.trim() ?? null,
        ]);
        const prior = merged.get(reason);
        if (new Set(keys).size !== keys.length) {
            restrictions.push(restriction);
        } else if (prior) {
            const present = new Set(prior.targets.map(targetKey));
            prior.targets.push(
                ...restriction.targets.filter(
                    (target) => !present.has(targetKey(target)),
                ),
            );
        } else {
            const copy = { ...restriction, targets: [...restriction.targets] };
            merged.set(reason, copy);
            restrictions.push(copy);
        }
    }
    return { ...control, restrictions };
}

/** Checks the complete examination against the immutable contribution and need identities. */
export function documentaryControlIssue(
    contributions: readonly DocumentaryContribution[],
    control: DocumentaryControlV3,
): { code: string; explanation: string } | undefined {
    const byId = new Map(contributions.map((item) => [item.id, item]));
    const findingIds = Object.keys(control.findings);
    if (
        byId.size !== contributions.length ||
        findingIds.length !== byId.size ||
        findingIds.some((id) => !byId.has(id))
    )
        return controlIssue(
            "documentary_control_identity_invalid",
            findingIds.find((id) => !byId.has(id)) ??
                contributions.find((item) => !control.findings[item.id])?.id,
        );

    const explained = new Map<string, Set<string>>();
    for (const restriction of control.restrictions) {
        if (
            !restriction.targets.length ||
            restriction.diagnostic?.trim() === ""
        )
            return controlIssue(
                "documentary_control_restriction_invalid",
                restriction.targets[0]?.contributionId,
                restriction.targets[0]?.needId,
            );
        const targetsInGroup = new Set<string>();
        for (const target of restriction.targets) {
            const contribution = byId.get(target.contributionId);
            const key = JSON.stringify([target.contributionId, target.needId]);
            if (
                !contribution ||
                (target.needId !== null &&
                    !contribution.needIds.includes(target.needId)) ||
                targetsInGroup.has(key)
            )
                return controlIssue(
                    "documentary_control_target_invalid",
                    target.contributionId,
                    target.needId,
                );
            targetsInGroup.add(key);
            if (target.needId !== null) {
                const needs =
                    explained.get(target.contributionId) ?? new Set<string>();
                needs.add(target.needId);
                explained.set(target.contributionId, needs);
            }
        }
    }

    for (const contribution of contributions) {
        const finding = control.findings[contribution.id];
        if (!finding)
            return controlIssue(
                "documentary_control_identity_invalid",
                contribution.id,
            );
        const allowed = documentaryPermittedUses(contribution.kind);
        if (!allowed.some((use) => use === finding.permittedUse))
            return controlIssue(
                "documentary_control_permission_invalid",
                contribution.id,
            );
        const needs = new Set(contribution.needIds);
        const needFindings = Object.entries(finding.needs);
        if (
            finding.conclusion !== "supported" &&
            (finding.permittedUse !== "blocked" ||
                needFindings.some(([, use]) => use !== "blocked"))
        )
            return controlIssue(
                "documentary_control_conclusion_use_conflict",
                contribution.id,
            );
        if (needFindings.length !== needs.size)
            return controlIssue(
                "documentary_control_need_invalid",
                contribution.id,
            );
        for (const [needId, use] of needFindings) {
            if (!needs.has(needId))
                return controlIssue(
                    "documentary_control_need_invalid",
                    contribution.id,
                    needId,
                );
            if (!allowed.some((permission) => permission === use))
                return controlIssue(
                    "documentary_control_permission_invalid",
                    contribution.id,
                    needId,
                );
            if (
                intersectDocumentaryUse(finding.permittedUse, use) !==
                    finding.permittedUse &&
                !explained.get(contribution.id)?.has(needId)
            )
                return controlIssue(
                    "documentary_control_restriction_required",
                    contribution.id,
                    needId,
                );
        }
    }
}

export function documentaryFindingFor(
    control: DocumentaryControlV3 | null,
    contributionId: string,
) {
    return control?.findings[contributionId];
}

type DocumentaryUseRestriction = {
    contributionId: string;
    version: number;
    needId?: string;
    permittedUse?: DocumentaryUse;
};

/** Applies the documentary ceilings once per contribution, then projects its declared needs. */
export function controlledDocumentaryUses(
    contribution: Pick<
        DocumentaryContribution,
        "id" | "version" | "kind" | "needIds"
    >,
    control: DocumentaryControlV3 | null,
    restrictions: readonly DocumentaryUseRestriction[] = [],
): { permittedUse: DocumentaryUse; needs: Record<string, DocumentaryUse> } {
    const finding = documentaryFindingFor(control, contribution.id);
    if (
        !control ||
        finding?.conclusion !== "supported" ||
        !documentaryPermittedUses(contribution.kind).some(
            (use) => use === finding.permittedUse,
        )
    )
        return {
            permittedUse: "blocked",
            needs: Object.fromEntries(
                contribution.needIds.map((need) => [need, "blocked"]),
            ),
        };

    let permittedUse = finding.permittedUse;
    const ceilings = new Map<string, DocumentaryUse>();
    const restrict = (use: DocumentaryUse, needId: string | undefined) => {
        if (needId === undefined)
            permittedUse = intersectDocumentaryUse(permittedUse, use);
        else
            ceilings.set(
                needId,
                intersectDocumentaryUse(
                    ceilings.get(needId) ?? "documentary",
                    use,
                ),
            );
    };
    for (const restriction of control.restrictions)
        for (const target of restriction.targets)
            if (target.contributionId === contribution.id)
                restrict(restriction.maximumUse, target.needId ?? undefined);
    for (const restriction of restrictions)
        if (
            restriction.contributionId === contribution.id &&
            restriction.version === contribution.version
        )
            restrict(restriction.permittedUse ?? "blocked", restriction.needId);

    return {
        permittedUse,
        needs: Object.fromEntries(
            contribution.needIds.map((need) => [
                need,
                intersectDocumentaryUse(
                    intersectDocumentaryUse(
                        permittedUse,
                        finding.needs[need] ?? "blocked",
                    ),
                    ceilings.get(need) ?? "documentary",
                ),
            ]),
        ),
    };
}

export function controlledDocumentaryUse(
    contribution: DocumentaryContribution,
    control: DocumentaryControlV3 | null,
    restrictions: readonly DocumentaryUseRestriction[] = [],
    needId?: string,
): DocumentaryUse {
    const uses = controlledDocumentaryUses(contribution, control, restrictions);
    if (needId === undefined) return uses.permittedUse;
    return contribution.needIds.includes(needId)
        ? (uses.needs[needId] ?? "blocked")
        : "blocked";
}

/** The largest control the examiner's schema lets back for these contributions, for retention checks before it is paid. */
export function longestDocumentaryControl(
    contributions: DocumentaryContribution[],
): DocumentaryControlV3 {
    return {
        findings: Object.fromEntries(
            contributions.map((contribution) => [
                contribution.id,
                {
                    conclusion: "documentary_conflict",
                    permittedUse: "attributed_argument_only",
                    needs: Object.fromEntries(
                        contribution.needIds.map((need) => [
                            need,
                            "attributed_argument_only",
                        ]),
                    ),
                    diagnostic: "x".repeat(DOCUMENTARY_DIAGNOSTIC_MAX_CHARS),
                },
            ]),
        ),
        restrictions: [],
    };
}
