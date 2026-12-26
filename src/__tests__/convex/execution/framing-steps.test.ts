import type { Doc } from "@convex/_generated/dataModel";
import { framingStep } from "@convex/domain/framingSteps";
import { expect, test } from "vitest";

type Request = Doc<"agentOperationRequests">;
const url = "https://claims.example/routing";
/** Only the fields a step is derived from; the integration test covers complete stored records. */
function reading(values: object = {}): Request {
    const record: object = {
        _id: "reading",
        input: { kind: "acquire_document", reference: "analyst-link" },
        pin: {
            kind: "documentary_v1",
            scope: { kind: "framing" },
            target: { kind: "acquisition", canonicalUrl: url },
        },
        ...values,
    };
    return record as Request;
}

test("a page known only by its address is named by that address, without its internal reference", () => {
    const step = framingStep(reading(), []);
    expect(step).toEqual({ kind: "page", url });
});

test("a reading refused before its address was authorized names no page", () => {
    expect(framingStep(reading({ pin: undefined }), [])).toBeUndefined();
});

test("a stored reading that no longer has the expected shape keeps its address and claims no title", () => {
    const step = framingStep(
        reading({
            outcome: { kind: "success", valueJson: '{"document":{}}' },
        }),
        [],
    );
    expect(step).toEqual({ kind: "page", url });
});

test("a page read for prepared sources is not a step of the research program", () => {
    expect(
        framingStep(
            reading({
                pin: {
                    kind: "documentary_v1",
                    scope: { kind: "sources" },
                    target: { kind: "acquisition", canonicalUrl: url },
                },
            }),
            [],
        ),
    ).toBeUndefined();
});
