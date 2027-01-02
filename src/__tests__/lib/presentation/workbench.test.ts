import { expect, test } from "vitest";

type Work = Parameters<
    typeof import("@/lib/presentation/workbench").workbenchTurn
>[0];
type Operation = Work["operations"][number];

const activeTurn: Work["turn"] = {
    _id: "turn" as never,
    _creationTime: 1,
    conversationId: "conversation" as never,
    runId: "run" as never,
    instructionVersion: 1,
    messageCount: 1,
    generation: 1,
    status: "active",
    createdAt: 1,
    preview: undefined,
};

const operation = (overrides: Partial<Operation> = {}): Operation => ({
    id: "operation" as never,
    title: "Prepare documentary contributions",
    status: "completed",
    succeeded: true,
    summary: "",
    createdAt: 1,
    ...overrides,
});

test("an operation subject leads the visible summary", async () => {
    const { conversationOperations } = await import(
        "@/lib/presentation/workbench"
    );
    const [shown] = conversationOperations(
        [
            operation({
                summary: "Documentary contributions recorded.",
                sourceId: "sources" as never,
                subject: "CCC 2025 Form 10-K",
            }),
        ],
        "running",
    );
    expect(shown?.summary).toBe(
        "CCC 2025 Form 10-K · Documentary contributions recorded.",
    );
});

test("a failed step reads as retried only when the same step ran again on the same subject", async () => {
    const { conversationOperations } = await import(
        "@/lib/presentation/workbench"
    );
    const failed = { succeeded: false, subject: "Form 10-K" };
    const states = (...operations: Operation[]) =>
        conversationOperations(operations, "running").map(({ state }) => state);
    expect(
        states(operation(failed), operation({ subject: "Form 10-K" })),
    ).toEqual(["retried", "completed"]);
    expect(
        states(operation(failed), operation({ subject: "Form 10-Q" })),
    ).toEqual(["interrupted", "completed"]);
    expect(states(operation(), operation(failed))).toEqual([
        "completed",
        "interrupted",
    ]);
});

test("a reply lists the acknowledgement, then replaced replies and steps in the order they happened", async () => {
    const { workbenchTurn } = await import("@/lib/presentation/workbench");
    const turn = workbenchTurn({
        turn: activeTurn,
        missionStatus: "waiting",
        operations: [
            operation({ id: "first" as never, createdAt: 3 }),
            operation({ id: "second" as never, createdAt: 6 }),
        ],
        notes: [
            {
                id: "opening" as never,
                text: "Request received.",
                createdAt: 4,
                acknowledgement: true,
            },
            {
                id: "next" as never,
                text: "A refused draft.",
                createdAt: 5,
                replacedFor: "response_contradiction",
            },
        ],
        operationsLimited: false,
    });
    expect(turn.state).toBe("running");
    expect(
        turn.entries.map((entry) =>
            entry.kind === "operation" ? entry.operation.id : entry.id,
        ),
    ).toEqual(["opening", "first", "next", "second"]);
});

test("a replaced reply carries analyst copy for its reason and never the recorded code", async () => {
    const { workbenchTurn } = await import("@/lib/presentation/workbench");
    const turn = workbenchTurn({
        turn: activeTurn,
        missionStatus: "waiting",
        operations: [],
        notes: [
            {
                id: "program" as never,
                text: "First draft.",
                createdAt: 1,
                replacedFor: "framing_program_required",
            },
            {
                id: "facts" as never,
                text: "Second draft.",
                createdAt: 2,
                replacedFor: "response_contradiction",
            },
            {
                id: "form" as never,
                text: "Third draft.",
                createdAt: 3,
                replacedFor: "invalid_completion",
            },
            {
                id: "opening" as never,
                text: "Request received.",
                createdAt: 4,
                acknowledgement: true,
            },
        ],
        operationsLimited: false,
    });
    // The acknowledgement leads the work although it was written after the others.
    expect(turn.entries).toEqual([
        {
            kind: "note",
            id: "opening",
            text: "Request received.",
            acknowledgement: true,
        },
        {
            kind: "note",
            id: "program",
            text: "First draft.",
            replacedReason:
                "The previous answer came before the research program was saved.",
        },
        {
            kind: "note",
            id: "facts",
            text: "Second draft.",
            replacedReason:
                "The previous answer did not match the current state of the dossier.",
        },
        {
            kind: "note",
            id: "form",
            text: "Third draft.",
            replacedReason:
                "The previous answer could not be published as written.",
        },
    ]);
});

