import { internal } from "@convex/_generated/api";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { afterEach, expect, test, vi } from "vitest";
import { seedInspectedEvidence } from "@/__tests__/setup/source-preparation";

afterEach(() => vi.unstubAllGlobals());

test("materializes the approved inspected bytes once without retrieval or disposable upload leases", async () => {
    const { t, args, captureId, text } = await seedInspectedEvidence();
    const fetch = vi.fn(() => {
        throw new Error("Unexpected provider call");
    });
    vi.stubGlobal("fetch", fetch);
    const first = await t.action(
        internal.evidenceActions.retrieveAndNormalizeExaSource,
        args,
    );
    const second = await t.action(
        internal.evidenceActions.retrieveAndNormalizeExaSource,
        args,
    );
    expect(first.status).toBe("succeeded");
    expect(second).toMatchObject({
        sourceVersionId: first.sourceVersionId,
        reused: true,
    });
    const artifacts = await t.run(async (ctx) => ({
        capture: await ctx.db.get(captureId),
        versions: await ctx.db.query("sourceVersions").collect(),
        passages: await ctx.db.query("sourcePassages").collect(),
        leases: await ctx.db.query("artifactUploadLeases").collect(),
    }));
    expect(artifacts.versions).toHaveLength(1);
    expect(artifacts.versions[0]).toMatchObject({
        storageId: artifacts.capture?.storageId,
        contentHash: sha256Hex(text),
        acceptedDecisionId: args.acceptedDecisionId,
    });
    expect(artifacts.passages.length).toBeGreaterThan(0);
    expect(artifacts.leases).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
});

test.each([
    "missing",
    "corrupt",
    "missing_pin",
    "missing_proposal",
] as const)("reports a %s approved capture without fetching replacement content", async (mode) => {
    const { t, args, captureId } = await seedInspectedEvidence();
    await t.run(async (ctx) => {
        const capture = await ctx.db.get(captureId);
        if (!capture?.storageId) throw new Error("Missing fixture storage");
        if (mode === "missing") await ctx.storage.delete(capture.storageId);
        else if (mode === "corrupt")
            await ctx.db.patch(captureId, {
                contentHash: sha256Hex("different bytes"),
            });
        else if (mode === "missing_proposal")
            await ctx.db.patch(args.corpusRevisionId, {
                sourceSelectionProposalId: undefined,
            });
        else {
            const item = await ctx.db
                .query("sourceSelectionProposalItems")
                .first();
            if (!item) throw new Error("Missing fixture proposal item");
            await ctx.db.patch(item._id, { sourceCaptureId: undefined });
        }
    });
    const fetch = vi.fn(() => {
        throw new Error("Unexpected provider call");
    });
    vi.stubGlobal("fetch", fetch);
    const result = await t.action(
        internal.evidenceActions.retrieveAndNormalizeExaSource,
        args,
    );
    expect(result).toMatchObject({
        status: "failed",
        failureReason:
            mode === "corrupt" ? "capture_corrupt" : "capture_unavailable",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(
        await t.run((ctx) => ctx.db.query("sourceVersions").collect()),
    ).toHaveLength(0);
});

test("accepted source decisions cannot materialize a capture before corpus approval", async () => {
    const { t, args } = await seedInspectedEvidence();
    await t.run((ctx) =>
        ctx.db.patch(args.corpusRevisionId, {
            status: "draft",
            approvedAt: undefined,
            approvedByVisitorId: undefined,
        }),
    );
    const fetch = vi.fn(() => {
        throw new Error("Unexpected provider call");
    });
    vi.stubGlobal("fetch", fetch);
    expect(
        await t.action(
            internal.evidenceActions.retrieveAndNormalizeExaSource,
            args,
        ),
    ).toMatchObject({ status: "failed" });
    expect(
        await t.run((ctx) => ctx.db.query("sourceVersions").collect()),
    ).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
});
