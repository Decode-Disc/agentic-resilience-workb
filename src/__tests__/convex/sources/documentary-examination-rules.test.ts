// biome-ignore assist/source/organizeImports: harness import must stay first to register the DNS mock
import {
    fixture,
    mockControlReply,
} from "@/__tests__/setup/documentary-control";

import { internal } from "@convex/_generated/api";
import { documentaryExaminationVersion } from "@convex/domain/documentaryExamination";
import type { documentarySubmissionValue } from "@convex/domain/sourcesContracts";
import type { Infer } from "convex/values";
import { assert, expect, test, vi } from "vitest";
import { dispatchSourcesOperation } from "@/__tests__/setup/sources-mission";

vi.mock("@convex/domain/documentaryExamination", async (importOriginal) => {
    const original =
        await importOriginal<
            typeof import("@convex/domain/documentaryExamination")
        >();
    return {
        ...original,
        documentaryExaminationVersion: vi.fn(
            original.documentaryExaminationVersion,
        ),
    };
});

test("an unchanged contribution reuses its examination until the examination rules change", async () => {
    const f = await fixture();
    mockControlReply("context_only");
    const submit = async (requestId: typeof f.requestId) => {
        const outcome = await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        });
        assert(outcome.kind === "success");
        const { taskId }: Infer<typeof documentarySubmissionValue> = JSON.parse(
            outcome.valueJson,
        );
        return taskId;
    };
    const resubmit = async (
        cause: string,
        taskId: Awaited<ReturnType<typeof submit>>,
        // An identical operation input is answered before any examination, so the second request differs here.
        distinctFromExisting?: true,
    ) => {
        const task = await f.t.run((ctx) => ctx.db.get(taskId));
        assert(task?.output.kind === "documentary_qualification");
        const contribution = task.output.contributions[0];
        assert(contribution);
        const { id, version, evidence: _evidence, ...content } = contribution;
        return submit(
            await f.t.mutation(internal.execution.operations.enqueue, {
                missionId: f.missionId,
                expectedGeneration: 4,
                cause,
                input: {
                    kind: "submit_documentary_qualification",
                    sourceId: f.sourceId,
                    captureId: f.captureId,
                    expectedTaskId: taskId,
                    changes: [
                        {
                            contributionId: id,
                            expectedVersion: version,
                            ...(distinctFromExisting
                                ? { distinctFromExisting }
                                : {}),
                            contribution: {
                                ...content,
                                evidence: [
                                    {
                                        readRequestId: f.readRequestId,
                                        passageOrder: f.passage.order,
                                    },
                                ],
                            },
                        },
                    ],
                },
            }),
        );
    };

    const first = await submit(f.requestId);
    const same = await resubmit("same-rules", first);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);

    vi.mocked(documentaryExaminationVersion).mockReturnValue("edited-rules");
    await resubmit("edited-rules", same, true);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
});
