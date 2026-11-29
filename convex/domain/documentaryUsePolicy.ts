import { documentaryUseOrder } from "./sourcesContracts";
import type {
    DocumentaryContribution,
    DocumentaryControlV2,
    DocumentaryUse,
} from "./sourcesContracts";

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

/** Checks the complete examination against the immutable contribution and need identities. */
export function documentaryControlIssue(
    contributions: readonly DocumentaryContribution[],
    control: DocumentaryControlV2,
): string | undefined {
    const byId = new Map(contributions.map((item) => [item.id, item]));
    const findingIds = Object.keys(control.findings);
    if (
        byId.size !== contributions.length ||
        findingIds.length !== byId.size ||
        findingIds.some((id) => !byId.has(id))
    )
        return "documentary_control_identity_invalid";

    const explained = new Map<string, Set<string>>();
    const groups = new Set<string>();
    for (const objection of control.objections) {
        if (!objection.targets.length || objection.diagnostic?.trim() === "")
            return "documentary_control_objection_invalid";
        const contributionsInGroup = new Set<string>();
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
                return "documentary_control_target_invalid";
            targetsInGroup.add(key);
            contributionsInGroup.add(target.contributionId);
            if (target.needId !== null) {
                const needs =
                    explained.get(target.contributionId) ?? new Set<string>();
                needs.add(target.needId);
                explained.set(target.contributionId, needs);
            }
        }
        for (const id of contributionsInGroup) {
            const group = JSON.stringify([
                id,
                objection.maximumUse,
                objection.diagnostic?.trim() ?? null,
            ]);
            if (groups.has(group))
                return "documentary_control_objection_invalid";
            groups.add(group);
        }
    }

    for (const contribution of contributions) {
        const finding = control.findings[contribution.id];
        if (!finding) return "documentary_control_identity_invalid";
        const allowed = documentaryPermittedUses(contribution.kind);
        if (!allowed.some((use) => use === finding.permittedUse))
            return "documentary_control_permission_invalid";
        const needs = new Set(contribution.needIds);
        const needFindings = Object.entries(finding.needs);
        if (
            finding.conclusion !== "supported" &&
            (finding.permittedUse !== "blocked" ||
                needFindings.some(([, use]) => use !== "blocked"))
        )
            return "documentary_control_conclusion_use_conflict";
        if (needFindings.length !== needs.size)
            return "documentary_control_need_invalid";
        for (const [needId, use] of needFindings) {
            if (!needs.has(needId)) return "documentary_control_need_invalid";
            if (!allowed.some((permission) => permission === use))
                return "documentary_control_permission_invalid";
            if (
                intersectDocumentaryUse(finding.permittedUse, use) !==
                    finding.permittedUse &&
                !explained.get(contribution.id)?.has(needId)
            )
                return "documentary_control_objection_required";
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
