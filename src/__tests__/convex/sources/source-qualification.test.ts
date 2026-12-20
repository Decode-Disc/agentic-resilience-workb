import { qualificationExecutionVersion } from "@convex/domain/sourceQualification";
import { expect, test } from "vitest";

test("keeps the accepted default while the assertion candidate remains explicitly executable", () => {
    expect(qualificationExecutionVersion()).toBe("source-qualification-v4");
    expect(qualificationExecutionVersion("source-qualification-v5")).toBe(
        "source-qualification-v5",
    );
});