test("a full conversation journal explains preservation without inviting a futile new request", async () => {
    const { workbenchFailureCopy } = await import(
        "@/lib/presentation/workbench"
    );
    const copy = workbenchFailureCopy("pi_storage_capacity");
    expect(copy).toContain("conversation");
    expect(copy).toContain("remain available");
    expect(copy).not.toMatch(/send.*message|narrower request/i);
    expect(copy).not.toContain("pi_storage_capacity");
});

test("an unresolved conversation explains recovery without promising a futile resend", async () => {
    const code = "native_settlement_incomplete";
    const { workbenchFailureCopy } = await import(
        "@/lib/presentation/workbench"
    );
    const copy = workbenchFailureCopy(code);
    expect(copy).toContain("requires recovery");
    expect(copy).toContain("recorded work remain available");
    expect(copy).not.toMatch(
        /native_settlement|history_recovery|Send another message|writer|session/,
    );
});

test("a conversation from an earlier Workbench version points to a new dossier instead of a futile resend", async () => {
    const { workbenchFailureCopy } = await import(
        "@/lib/presentation/workbench"
    );
    const copy = workbenchFailureCopy("definition_version_conflict");
    expect(copy).toContain("earlier version");
    expect(copy).toContain("new dossier");
    expect(copy).not.toMatch(
        /Send another message|definition_version|conflict/,
    );
});

test("a dossier without a public-search allowance explains what cannot run", async () => {
    const { workbenchFailureCopy } = await import(
        "@/lib/presentation/workbench"
    );
    const copy = workbenchFailureCopy("public_context_allowance_unavailable");
    expect(copy).toContain("Public searches and readings are not available");
    expect(copy).toContain("saved");
    expect(copy).not.toContain("public_context_allowance_unavailable");
    expect(copy).not.toMatch(/WORKBENCH_|allowance/i);
});

test("a blocked documentary qualification is named in plain copy, never as a raw key", async () => {
    const { analystReadinessWarning } = await import(
        "@/lib/presentation/workbench"
    );
    const warning = analystReadinessWarning(
        [
            { capability: "workbench_agent", status: "ready" },
            { capability: "documentary_qualification", status: "blocked" },
        ],
        ["documentary_qualification"],
    );
    expect(warning?.description).toContain(
        "documentary qualification is unavailable",
    );
    expect(warning?.description).not.toContain("documentary_qualification");
    expect(warning?.description).not.toContain("workbench_agent");
});

test("an unavailable Workbench model is explained without assuming the dossier is still being framed", async () => {
    const { workbenchFailureCopy } = await import(
        "@/lib/presentation/workbench"
    );
    for (const code of [
        "missing_authorized_route",
        "configuration_unavailable",
        "paid_work_disabled",
    ]) {
        const copy = workbenchFailureCopy(code);
        expect(copy).toBe(
            "The Research partner cannot respond right now. Your dossier and messages are saved; send your message again later.",
        );
        expect(copy).not.toMatch(/framing|route|configuration|paid/i);
    }
});

test("a reached budget says when work can resume, without amounts or a request to narrow the question", async () => {
    const { workbenchFailureCopy } = await import(
        "@/lib/presentation/workbench"
    );
    expect(
        workbenchFailureCopy("spending_limit_reached", Date.UTC(2027, 0, 4)),
    ).toBe(
        "The workspace has reached its spending budget. Work can resume from January 4, 2027 at 00:00 UTC. Your messages and recorded work are saved; send your message again then.",
    );
    expect(workbenchFailureCopy("spending_limit_reached")).toBe(
        "The workspace has reached its spending budget. Work can resume once the budget is renewed or raised. Your messages and recorded work are saved; send your message again then.",
    );
});
