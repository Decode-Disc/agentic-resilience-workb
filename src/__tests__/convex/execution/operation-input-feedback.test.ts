import { sourcesDefinition } from "@convex/domain/sourcesAgent";
import { operationInputFeedback } from "@convex/execution/operationContracts";
import { ValidationError } from "convex-helpers/validators";
import { assert, expect, test } from "vitest";

const operation = sourcesDefinition.operations.submit_documentary_qualification;
assert(operation);
const schema = operation.inputValidator;

const contribution = {
    kind: "asserted_fact",
    needIds: ["common-context"],
    statement: "The vendor reports subscription growth.",
};

function feedback(value: unknown) {
    return operationInputFeedback(
        schema,
        new ValidationError("object", "string", ""),
        value,
    );
}

test("a list sent as broken JSON text names where the text breaks", () => {
    // The closing brace of the contribution is missing, as a long submission can leave it.
    const changes = '[{"contribution":{"statement":"Growth was strong."}]';
    const issue = feedback({ sourceId: "s", captureId: "c", changes }).find(
        ({ path }) => path === "changes",
    );
    expect(issue?.expected).toMatch(/^array, but received text/);
    expect(issue?.expected).toContain("not valid JSON");
    expect(issue?.expected).toContain('strong."}]');
    expect(issue?.expected.length).toBeLessThanOrEqual(256);
});

test("a list sent as valid JSON text asks for the list itself", () => {
    const issue = feedback({
        sourceId: "s",
        captureId: "c",
        changes: JSON.stringify([{ contribution }]),
    }).find(({ path }) => path === "changes");
    expect(issue?.expected).toBe(
        "array, but received text; send the value itself, not JSON text",
    );
});

test("a field sent one level too low or too high names the level that declares it", () => {
    const issues = feedback({
        sourceId: "s",
        captureId: "c",
        changes: [
            { contribution: { ...contribution, contributionId: "known" } },
            { contribution, statement: "Misplaced", unknown: true },
        ],
    });
    expect(issues).toContainEqual({
        path: "changes[0].contribution.contributionId",
        expected: "nothing here; it belongs at changes[0].contributionId",
    });
    expect(issues).toContainEqual({
        path: "changes[1].statement",
        expected:
            "nothing here; it belongs at changes[1].contribution.statement",
    });
    expect(issues).toContainEqual({
        path: "changes[1].unknown",
        expected: "nothing",
    });
});
