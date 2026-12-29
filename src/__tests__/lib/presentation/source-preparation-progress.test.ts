import { expect, test } from "vitest";
import { preparationProgress } from "@/lib/presentation/source-preparation-progress";

type Input = Parameters<typeof preparationProgress>[0];
type Operation = NonNullable<Input["sourcesWork"]>["operations"][number];

const source = (
    id: string,
    state: Input["sources"][number]["state"],
    unavailable = false,
) =>
    ({
        id,
        title: `Title ${id}`,
        url: `https://example.test/${id}`,
        format: "HTML",
        state,
        unavailable,
        passagesAvailable: state === "captured",
    }) as Input["sources"][number];
const operation = (fields: Partial<Operation>) =>
    ({
        id: "operation",
        title: "Inspect recorded work",
        status: "completed",
        succeeded: true,
        summary: "",
        createdAt: 1,
        ...fields,
    }) as Operation;
const engaged = (
    sourceId: string,
    step: "opening" | "reading" | "checking",
    startedAt: number | undefined = 100,
) =>
    operation({
        status: "running",
        documentStep: {
            sourceId,
            step,
            startedAt,
        } as Operation["documentStep"],
    });
const input = (fields: Partial<Input> = {}, operations: Operation[] = []) =>
    ({
        sourcesPhase: "collecting",
        preparation: {
            sourcesMission: {
                needs: [{ id: "need-1", information: "Who sets the rules" }],
            },
        },
        sources: [
            source("a", "found"),
            source("b", "capturing"),
            source("c", "captured"),
            source("d", "captured"),
        ],
        sourcesWork: { startedAt: 10, pausedMs: 0, operations },
        ...fields,
    }) as Input;
const ids = (view: ReturnType<typeof preparationProgress>) =>
    Object.fromEntries(
        Object.entries(view.lanes).map(([lane, documents]) => [
            lane,
            documents.map(({ id }) => id),
        ]),
    );

test("a captured document returns to In progress while it is checked, and each document has one place", () => {
    const view = preparationProgress(
        input({}, [engaged("c", "checking"), engaged("a", "opening", 200)]),
    );
    expect(ids(view)).toEqual({
        found: [],
        inProgress: ["a", "b", "c"],
        captured: ["d"],
    });
    expect(
        view.lanes.inProgress.map(({ step }) => [step?.label, step?.since]),
    ).toEqual([
        ["Opening", 200],
        ["Opening", undefined],
        ["Checking", 100],
    ]);
});

test("the activity names the step under way and counts it from its oldest document", () => {
    const text = (...operations: Operation[]) =>
        preparationProgress(input({}, operations)).activity;
    expect(
        text(
            engaged("a", "checking", 300),
            engaged("c", "checking", 200),
            engaged("d", "checking", 400),
        ),
    ).toEqual({
        working: true,
        text: "Checking 3 documents against their text",
        since: 200,
    });
    expect(text(engaged("c", "checking")).text).toBe(
        "Checking a document against its text",
    );
    // A check outlasts the reads beside it, so it is the step to name.
    expect(text(engaged("c", "reading"), engaged("d", "checking")).text).toBe(
        "Checking a document against its text",
    );
    expect(text(engaged("c", "reading")).text).toBe("Reading a document");
    expect(text(engaged("a", "opening"), engaged("b", "opening")).text).toBe(
        "Opening 2 documents",
    );
    expect(
        text(operation({ status: "running", needId: "need-1", createdAt: 70 })),
    ).toEqual({
        working: true,
        text: "Searching for: Who sets the rules",
        since: 70,
    });
});

const suspended = (sourceId: string) =>
    operation({
        status: "waiting",
        documentStep: {
            sourceId,
            step: "checking",
        } as Operation["documentStep"],
    });

test("a check waiting for its provider keeps its place but nothing moves or counts", () => {
    const alone = preparationProgress(input({}, [suspended("c")]));
    expect(ids(alone).inProgress).toEqual(["b", "c"]);
    expect(alone.lanes.inProgress[1]?.step).toEqual({
        label: "Waiting to check",
        waiting: true,
    });
    expect(alone.activity).toEqual({
        working: false,
        text: "Waiting to check a document",
    });
    expect(
        preparationProgress(input({}, [suspended("c"), suspended("d")]))
            .activity.text,
    ).toBe("Waiting to check 2 documents");
    // Work that goes on beside it is what the bar names.
    expect(
        preparationProgress(
            input({}, [suspended("c"), engaged("d", "reading")]),
        ).activity,
    ).toEqual({ working: true, text: "Reading a document", since: 100 });
    expect(
        preparationProgress(
            input({}, [
                suspended("c"),
                operation({ status: "running", needId: "need-1" }),
            ]),
        ).activity.working,
    ).toBe(true);
});

