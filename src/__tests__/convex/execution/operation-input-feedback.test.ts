import { sourcesDefinition } from "@convex/domain/sourcesAgent";
import {
    operationInputFeedback,
    placeMisplacedFields,
} from "@convex/execution/operationContracts";
import { ValidationError, validate } from "convex-helpers/validators";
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

const complete = {
    ...contribution,
    period: "undated",
    modality: "reported",
    attribution: "Vendor",
    evidence: [{ readRequestId: "read", passageOrder: 1 }],
};
const submission = (change: object) => ({
    sourceId: "s",
    captureId: "c",
    expectedTaskId: null,
    changes: [{ contribution: complete }, change],
});

test("a field sent one level too low or too high is placed where the schema declares it", () => {
    expect(
        placeMisplacedFields(
            schema,
            submission({
                contribution: { ...complete, contributionId: "known" },
            }),
        ),
    ).toEqual(submission({ contributionId: "known", contribution: complete }));
    const { statement, ...withoutStatement } = complete;
    expect(
        placeMisplacedFields(
            schema,
            submission({ statement, contribution: withoutStatement }),
        ),
    ).toEqual(submission({ contribution: complete }));
});

test("an identical copy of a field is dropped and the submitted value is left untouched", () => {
    const sent = submission({ ...complete, contribution: complete });
    const before = structuredClone(sent);
    // needIds and evidence are lists: copies are compared by content.
    expect(placeMisplacedFields(schema, sent)).toEqual(
        submission({ contribution: complete }),
    );
    expect(sent).toEqual(before);
});

test.each([
    [
        "a copy that contradicts the declared field",
        { contribution: complete, statement: "Something else." },
    ],
    [
        "an identity that contradicts the declared one",
        {
            contributionId: "one",
            contribution: { ...complete, contributionId: "two" },
        },
    ],
    [
        "a field that no neighbouring level declares",
        { contribution: { ...complete, contributionId: "known" }, extra: true },
    ],
    [
        "a placed value of the wrong type",
        { contribution: { ...complete, contributionId: 7 } },
    ],
    [
        "a field sent inside a list item",
        {
            contribution: {
                ...complete,
                evidence: [
                    {
                        readRequestId: "read",
                        passageOrder: 1,
                        statement: complete.statement,
                    },
                ],
            },
        },
    ],
])("%s leaves the whole submission as sent", (_, change) => {
    const sent = submission(change);
    expect(placeMisplacedFields(schema, sent)).toBe(sent);
});

test("the submissions these placements start from are valid once every field is where it belongs", () => {
    expect(validate(schema, submission({ contribution: complete }))).toBe(true);
});
