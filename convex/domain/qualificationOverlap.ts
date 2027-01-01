import { executionError } from "@convex/execution/errors";
import { MAX_VALIDATION_FEEDBACK_ISSUES } from "@convex/resourcePolicy";
import type { Infer } from "convex/values";
import type {
    DocumentaryContribution,
    documentaryQualificationOutput,
    documentProducerSelectionValidator,
    materializedQualificationInput,
} from "./sourcesContracts";

/** A submission before its evidence is validated, plus the producer selection when present. */
type QualificationOverlapInput = Pick<
    Infer<typeof materializedQualificationInput>,
    "captureId" | "changes"
> & {
    producer?: Infer<typeof documentProducerSelectionValidator>;
};

/** The stored documentary qualification for the same document, when one exists. */
type QualificationOverlapPrevious = Infer<
    typeof documentaryQualificationOutput
> | null;

const PREVIEW_MAX_CHARS = 90;
const DISPLAYED_PASSAGES = 4;
const MAX_EXPECTED_CHARS = 400;

function normalizeStatement(statement: string) {
    return statement.trim().replace(/\s+/gu, " ").toLowerCase();
}

function passageKey(captureId: string, passageOrder: number) {
    return `${captureId}:${passageOrder}`;
}

function extraCount(count: number) {
    return count > 1 ? ` (+${count - 1} more)` : "";
}

function statementPreview(statement: string, budget: number) {
    const collapsed = statement.trim().replace(/\s+/gu, " ");
    const limit = Math.max(4, budget - 3);
    if (collapsed.length <= limit) return collapsed;
    return `${collapsed.slice(0, limit).trimEnd()}...`;
}

/**
 * Deterministically refuses a submission that replays a stated producer or repeats already recorded
 * contributions, before capacity reservation or a paid documentary control.
 */
export function assertNoUnconfirmedQualificationOverlap(
    input: QualificationOverlapInput,
    previous: QualificationOverlapPrevious,
): void {
    if (!previous || previous.contributions.length === 0) return;
    const issues: { path: string; expected: string }[] = [];
    const add = (path: string, expected: string) => {
        if (issues.length < MAX_VALIDATION_FEEDBACK_ISSUES)
            issues.push({ path, expected });
    };
    const onlyAnonymousAdditions = input.changes.every(
        (change) => change.contributionId === undefined,
    );
    if (
        input.producer !== undefined &&
        previous.producer !== undefined &&
        (previous.producer.state === "stated" ||
            input.producer.state === "not_established") &&
        onlyAnonymousAdditions
    ) {
        const count = previous.contributions.length;
        const first = previous.contributions[0];
        add(
            "producer",
            `This document already has ${count} recorded contribution${count === 1 ? "" : "s"} (${first?.id ?? ""}${extraCount(count)}); nothing from this submission was recorded. Skip entries already covered in activeWork.contributionObservations, omit producer on follow-up additions, or pass contributionId to correct an existing contribution.`,
        );
    }
    const indexed = new Map<string, DocumentaryContribution[]>();
    for (const contribution of previous.contributions) {
        for (const quote of contribution.evidence) {
            const key = passageKey(quote.captureId, quote.passageOrder);
            const holders = indexed.get(key);
            if (holders) holders.push(contribution);
            else indexed.set(key, [contribution]);
        }
    }
    for (const [index, change] of input.changes.entries()) {
        if (change.contributionId !== undefined) continue;
        const normalized = normalizeStatement(change.contribution.statement);
        const duplicate = previous.contributions.find(
            (contribution) =>
                normalizeStatement(contribution.statement) === normalized,
        );
        if (duplicate) {
            add(
                `changes[${index}]`,
                `The same statement is already recorded as contribution ${duplicate.id}. Nothing from this submission was recorded. Skip this entry if already covered in activeWork.contributionObservations, or pass contributionId to correct that contribution.`,
            );
            continue;
        }
        if (change.distinctFromExisting === true) continue;
        const sharedPairs = new Map<
            string,
            { captureId: string; passageOrder: number }
        >();
        const overlapping = new Map<string, DocumentaryContribution>();
        for (const quote of change.contribution.evidence) {
            const key = passageKey(quote.captureId, quote.passageOrder);
            const holders = indexed.get(key);
            if (!holders) continue;
            sharedPairs.set(key, quote);
            for (const holder of holders) overlapping.set(holder.id, holder);
        }
        if (!sharedPairs.size) continue;
        const orderedPairs = [...sharedPairs.values()].sort(
            (a, b) =>
                a.passageOrder - b.passageOrder ||
                a.captureId.localeCompare(b.captureId),
        );
        const displayed = orderedPairs
            .slice(0, DISPLAYED_PASSAGES)
            .map((pair) => pair.passageOrder)
            .join(", ");
        const passageList = `${displayed}${orderedPairs.length > DISPLAYED_PASSAGES ? ` (+${orderedPairs.length - DISPLAYED_PASSAGES} more)` : ""}`;
        const secondaryNote = orderedPairs.some(
            (pair) => pair.captureId !== input.captureId,
        )
            ? " on a secondary capture"
            : "";
        const overlappingList = [...overlapping.values()];
        const first = overlappingList[0];
        const prefix = `Already recorded on passage(s) ${passageList}${secondaryNote} by ${first?.id ?? ""}${extraCount(overlappingList.length)} ("`;
        const suffix =
            '"). Nothing was recorded. Skip if already covered in activeWork.contributionObservations, pass contributionId to correct, or set distinctFromExisting: true only for a different fact.';
        const previewBudget = Math.min(
            PREVIEW_MAX_CHARS,
            Math.max(40, MAX_EXPECTED_CHARS - prefix.length - suffix.length),
        );
        add(
            `changes[${index}]`,
            `${prefix}${statementPreview(first?.statement ?? "", previewBudget)}${suffix}`,
        );
    }
    if (issues.length)
        throw executionError("qualification_overlap_refused", issues);
}
