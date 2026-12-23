export type BoundedBody =
    | { kind: "text"; text: string }
    | { kind: "missing" }
    | { kind: "too_large"; declaredBytes?: number };

/**
 * Reads a buffered response body as UTF-8, refusing one whose declared or received bytes exceed `maxBytes`.
 * The limit, the error it becomes and the meaning of a missing body belong to the caller. A caller's
 * `aborted` promise abandons a stalled read and cancels the stream with its rejection. Never use this for a
 * streamed model reply.
 */
export async function readBoundedBody(
    response: Response,
    maxBytes: number,
    aborted?: Promise<never>,
): Promise<BoundedBody> {
    const declaredBytes = Number(response.headers.get("content-length"));
    if (declaredBytes > maxBytes) {
        // The verdict is already known; a failed cancellation must not replace it.
        await response.body?.cancel().catch(() => {});
        return { kind: "too_large", declaredBytes };
    }
    if (!response.body) return { kind: "missing" };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = "";
    try {
        while (true) {
            const chunk = await (aborted
                ? Promise.race([reader.read(), aborted])
                : reader.read());
            if (chunk.done) break;
            bytes += chunk.value.byteLength;
            if (bytes > maxBytes) {
                await reader.cancel().catch(() => {});
                return { kind: "too_large" };
            }
            text += decoder.decode(chunk.value, { stream: true });
        }
    } catch (error) {
        void reader.cancel(error).catch(() => {});
        throw error;
    } finally {
        reader.releaseLock();
    }
    return { kind: "text", text: text + decoder.decode() };
}
