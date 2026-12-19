import type {
    DocumentaryContribution,
    DocumentaryControlV2,
    DocumentaryUse,
} from "./sourcesContracts";
import { documentaryUseOrder } from "./sourcesContracts";

/** Legal control permissions depend on the submitted documentary role, not wording or model preference. */
export function documentaryPermittedUses(
    kind: DocumentaryContribution["kind"],
) {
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
        "Return exactly one finding for every submitted contribution ID, without missing or extra IDs.",
    documentary_control_restriction_invalid:
        "Give each restriction at least one target and a nonblank explanation (or null).",
    documentary_control_target_invalid:
        "Use only submitted contribution IDs and their declared need IDs (or null for the whole contribution); do not repeat a target within a restriction.",
    documentary_control_permission_invalid:
        "Use only permissions allowed for the contribution's role; forecasts and attributed arguments cannot receive documentary factual use.",
    documentary_control_conclusion_use_conflict:
        "A finding that is not supported must use blocked globally and for every declared need.",
    documentary_control_need_invalid:
        "Return exactly the declared need IDs for this contribution, without missing or extra needs.",
    documentary_control_restriction_required:
        "Add a restriction targeting this contribution and need, explaining the narrower need use; otherwise reassess the use against the evidence. Do not silently broaden permissions.",
    json_invalid:
        "Return valid JSON matching the supplied response schema, without surrounding prose or unfinished syntax.",
    schema_invalid:
        "Return a complete JSON object matching the supplied response schema, including every required field, exact contribution and need keys, permitted enum values and no extra fields.",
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

/**
 * Merges restrictions sharing a maximum use and explanation into one restriction.
 * Effective uses are unchanged, so a repeated restriction never costs another examination.
 * A restriction repeating a target within itself is kept apart for validation to refuse.
 */
export function mergeRepeatedObjections(
    control: DocumentaryControlV2,
): DocumentaryControlV2 {
    type Objection = DocumentaryControlV2["objections"][number];
    const targetKey = (target: Objection["targets"][number]) =>
        JSON.stringify([target.contributionId, target.needId]);
    const objections: Objection[] = [];
    const merged = new Map<string, Objection>();
    for (const objection of control.objections) {
        const keys = objection.targets.map(targetKey);
        const reason = JSON.stringify([
            objection.maximumUse,
            objection.diagnostic?.trim() ?? null,
        ]);
        const prior = merged.get(reason);
        if (new Set(keys).size !== keys.length) {
            objections.push(objection);
        } else if (prior) {
            const present = new Set(prior.targets.map(targetKey));
            prior.targets.push(
                ...objection.targets.filter(
                    (target) => !present.has(targetKey(target)),
                ),
            );
        } else {
            const copy = { ...objection, targets: [...objection.targets] };
            merged.set(reason, copy);
            objections.push(copy);
        }
    }
    return { ...control, objections };
}

/** Checks the complete examination against the immutable contribution and need identities. */
export function documentaryControlIssue(
    contributions: readonly DocumentaryContribution[],
    control: DocumentaryControlV2,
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
    for (const objection of control.objections) {
        if (!objection.targets.length || objection.diagnostic?.trim() === "")
            return controlIssue(
                "documentary_control_restriction_invalid",
                objection.targets[0]?.contributionId,
                objection.targets[0]?.needId,
            );
        const targetsInGroup = new Set<string>();
        for (const target of objection.targets) {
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
    control: DocumentaryControlV2 | null,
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
    control: DocumentaryControlV2 | null,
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
    for (const objection of control.objections)
        for (const target of objection.targets)
            if (target.contributionId === contribution.id)
                restrict(objection.maximumUse, target.needId ?? undefined);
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
    control: DocumentaryControlV2 | null,
    restrictions: readonly DocumentaryUseRestriction[] = [],
    needId?: string,
): DocumentaryUse {
    const uses = controlledDocumentaryUses(contribution, control, restrictions);
    if (needId === undefined) return uses.permittedUse;
    return contribution.needIds.includes(needId)
        ? (uses.needs[needId] ?? "blocked")
        : "blocked";
}
