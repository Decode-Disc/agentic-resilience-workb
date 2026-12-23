import { api } from "@convex/_generated/api";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { MAX_SOURCE_SEARCH_RESULTS } from "@convex/resourcePolicy";
import { expect, test } from "vitest";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";

/** A dossier before research launch holding one stored capture: no index, no Sources library. */
async function seedStoredCapture(text: string) {
    const f = await seedSourcePreparation();
    const captureId = await f.t.run(async (ctx) =>
        ctx.db.insert("sourceCaptures", {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            sourceId: f.sourceId,
            executionGeneration: 3,
            captureKey: "saved-before-launch",
            requestInputHash: sha256Hex("saved-before-launch"),
            status: "committed",
            requestedUrl: "https://www.servicenow.com/products/workflows.html",
            storageId: await ctx.storage.store(
                new Blob([text], { type: "text/plain" }),
            ),
            contentHash: sha256Hex(text),
            byteCount: new TextEncoder().encode(text).length,
            normalizerVersion: "test-v1",
            createdAt: 1,
            updatedAt: 1,
        }),
    );
    const owner = f.t.withIdentity({ subject: f.userId });
    const read = () =>
        owner.action(api.sourceRetrievalActions.readSavedDocument, {
            runId: f.runId,
            sourceId: f.sourceId,
        });
    return { ...f, captureId, owner, read };
}

test("a stored capture is readable whole before launch without building an index", async () => {
    const f = await seedStoredCapture(
        "Opening statement.\n\n# Platform\n\nWorkflow software.\n\nOne data model.\n\n# Risks\n\nRenewals may slow.",
    );
    expect(await f.read()).toEqual({
        status: "ready",
        sections: [
            {
                id: "excerpt-0",
                passages: [{ order: 0, quotation: "Opening statement." }],
            },
            {
                id: "excerpt-1",
                heading: "Platform",
                passages: [
                    {
                        order: 1,
                        quotation: "Workflow software.\n\nOne data model.",
                    },
                ],
            },
            {
                id: "excerpt-2",
                heading: "Risks",
                passages: [{ order: 2, quotation: "Renewals may slow." }],
            },
        ],
    });
    expect(
        await f.t.run(async (ctx) => [
            await ctx.db.query("sourceSearchPassages").collect(),
            await ctx.db.query("sourceSearchCaptures").collect(),
        ]),
    ).toEqual([[], []]);
});

test("text shared by overlapping table passages is read once", async () => {
    const text = [
        "Table caption.",
        "| segment |",
        "Between the tables.",
        "| revenue |",
        "Closing remark.",
    ].join("\n\n");
    const f = await seedStoredCapture(text);
    const result = await f.read();
    expect(
        result?.status === "ready" &&
            result.sections
                .flatMap((section) => section.passages)
                .map((passage) => passage.quotation)
                .join("\n\n"),
    ).toBe(text);
});

test("a saved document is refused to another visitor and hidden from another dossier", async () => {
    const f = await seedStoredCapture("Workflow software.");
    const other = await seedSourcePreparation({}, f.t);
    const otherOwner = f.t.withIdentity({ subject: other.userId });
    await expect(
        otherOwner.action(api.sourceRetrievalActions.readSavedDocument, {
            runId: f.runId,
            sourceId: f.sourceId,
        }),
    ).rejects.toThrow("Unauthorized");
    expect(
        await otherOwner.action(api.sourceRetrievalActions.readSavedDocument, {
            runId: other.runId,
            sourceId: f.sourceId,
        }),
    ).toBeNull();
});

test("a source that was only found has no readable document", async () => {
    const f = await seedStoredCapture("Workflow software.");
    await f.t.run((ctx) => ctx.db.delete(f.captureId));
    expect(await f.read()).toEqual({ status: "unavailable" });
});

test("stored bytes that no longer match the capture are not shown", async () => {
    const f = await seedStoredCapture("Workflow software.");
    await f.t.run((ctx) =>
        ctx.db.patch(f.captureId, { contentHash: sha256Hex("replaced") }),
    );
    expect(await f.read()).toEqual({ status: "unavailable" });
});

test("a document beyond the extraction limits is reported unavailable", async () => {
    const f = await seedStoredCapture(
        "# Section\n\nText.\n\n".repeat(MAX_SOURCE_SEARCH_RESULTS + 1),
    );
    expect(await f.read()).toEqual({ status: "unavailable" });
});