test.each([
    ["checked then read", ["checking", "reading"]],
    ["read then checked", ["reading", "checking"]],
] as const)("a document %s at once is shown being checked", (_order, [
    first,
    second,
]) => {
    const view = preparationProgress(
        input({}, [
            engaged("c", first, first === "checking" ? 100 : 300),
            engaged("c", second, second === "checking" ? 100 : 300),
        ]),
    );
    expect(view.activity).toMatchObject({
        text: "Checking a document against its text",
        since: 100,
    });
    expect(view.lanes.inProgress.at(-1)?.step).toMatchObject({
        label: "Checking",
        since: 100,
    });
});

test("a step or search begun before a pause counts from the resume", () => {
    const resumed = (...operations: Operation[]) =>
        preparationProgress(
            input({
                sourcesWork: {
                    startedAt: 10,
                    pausedMs: 500,
                    resumedAt: 900,
                    operations,
                } as unknown as Input["sourcesWork"],
            }),
        );
    const check = resumed(engaged("c", "checking", 100));
    expect(check.activity.since).toBe(900);
    expect(check.lanes.inProgress.at(-1)?.step?.since).toBe(900);
    expect(
        resumed(operation({ status: "running", needId: "need-1" })).activity
            .since,
    ).toBe(900);
    expect(resumed(engaged("c", "checking", 950)).activity.since).toBe(950);
});

test("between two steps the activity counts from the last recorded moment, never across a pause", () => {
    const between = (fields: object) =>
        preparationProgress(
            input({
                sources: [source("a", "found")],
                sourcesWork: {
                    startedAt: 10,
                    pausedMs: 0,
                    operations: [
                        operation({ completedAt: 50 }),
                        operation({ completedAt: 40 }),
                    ],
                    ...fields,
                } as Input["sourcesWork"],
            }),
        ).activity;
    expect(between({})).toEqual({
        working: true,
        text: "Choosing the next step",
        since: 50,
    });
    expect(between({ resumedAt: 900 }).since).toBe(900);
    expect(between({ operations: [] }).since).toBe(10);
});

test.each([
    ["paused", "Research is paused."],
    ["waiting", "Waiting before its next step."],
    ["time_limit", "Used its time window"],
    ["interrupted", "Stopped before handing off"],
] as const)("%s preparation shows no document in progress and says why", (sourcesPhase, reason) => {
    const view = preparationProgress(
        input({ sourcesPhase }, [engaged("c", "checking")]),
    );
    expect(ids(view)).toEqual({
        found: ["a", "b"],
        inProgress: [],
        captured: ["c", "d"],
    });
    expect(view.activity.working).toBe(false);
    expect(view.activity.since).toBeUndefined();
    expect(view.activity.text).toContain(reason);
    // The bar already names the agent beside this text.
    expect(view.activity.text).not.toContain("Source researcher");
});

test("a requested stop says what is finishing", () => {
    expect(
        preparationProgress(input({}, [engaged("c", "checking")]), {
            settling: "pausing",
        }).activity,
    ).toMatchObject({ working: true, text: "Finishing the current step" });
    expect(
        preparationProgress(input({ sourcesPhase: "paused" }), {
            settling: "handingOff",
        }).activity.text,
    ).toBe("Handing off what's prepared");
});

test("a failed capture says it could not be read, and no recorded key reaches the analyst", () => {
    const view = preparationProgress(
        input({ sources: [source("a", "found", true)] }),
    );
    expect(view.lanes.found[0]?.note).toBe("Could not be read");

    const phases = ["collecting", "waiting", "paused", "time_limit"] as const;
    const texts = [
        ...phases,
        "interrupted" as const,
        "failed" as const,
    ].flatMap((sourcesPhase) =>
        [
            [],
            [engaged("c", "checking")],
            [engaged("a", "opening")],
            [suspended("c")],
            [operation({ status: "running", needId: "unknown_need" })],
        ].flatMap((operations) => {
            const { activity, lanes } = preparationProgress(
                input({ sourcesPhase }, operations),
            );
            return [
                activity.text,
                ...lanes.inProgress.map(({ step }) => step?.label),
            ];
        }),
    );
    expect(texts.length).toBeGreaterThan(30);
    for (const text of texts) expect(text).toMatch(/^[A-Z][^_]+$/);
});
