import { readBoundedBody } from "@convex/integrations/boundedBody";
import { expect, test, vi } from "vitest";

function streamed(chunks: number[][], cancel = vi.fn()) {
    let next = 0;
    return new ReadableStream<Uint8Array>(
        {
            pull(controller) {
                const chunk = chunks[next++];
                if (chunk) controller.enqueue(new Uint8Array(chunk));
                else controller.close();
            },
            cancel,
        },
        { highWaterMark: 0 },
    );
}

test("decodes a body of exactly the limit, with a character split across chunks", async () => {
    // "é€" is five UTF-8 bytes; the split falls inside the second character.
    const response = new Response(
        streamed([
            [0xc3, 0xa9, 0xe2],
            [0x82, 0xac],
        ]),
    );
    await expect(readBoundedBody(response, 5)).resolves.toEqual({
        kind: "text",
        text: "é€",
    });
    expect(response.body?.locked).toBe(false);
});

test("refuses a declared length above the limit without reading, and cancels the body", async () => {
    const cancel = vi.fn();
    const response = new Response(streamed([[1]], cancel), {
        headers: { "content-length": "6" },
    });
    await expect(readBoundedBody(response, 5)).resolves.toEqual({
        kind: "too_large",
        declaredBytes: 6,
    });
    expect(cancel).toHaveBeenCalledOnce();
});

test("stops at the first chunk that crosses the limit and cancels the stream", async () => {
    const cancel = vi.fn();
    const response = new Response(
        streamed([[1, 2, 3], [4, 5, 6], [7]], cancel),
    );
    await expect(readBoundedBody(response, 5)).resolves.toEqual({
        kind: "too_large",
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body?.locked).toBe(false);
});

test("reports a response without a body", async () => {
    await expect(readBoundedBody(new Response(null), 5)).resolves.toEqual({
        kind: "missing",
    });
});

test("propagates a stream failure and releases the reader", async () => {
    const failure = new Error("connection lost");
    const response = new Response(
        new ReadableStream({ pull: (c) => c.error(failure) }),
    );
    await expect(readBoundedBody(response, 5)).rejects.toBe(failure);
    expect(response.body?.locked).toBe(false);
});

test("abandons a stalled read when the caller aborts, cancelling with that reason", async () => {
    const cancel = vi.fn();
    const response = new Response(
        new ReadableStream({ pull: () => new Promise(() => {}), cancel }),
    );
    const reason = new Error("deadline");
    let abort: (reason: unknown) => void = () => {};
    const aborted = new Promise<never>((_resolve, reject) => {
        abort = reject;
    });
    const read = readBoundedBody(response, 5, aborted);
    abort(reason);
    await expect(read).rejects.toBe(reason);
    expect(cancel).toHaveBeenCalledWith(reason);
    expect(response.body?.locked).toBe(false);
});
