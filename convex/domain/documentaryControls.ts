import {
    REQUEST_DOCUMENTARY_CHECK,
    SUBMIT_DOCUMENTARY_QUALIFICATION,
} from "@convex/execution/operationNames";

/** The paid examinations of a document: the only effects that may run beside one another. */
export function isDocumentaryControl(kind: string) {
    return (
        kind === SUBMIT_DOCUMENTARY_QUALIFICATION ||
        kind === REQUEST_DOCUMENTARY_CHECK
    );
}

/** What a control examines. Two controls sharing a target run one after the other. */
export function documentaryControlTargets(input: {
    kind: string;
    sourceId?: unknown;
    captureId?: unknown;
}): string[] {
    if (!isDocumentaryControl(input.kind)) return [];
    return [
        ...(input.sourceId ? [`source:${input.sourceId}`] : []),
        ...(input.captureId ? [`capture:${input.captureId}`] : []),
    ];
}
