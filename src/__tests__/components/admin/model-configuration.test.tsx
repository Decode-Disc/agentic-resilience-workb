import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("convex/react", async () => {
    const { convexReactHarness } = await import(
        "@/__tests__/helpers/convex-react-harness"
    );
    return convexReactHarness.module;
});

import { convexReactHarness } from "@/__tests__/helpers/convex-react-harness";
import { AdminModels } from "@/components/admin/admin-models";
import { AdminResponseControl } from "@/components/admin/admin-response-control";
import { HISTORY_SUMMARY_WARNING_COPY } from "@/components/admin/history-summary-field";
import { MODEL_REFRESH_FAILURE_COPY } from "@/lib/workspace/use-refresh-model-profiles";

const priceQuote = {
    provider: "anthropic",
    approvalRequired: true,
    inputPrice: 0.1,
    outputPrice: 0.5,
    cacheReadPrice: 0.01,
    cacheWritePrice: 0.125,
    longRequestPrices: [
        {
            inputTokensAbove: 99999,
            inputPrice: 0.5,
            outputPrice: 2.5,
            cacheReadPrice: 0.05,
            cacheWritePrice: 0.625,
        },
    ],
    approval: { input: 0.625, output: 2.5 },
    offerCount: 1,
};

const availableModelsFixture = [
    { model: "example/model", name: "Example Model" },
    { model: "example/other", name: "Other Model" },
];
const availableModels = vi.fn(
    async (
        _args: FunctionArgs<typeof api.modelConfigurationActions.available>,
    ) => availableModelsFixture,
);
const quotePrices = vi.fn(
    async (_args: FunctionArgs<typeof api.modelConfigurationActions.quote>) =>
        priceQuote,
);
const prepare = vi.fn(
    async (
        _args: FunctionArgs<typeof api.modelConfigurationActions.prepare>,
    ): Promise<
        FunctionReturnType<typeof api.modelConfigurationActions.prepare>
    > => ({
        catalogId: "model-fixture" as Id<"modelCatalog">,
        revision: 1,
        ready: true,
    }),
);

beforeEach(() => {
    convexReactHarness.reset();
    availableModels.mockReset();
    availableModels.mockResolvedValue(availableModelsFixture);
    quotePrices.mockReset();
    quotePrices.mockResolvedValue(priceQuote);
    prepare.mockReset();
    prepare.mockResolvedValue({
        catalogId: "model-fixture" as Id<"modelCatalog">,
        revision: 1,
        ready: true,
    });
    convexReactHarness
        .action(api.modelConfigurationActions.available)
        .uses(availableModels);
    convexReactHarness
        .action(api.modelConfigurationActions.quote)
        .uses(quotePrices);
    convexReactHarness
        .mutation(api.modelConfiguration.setReasoningPreference)
        .uses(async () => ({ revision: 1 }));
    convexReactHarness
        .mutation(api.modelConfiguration.setResponseControl)
        .uses(async () => ({
            revision: 1,
            enabled: false,
            model: "typesafe/jev-1.14",
            contradictionThreshold: 0.95,
            supportThreshold: 0.7,
        }));
    convexReactHarness
        .action(api.modelConfigurationActions.initialize)
        .uses(async () => ({ ready: true }));
    convexReactHarness
        .mutation(api.modelConfiguration.updateAvailability)
        .uses(async () => ({ revision: 1 }));
    convexReactHarness
        .action(api.modelConfigurationActions.prepare)
        .uses(prepare);
    convexReactHarness
        .action(api.modelConfigurationActions.refreshProfiles)
        .uses(async () => ({ isDone: true, continueCursor: null }));
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [],
        assignments: [],
        agents: [],
    });
});

