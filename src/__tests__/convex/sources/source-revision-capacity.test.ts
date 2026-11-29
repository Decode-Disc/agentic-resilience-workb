import { hasTransactionRoom } from "@convex/domain/sourceRevisionHistory";
import { expect, test } from "vitest";

const metrics = (bytes: number, queries: number) => ({
    bytesRead: { used: 0, remaining: bytes },
    documentsRead: { used: 0, remaining: queries },
    databaseQueries: { used: 0, remaining: queries },
    bytesWritten: { used: 0, remaining: 1024 },
    documentsWritten: { used: 0, remaining: 10 },
    functionsScheduled: { used: 0, remaining: 10 },
    scheduledFunctionArgsBytes: { used: 0, remaining: 1024 },
    filesWritten: { used: 0, remaining: 10 },
    fileWriteBytes: { used: 0, remaining: 1024 },
    filesRead: { used: 0, remaining: 10 },
    fileReadBytes: { used: 0, remaining: 1024 },
});

test("a reserved batch checks transaction room against the batch, not a fixed step", () => {
    const room = metrics(80 * 1024, 7);
    // A single default step fits, but a larger reserved batch does not.
    expect(hasTransactionRoom(room)).toBe(true);
    expect(hasTransactionRoom(room, 96 * 1024, 6)).toBe(false);
    expect(hasTransactionRoom(metrics(100 * 1024, 7), 96 * 1024, 6)).toBe(true);
});
