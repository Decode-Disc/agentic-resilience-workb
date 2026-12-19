import { expect, test } from "vitest";

test("an operation subject leads the visible summary", async () => {
    const { conversationOperation } = await import(
        "@/lib/presentation/workbench"
    );
    const operation = conversationOperation(
        {
            id: "operations" as never,
            title: "Prepare documentary contributions",
            status: "completed",
            succeeded: true,
            summary: "Documentary contributions recorded.",
            sourceId: "sources" as never,
            subject: "CCC 2025 Form 10-K",
            createdAt: 1,
        },
        "running",
    );
    expect(operation.summary).toBe(
        "CCC 2025 Form 10-K · Documentary contributions recorded.",
    );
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