test("an administrator prepares a model in a dialog without choosing an upstream provider", async () => {
    render(<AdminModels />);
    await openAddDialog();
    await chooseModel("example/model");
    fireEvent.change(screen.getByLabelText("Display name"), {
        target: { value: "Example" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    await waitFor(() =>
        expect(quotePrices).toHaveBeenCalledWith({ model: "example/model" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add a model" });
    for (const text of [
        "Prices per million tokens",
        "$0.10",
        "$0.50",
        "$0.01",
        "$0.125",
        "Requests of 100,000 tokens or more",
        "Served only by Anthropic",
    ])
        expect(within(dialog).getAllByText(text).length).toBeGreaterThan(0);
    expect(prepare).not.toHaveBeenCalled();
    fireEvent.click(
        await screen.findByRole("button", { name: "Approve prices and save" }),
    );
    await waitFor(() =>
        expect(prepare).toHaveBeenCalledWith({
            model: "example/model",
            label: "Example",
            requestKey: expect.any(String),
            approvedPrices: { input: 0.625, output: 2.5 },
        }),
    );
    expect(screen.queryByLabelText("Provider ID")).toBeNull();
});

test("coherence thresholds and activation are saved together with the observed configuration version", async () => {
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [],
        assignments: [],
        agents: [],
        responseControl: {
            revision: 4,
            enabled: false,
            model: "typesafe/jev-1.14",
            contradictionThreshold: 0.95,
            supportThreshold: 0.7,
        },
    });
    const save = vi.fn(async () => ({
        revision: 5,
        enabled: true,
        model: "typesafe/jev-1.14",
        contradictionThreshold: 0.93,
        supportThreshold: 0.75,
    }));
    convexReactHarness
        .mutation(api.modelConfiguration.setResponseControl)
        .uses(save);
    render(<AdminResponseControl />);
    fireEvent.click(
        screen.getByRole("switch", {
            name: "Enable response coherence control",
        }),
    );
    fireEvent.change(screen.getByLabelText("Contradiction threshold"), {
        target: { value: "0.93" },
    });
    fireEvent.change(screen.getByLabelText("Support threshold"), {
        target: { value: "0.75" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
        expect(save).toHaveBeenCalledWith({
            expectedRevision: 4,
            enabled: true,
            model: "typesafe/jev-1.14",
            contradictionThreshold: 0.93,
            supportThreshold: 0.75,
        }),
    );
});

test("reasoning preferences expose the recommendation and retain explicit supported choices", async () => {
    const save = vi.fn(async () => ({ revision: 3 }));
    convexReactHarness
        .mutation(api.modelConfiguration.setReasoningPreference)
        .uses(save);
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [
            {
                _id: "reasoning-model",
                _creationTime: 1,
                currentRevisionId: "reasoning-revision",
                model: "example/model",
                label: "Test model",
                revision: 2,
                status: "ready",
                enabled: true,
                workbenchSelectable: true,
                compatible: true,
                reasoning: {
                    preference: "recommended",
                    recommended: "medium",
                    effective: "medium",
                    choices: ["none", "low", "medium", "high"],
                },
            },
        ],
        assignments: [],
        agents: [],
    });
    render(<AdminModels />);
    const select = screen.getByRole("combobox", {
        name: "Reasoning for Test model",
    });
    expect(select.textContent).toContain("Recommended");
    fireEvent.click(select);
    const option = await screen.findByRole("option", { name: "Low" });
    option.focus();
    fireEvent.keyDown(option, { key: "Enter" });
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(
        await screen.findByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
        expect(save).toHaveBeenCalledWith({
            catalogId: "reasoning-model",
            expectedRevision: 2,
            preference: "low",
            requestKey: expect.any(String),
        }),
    );
});

const staleModel = {
    _id: "stale-model",
    _creationTime: 1,
    currentRevisionId: "stale-revision",
    model: "example/model",
    label: "Stale model",
    revision: 3,
    status: "ready",
    enabled: true,
    workbenchSelectable: true,
    compatible: false,
    history: { summarizeAbove: null, maximum: null, longRequestsAbove: null },
    reasoning: {
        preference: "recommended",
        recommended: "medium",
        effective: "medium",
        choices: ["low", "medium", "high"],
    },
};

const summarizedModel = {
    ...staleModel,
    compatible: true,
    history: {
        summarizeAbove: 80000,
        maximum: 500000,
        longRequestsAbove: 99999,
    },
};

test("an administrator refreshes stale input profiles through every retained revision", async () => {
    const refresh = vi
        .fn()
        .mockResolvedValueOnce({ isDone: false, continueCursor: "page-2" })
        .mockResolvedValueOnce({ isDone: true, continueCursor: null });
    convexReactHarness
        .action(api.modelConfigurationActions.refreshProfiles)
        .uses(refresh);
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [staleModel],
        assignments: [],
        agents: [],
    });
    render(<AdminModels />);
    expect(screen.getByText("Needs update")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Update model" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(refresh).toHaveBeenNthCalledWith(1, {
        catalogId: "stale-model",
        cursor: null,
    });
    expect(refresh).toHaveBeenNthCalledWith(2, {
        catalogId: "stale-model",
        cursor: "page-2",
    });
    expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed profile refresh is reported without changing the model", async () => {
    convexReactHarness
        .action(api.modelConfigurationActions.refreshProfiles)
        .uses(async () => {
            throw new Error("model_profile_version_conflict");
        });
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [staleModel],
        assignments: [],
        agents: [],
    });
    render(<AdminModels />);
    fireEvent.click(screen.getByRole("button", { name: "Update model" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
        MODEL_REFRESH_FAILURE_COPY,
    );
});

test("a recorded automatic refresh failure shows actionable copy without the raw stored failure", async () => {
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [
            {
                ...staleModel,
                compatible: true,
                autoProfileRefreshFailure: "raw_failure_code_xyz",
            },
        ],
        assignments: [],
        agents: [],
    });
    render(<AdminModels />);
    expect(
        await screen.findByText((content) =>
            content.includes(
                "Automatic update failed. Use Update model to retry.",
            ),
        ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("raw_failure_code_xyz");
});

test("a compatible current revision keeps Updating visible until historical refresh finishes", async () => {
    let finish!: (value: {
        isDone: boolean;
        continueCursor: string | null;
    }) => void;
    const pending = new Promise<{
        isDone: boolean;
        continueCursor: string | null;
    }>((resolve) => {
        finish = resolve;
    });
    const refresh = vi
        .fn()
        .mockResolvedValueOnce({ isDone: false, continueCursor: "history" })
        .mockImplementationOnce(() => pending);
    convexReactHarness
        .action(api.modelConfigurationActions.refreshProfiles)
        .uses(refresh);
    const config = { models: [staleModel], assignments: [], agents: [] };
    convexReactHarness.query(api.modelConfiguration.list).returns(config);
    const view = render(<AdminModels />);
    fireEvent.click(screen.getByRole("button", { name: "Update model" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    convexReactHarness
        .query(api.modelConfiguration.list)
        .returns({ ...config, models: [{ ...staleModel, compatible: true }] });
    view.rerender(<AdminModels />);
    try {
        expect(
            screen
                .getByRole("button", { name: "Updating…" })
                .hasAttribute("disabled"),
        ).toBe(true);
    } finally {
        await act(async () => finish({ isDone: true, continueCursor: null }));
    }
    expect(screen.queryByRole("button", { name: "Updating…" })).toBeNull();
});

test("refreshing one model leaves another model available and tracks both completions independently", async () => {
    let finishFirst!: () => void;
    let finishSecond!: () => void;
    const first = new Promise<{ isDone: boolean; continueCursor: null }>(
        (resolve) => {
            finishFirst = () => resolve({ isDone: true, continueCursor: null });
        },
    );
    const second = new Promise<{ isDone: boolean; continueCursor: null }>(
        (resolve) => {
            finishSecond = () =>
                resolve({ isDone: true, continueCursor: null });
        },
    );
    convexReactHarness
        .action(api.modelConfigurationActions.refreshProfiles)
        .uses(({ catalogId }) =>
            catalogId === staleModel._id ? first : second,
        );
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [
            staleModel,
            { ...staleModel, _id: "other-model", label: "Other model" },
        ],
        assignments: [],
        agents: [],
    });
    render(<AdminModels />);
    const firstRow = screen.getByText(staleModel.label).closest("section");
    const secondRow = screen.getByText("Other model").closest("section");
    if (!firstRow || !secondRow) throw new Error("Missing model rows");
    fireEvent.click(
        within(firstRow).getByRole("button", { name: "Update model" }),
    );
    try {
        expect(
            within(secondRow)
                .getByRole("button", { name: "Update model" })
                .hasAttribute("disabled"),
        ).toBe(false);
        fireEvent.click(
            within(secondRow).getByRole("button", { name: "Update model" }),
        );
        await act(async () => finishFirst());
        expect(
            within(firstRow).queryByRole("button", { name: "Updating…" }),
        ).toBeNull();
        expect(
            within(secondRow)
                .getByRole("button", { name: "Updating…" })
                .hasAttribute("disabled"),
        ).toBe(true);
    } finally {
        await act(async () => {
            finishFirst();
            finishSecond();
        });
    }
    expect(screen.queryByRole("button", { name: "Updating…" })).toBeNull();
});

test("a failed historical refresh does not claim that the ready current model is unavailable", async () => {
    let fail!: (error: Error) => void;
    const pending = new Promise<{
        isDone: boolean;
        continueCursor: string | null;
    }>((_resolve, reject) => {
        fail = reject;
    });
    const refresh = vi
        .fn()
        .mockResolvedValueOnce({ isDone: false, continueCursor: "historical" })
        .mockImplementationOnce(() => pending);
    convexReactHarness
        .action(api.modelConfigurationActions.refreshProfiles)
        .uses(refresh);
    const config = { models: [staleModel], assignments: [], agents: [] };
    convexReactHarness.query(api.modelConfiguration.list).returns(config);
    const view = render(<AdminModels />);
    fireEvent.click(screen.getByRole("button", { name: "Update model" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    convexReactHarness
        .query(api.modelConfiguration.list)
        .returns({ ...config, models: [{ ...staleModel, compatible: true }] });
    view.rerender(<AdminModels />);
    await act(async () => fail(new Error("model_profile_version_conflict")));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/try again/i);
    expect(alert.textContent).not.toMatch(
        /stays unavailable|model_profile_version_conflict/,
    );
    expect(screen.getByText("Ready")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Updating…" })).toBeNull();
    refresh.mockResolvedValueOnce({ isDone: true, continueCursor: null });
    fireEvent.click(screen.getByRole("button", { name: "Update model" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(3));
    await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Updating…" })).toBeNull(),
    );
});

test("editing a model prepares the same catalogue entry at its observed revision", async () => {
    quotePrices.mockResolvedValueOnce({
        ...priceQuote,
        approvalRequired: false,
    });
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [{ ...staleModel, compatible: true }],
        assignments: [],
        agents: [],
    });
    render(<AdminModels />);
    expect(screen.getByText("Ready")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit configuration" }));
    await screen.findByRole("dialog", { name: "Edit Stale model" });
    expect(
        (screen.getByLabelText("OpenRouter model ID") as HTMLInputElement)
            .disabled,
    ).toBe(true);
    expect(availableModels).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
        expect(prepare).toHaveBeenCalledWith({
            model: "example/model",
            label: "Stale model",
            requestKey: expect.any(String),
            catalogId: "stale-model",
            expectedRevision: 3,
        }),
    );
    expect(quotePrices).toHaveBeenCalledWith({ model: "example/model" });
});

test("row changes wait for Save changes and Cancel discards them", async () => {
    const update = vi.fn(async () => ({ revision: 4 }));
    convexReactHarness
        .mutation(api.modelConfiguration.updateAvailability)
        .uses(update);
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [{ ...staleModel, compatible: true }],
        assignments: [],
        agents: [],
    });
    render(<AdminModels />);
    const availability = screen.getByRole("combobox", {
        name: "Availability of Stale model",
    });
    expect(availability.textContent).toContain("Agents and chat menu");
    const choose = async (label: string) => {
        fireEvent.click(availability);
        const option = await screen.findByRole("option", { name: label });
        option.focus();
        fireEvent.keyDown(option, { key: "Enter" });
    };
    await choose("Agents only");
    expect(update).not.toHaveBeenCalled();
    expect(await screen.findByText("Edited")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Edited")).toBeNull();
    expect(availability.textContent).toContain("Agents and chat menu");
    await choose("Off");
    fireEvent.click(
        await screen.findByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
        expect(update).toHaveBeenCalledWith({
            catalogId: "stale-model",
            expectedRevision: 3,
            enabled: false,
            workbenchSelectable: false,
            requestKey: expect.any(String),
        }),
    );
});

async function openAddDialog() {
    fireEvent.click(screen.getByRole("button", { name: "Add a model" }));
    await screen.findByRole("dialog", { name: "Add a model" });
}

async function chooseModel(model: string) {
    await waitFor(() =>
        expect(
            screen.getByRole("combobox", { name: "OpenRouter model" }),
        ).not.toHaveProperty("disabled", true),
    );
    const trigger = screen.getByRole("combobox", {
        name: "OpenRouter model",
    });
    if (trigger.getAttribute("aria-expanded") !== "true")
        fireEvent.click(trigger);
    const option = await screen.findByRole("option", {
        name: new RegExp(model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    });
    option.focus();
    fireEvent.keyDown(option, { key: "Enter" });
}

async function fillAddDialog() {
    await openAddDialog();
    await chooseModel("example/model");
    fireEvent.change(screen.getByLabelText("Display name"), {
        target: { value: "Example" },
    });
}

test("changing the model discards the prices already shown", async () => {
    render(<AdminModels />);
    await fillAddDialog();
    fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    await screen.findByText("$0.10");
    await chooseModel("example/other");
    expect(screen.queryByText("Prices per million tokens")).toBeNull();
    expect(
        screen.queryByRole("button", { name: "Approve prices and save" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Check prices" })).toBeTruthy();
    quotePrices.mockResolvedValueOnce({
        ...priceQuote,
        cacheReadPrice: 0.0028,
    });
    fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    expect(await screen.findByText("$0.0028")).toBeTruthy();
    expect(quotePrices).toHaveBeenLastCalledWith({ model: "example/other" });
    fireEvent.change(screen.getByLabelText("Display name"), {
        target: { value: "Example renamed" },
    });
    expect(screen.getByText("$0.0028")).toBeTruthy();
    expect(
        screen.getByRole("button", { name: "Approve prices and save" }),
    ).toBeTruthy();
    fireEvent.click(
        screen.getByRole("button", { name: "Approve prices and save" }),
    );
    await waitFor(() =>
        expect(prepare).toHaveBeenCalledWith({
            model: "example/other",
            label: "Example renamed",
            requestKey: expect.any(String),
            approvedPrices: { input: 0.625, output: 2.5 },
        }),
    );
});

test("an edit whose price increased asks for a new approval before changing anything", async () => {
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [{ ...staleModel, compatible: true }],
        assignments: [],
        agents: [],
    });
    render(<AdminModels />);
    fireEvent.click(screen.getByRole("button", { name: "Edit configuration" }));
    await screen.findByRole("dialog", { name: "Edit Stale model" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Prices per million tokens");
    expect(prepare).not.toHaveBeenCalled();
    fireEvent.click(
        screen.getByRole("button", { name: "Approve prices and save" }),
    );
    await waitFor(() =>
        expect(prepare).toHaveBeenCalledWith({
            model: "example/model",
            label: "Stale model",
            requestKey: expect.any(String),
            catalogId: "stale-model",
            expectedRevision: 3,
            approvedPrices: { input: 0.625, output: 2.5 },
        }),
    );
});

test.each([
    { mode: "adding" as const, failure: "price_approval_required" as const },
    { mode: "editing" as const, failure: "price_approval_required" as const },
    { mode: "adding" as const, failure: "model_not_compatible" as const },
])("a refused save carries the returned catalogue entry into the next attempt (%s, %s)", async ({
    mode,
    failure,
}) => {
    const secondApproval = { input: 0.75, output: 3 };
    prepare
        .mockResolvedValueOnce({
            catalogId: "model-fixture" as Id<"modelCatalog">,
            revision: 3,
            ready: false,
            failure,
        })
        .mockResolvedValueOnce({
            catalogId: "model-fixture" as Id<"modelCatalog">,
            revision: 4,
            ready: true,
        });
    if (failure === "price_approval_required")
        quotePrices.mockResolvedValueOnce(priceQuote).mockResolvedValueOnce({
            ...priceQuote,
            inputPrice: 0.75,
            outputPrice: 3,
            approval: secondApproval,
        });
    if (mode === "editing") {
        convexReactHarness.query(api.modelConfiguration.list).returns({
            models: [{ ...staleModel, compatible: true }],
            assignments: [],
            agents: [],
        });
    }
    render(<AdminModels />);
    if (mode === "adding") {
        await fillAddDialog();
        fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    } else {
        fireEvent.click(
            screen.getByRole("button", { name: "Edit configuration" }),
        );
        await screen.findByRole("dialog", { name: "Edit Stale model" });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
    }
    fireEvent.click(
        await screen.findByRole("button", {
            name: "Approve prices and save",
        }),
    );
    expect(
        await screen.findByText(
            failure === "price_approval_required"
                ? "The prices changed since you checked them. Review the new prices before saving."
                : "The model did not pass its check. It must support tools and publish its prices.",
        ),
    ).toBeTruthy();
    if (failure === "price_approval_required") {
        expect(quotePrices).toHaveBeenCalledTimes(2);
        expect(screen.getByText("$0.75")).toBeTruthy();
    }
    fireEvent.click(
        screen.getByRole("button", { name: "Approve prices and save" }),
    );
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    expect(prepare).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
            catalogId: "model-fixture",
            expectedRevision: 3,
            approvedPrices:
                failure === "price_approval_required"
                    ? secondApproval
                    : { input: 0.625, output: 2.5 },
            requestKey: expect.any(String),
        }),
    );
    expect(prepare.mock.calls[1]?.[0].requestKey).not.toBe(
        prepare.mock.calls[0]?.[0].requestKey,
    );
});

test("a failed quote explains that prices could not be read", async () => {
    quotePrices.mockRejectedValueOnce(new Error("configuration_unavailable"));
    render(<AdminModels />);
    await fillAddDialog();
    fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    expect(
        await screen.findByText(
            "The prices could not be read from OpenRouter. Try again.",
        ),
    ).toBeTruthy();
    expect(prepare).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Check prices" })).toBeTruthy();
});

test("keyboard users keep their place while prices are being read", async () => {
    let finish!: (value: typeof priceQuote) => void;
    quotePrices.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                finish = resolve;
            }),
    );
    render(<AdminModels />);
    await fillAddDialog();
    const check = screen.getByRole("button", { name: "Check prices" });
    fireEvent.click(check);
    await waitFor(() => expect(quotePrices).toHaveBeenCalledOnce());
    // A natively disabled control drops keyboard focus in browsers.
    for (const control of [check, screen.getByLabelText("Display name")])
        expect(control).not.toHaveProperty("disabled", true);
    expect(
        screen.getByRole("combobox", { name: "OpenRouter model" }),
    ).toHaveProperty("disabled", true);
    fireEvent.click(check);
    expect(quotePrices).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await act(async () => finish(priceQuote));
    expect(screen.getByText("Prices per million tokens")).toBeTruthy();
    expect(
        screen.getByRole("button", { name: "Approve prices and save" }),
    ).toBeTruthy();
});

test("changing the model after a refusal clears the refused catalogue entry and revision", async () => {
    prepare
        .mockResolvedValueOnce({
            catalogId: "model-fixture" as Id<"modelCatalog">,
            revision: 3,
            ready: false,
            failure: "model_not_compatible",
        })
        .mockResolvedValueOnce({
            catalogId: "model-fixture" as Id<"modelCatalog">,
            revision: 4,
            ready: true,
        });
    render(<AdminModels />);
    await fillAddDialog();
    fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    fireEvent.click(
        await screen.findByRole("button", { name: "Approve prices and save" }),
    );
    expect(
        await screen.findByText(
            "The model did not pass its check. It must support tools and publish its prices.",
        ),
    ).toBeTruthy();
    await chooseModel("example/other");
    fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    await screen.findByText("Prices per million tokens");
    fireEvent.click(
        screen.getByRole("button", { name: "Approve prices and save" }),
    );
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    expect(prepare.mock.calls[1]?.[0]).toMatchObject({
        model: "example/other",
        approvedPrices: { input: 0.625, output: 2.5 },
    });
    expect(prepare.mock.calls[1]?.[0]).not.toHaveProperty("catalogId");
    expect(prepare.mock.calls[1]?.[0]).not.toHaveProperty("expectedRevision");
});

test("choosing a model fills the display name, replacing a prefilled name but never a typed name", async () => {
    render(<AdminModels />);
    await openAddDialog();
    expect(
        screen
            .getByRole("button", { name: "Check prices" })
            .getAttribute("aria-disabled"),
    ).toBe("true");
    await chooseModel("example/model");
    await chooseModel("example/other");
    expect(
        (screen.getByLabelText("Display name") as HTMLInputElement).value,
    ).toBe("Other Model");
    fireEvent.change(screen.getByLabelText("Display name"), {
        target: { value: "My own name" },
    });
    await chooseModel("example/model");
    expect(
        (screen.getByLabelText("Display name") as HTMLInputElement).value,
    ).toBe("My own name");
});

test("a model already in the catalogue is not offered", async () => {
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [{ ...staleModel, model: "example/model" }],
        assignments: [],
        agents: [],
    });
    render(<AdminModels />);
    await openAddDialog();
    fireEvent.click(
        await screen.findByRole("combobox", { name: "OpenRouter model" }),
    );
    expect(
        await screen.findByRole("option", { name: /example\/other/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("option", { name: /example\/model/ })).toBeNull();
});

test("the chosen model stays selected once a refused save has added it to the catalogue", async () => {
    prepare.mockImplementationOnce(async () => {
        convexReactHarness.query(api.modelConfiguration.list).returns({
            models: [{ ...staleModel, model: "example/model" }],
            assignments: [],
            agents: [],
        });
        return {
            catalogId: "model-fixture" as Id<"modelCatalog">,
            revision: 1,
            ready: false,
            failure: "model_not_compatible",
        };
    });
    render(<AdminModels />);
    await fillAddDialog();
    fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    fireEvent.click(
        await screen.findByRole("button", { name: "Approve prices and save" }),
    );
    await screen.findByText(/did not pass its check/);
    expect(
        screen.getByRole("combobox", { name: "OpenRouter model" }).textContent,
    ).toContain("Example Model");
});

test("a failed model list shows its text and Try again lists the models", async () => {
    availableModels.mockRejectedValueOnce(new Error("catalog_unavailable"));
    render(<AdminModels />);
    await openAddDialog();
    expect((await screen.findByRole("alert")).textContent).toBe(
        "The models could not be read from OpenRouter.",
    );
    expect(
        screen
            .getByRole("button", { name: "Check prices" })
            .getAttribute("aria-disabled"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Display name"));
    await chooseModel("example/model");
    expect(
        (screen.getByLabelText("Display name") as HTMLInputElement).value,
    ).toBe("Example Model");
});

test("a missing OpenRouter key shows its own text", async () => {
    availableModels.mockRejectedValueOnce(
        new ConvexError({ code: "missing_configuration" }),
    );
    render(<AdminModels />);
    await openAddDialog();
    expect((await screen.findByRole("alert")).textContent).toBe(
        "Add the OpenRouter key to the server settings to list models.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("the approved highest price and offer count are shown and sent to the save", async () => {
    quotePrices.mockResolvedValue({
        ...priceQuote,
        approval: { input: 1.25, output: 4 },
        offerCount: 3,
    });
    render(<AdminModels />);
    await openAddDialog();
    await chooseModel("example/model");
    fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a model" });
    expect(
        within(dialog).getByText(
            "You approve up to $1.25 input and $4.00 output, the highest prices among the 3 provider offers your rules allow.",
        ),
    ).toBeTruthy();
    expect(
        within(dialog).getByText("Cache and long requests are included."),
    ).toBeTruthy();
    fireEvent.click(
        await screen.findByRole("button", { name: "Approve prices and save" }),
    );
    await waitFor(() =>
        expect(prepare).toHaveBeenCalledWith({
            model: "example/model",
            label: "Example Model",
            requestKey: expect.any(String),
            approvedPrices: { input: 1.25, output: 4 },
        }),
    );
});

test("a late answer from a closed opening does not change the next dialog", async () => {
    let finishFirst!: (models: typeof availableModelsFixture) => void;
    availableModels.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                finishFirst = resolve;
            }),
    );
    render(<AdminModels />);
    await openAddDialog();
    await waitFor(() => expect(availableModels).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await openAddDialog();
    await chooseModel("example/model");
    await waitFor(() => expect(availableModels).toHaveBeenCalledTimes(2));
    await act(async () =>
        finishFirst([{ model: "example/late", name: "Late Model" }]),
    );
    fireEvent.click(
        await screen.findByRole("combobox", { name: "OpenRouter model" }),
    );
    expect(screen.queryByRole("option", { name: /example\/late/ })).toBeNull();
    expect(screen.getByRole("option", { name: /example\/other/ })).toBeTruthy();
});

test("a chosen history summarization size is sent and keeps the shown prices", async () => {
    render(<AdminModels />);
    await fillAddDialog();
    fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    await screen.findByText("Prices per million tokens");
    fireEvent.change(screen.getByLabelText("Summarize history above"), {
        target: { value: "80000" },
    });
    expect(screen.getByText("Prices per million tokens")).toBeTruthy();
    fireEvent.click(
        screen.getByRole("button", { name: "Approve prices and save" }),
    );
    await waitFor(() =>
        expect(prepare).toHaveBeenCalledWith({
            model: "example/model",
            label: "Example",
            requestKey: expect.any(String),
            approvedPrices: { input: 0.625, output: 2.5 },
            summarizeHistoryAbove: 80000,
        }),
    );
});

function openEditDialog(model: typeof summarizedModel) {
    convexReactHarness.query(api.modelConfiguration.list).returns({
        models: [model],
        assignments: [],
        agents: [],
    });
    render(<AdminModels />);
    fireEvent.click(screen.getByRole("button", { name: "Edit configuration" }));
    return screen.findByRole("dialog", { name: "Edit Stale model" });
}

test("emptying a saved history summarization size sends null", async () => {
    quotePrices.mockResolvedValueOnce({
        ...priceQuote,
        approvalRequired: false,
    });
    await openEditDialog(summarizedModel);
    const field = screen.getByLabelText(
        "Summarize history above",
    ) as HTMLInputElement;
    expect(field.value).toBe("80000");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
        expect(prepare).toHaveBeenCalledWith({
            model: "example/model",
            label: "Stale model",
            requestKey: expect.any(String),
            catalogId: "stale-model",
            expectedRevision: 3,
            summarizeHistoryAbove: null,
        }),
    );
});

test("an unchanged history summarization size sends nothing", async () => {
    quotePrices.mockResolvedValueOnce({
        ...priceQuote,
        approvalRequired: false,
    });
    await openEditDialog(summarizedModel);
    expect(
        (screen.getByLabelText("Summarize history above") as HTMLInputElement)
            .value,
    ).toBe("80000");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    expect(prepare.mock.calls[0]?.[0]).not.toHaveProperty(
        "summarizeHistoryAbove",
    );
});

test.each([
    "63000",
    "8e",
])("the history size %s is refused next to the field before any request", async (size) => {
    render(<AdminModels />);
    await fillAddDialog();
    const field = screen.getByLabelText("Summarize history above");
    fireEvent.change(field, { target: { value: size } });
    fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    const message = await screen.findByText(
        "Enter a whole number of at least 64,000, or leave empty.",
    );
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(message.id).toBeTruthy();
    expect(field.getAttribute("aria-describedby")).toContain(message.id);
    expect(quotePrices).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
});

test("choosing a history size warns about its effects and no size is suggested", async () => {
    render(<AdminModels />);
    await fillAddDialog();
    fireEvent.click(screen.getByRole("button", { name: "Check prices" }));
    expect(
        await screen.findByText("Prices rise from 100,000 tokens."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
    const field = screen.getByLabelText("Summarize history above");
    expect(screen.queryByText(HISTORY_SUMMARY_WARNING_COPY)).toBeNull();
    fireEvent.change(field, { target: { value: "80000" } });
    const warning = screen.getByText(HISTORY_SUMMARY_WARNING_COPY);
    expect(field.getAttribute("aria-describedby")?.split(" ")).toContain(
        warning.id,
    );
});
