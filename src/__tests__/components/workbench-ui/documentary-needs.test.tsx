import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DocumentaryNeeds } from "@/components/workbench-ui/documentary-needs";

const longNeed =
    "Where does the Now Platform sit in the enterprise workflow chain, which processes run through its orchestration layer, and what does it control, observe or gate in those flows?";

const clippedLabels = new Set<string>();
let resizeCallbacks: Array<() => void> = [];

class TestResizeObserver {
    constructor(private readonly callback: () => void) {
        resizeCallbacks.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {
        resizeCallbacks = resizeCallbacks.filter((cb) => cb !== this.callback);
    }
}

function measureWidth() {
    act(() => {
        for (const callback of resizeCallbacks) callback();
    });
}

beforeEach(() => {
    clippedLabels.clear();
    resizeCallbacks = [];
    clippedLabels.add(longNeed);
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
        function (this: HTMLElement) {
            return clippedLabels.has(this.textContent ?? "") ? 40 : 20;
        },
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(20);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function renderNeeds() {
    const onOpenSource = vi.fn();
    render(
        <DocumentaryNeeds
            questions={[{ id: "q1", label: "Q1", question: "Position" }]}
            onOpenSource={onOpenSource}
            needs={[
                {
                    id: "workflow",
                    label: longNeed,
                    questions: ["q1"],
                    outcome: "unperformed",
                    documents: 2,
                    contributions: 5,
                    sources: [
                        {
                            id: "annual",
                            title: "10-K · 2026-01-29",
                            meta: "4 contributions",
                            reading: "partial",
                        },
                        {
                            id: "register",
                            title: "Salesforce is taking on ServiceNow in ITSM",
                            meta: "1 contribution",
                            reading: "full",
                        },
                    ],
                },
            ]}
        />,
    );
    return { onOpenSource };
}

test("a long need and its documents each open from an explicit control", () => {
    const { onOpenSource } = renderNeeds();
    // The need text itself is not a hidden trigger.
    expect(screen.queryByRole("button", { name: longNeed })).toBeNull();
    const more = screen.getByRole("button", { name: "Show full need" });
    fireEvent.click(more);
    expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();

    // The narrow-layout copy of the outcome is hidden by CSS, which jsdom does not apply.
    const [documents] = screen.getAllByRole("button", { name: /^2 documents/ });
    if (!documents) throw new Error("Documents control missing");
    expect(documents.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(documents);
    expect(documents.getAttribute("aria-expanded")).toBe("true");
    // The other copy of the same outcome opens nothing: one window, named by its need.
    const list = within(screen.getByRole("dialog", { name: longNeed }));
    // Only a capture that is not complete says so.
    expect(
        list.getByRole("button", { name: /10-K · 2026-01-29.*Excerpt only/ }),
    ).toBeTruthy();
    const complete = list.getByRole("button", {
        name: /Salesforce is taking on ServiceNow in ITSM/,
    });
    expect(complete.textContent).not.toContain("Complete capture");
    fireEvent.click(complete);
    expect(onOpenSource).toHaveBeenCalledWith("register", "workflow");
});

test("Escape closes a need's documents and returns to their control", async () => {
    renderNeeds();
    const [documents] = screen.getAllByRole("button", { name: /^2 documents/ });
    if (!documents) throw new Error("Documents control missing");
    documents.focus();
    fireEvent.click(documents);
    fireEvent.keyDown(screen.getByRole("dialog", { name: longNeed }), {
        key: "Escape",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(documents));
});

test("each need opens its own documents and leaves the others closed", async () => {
    const need = (id: string, label: string) => ({
        id,
        label,
        questions: ["q1"],
        outcome: "prepared" as const,
        documents: 1,
        sources: [
            {
                id: `${id}-document`,
                title: `Document of ${label}`,
                meta: "1 contribution",
                reading: "full" as const,
            },
        ],
    });
    render(
        <DocumentaryNeeds
            questions={[{ id: "q1", label: "Q1", question: "Position" }]}
            onOpenSource={vi.fn()}
            needs={[need("a", "Pricing terms"), need("b", "Partner rules")]}
        />,
    );
    const row = (name: RegExp) =>
        within(screen.getByRole("row", { name })).getAllByRole("button", {
            name: /^1 document/,
        })[0] as HTMLElement;
    fireEvent.click(row(/Partner rules/));
    const opened = await screen.findByRole("dialog");
    expect(within(opened).getByText("Document of Partner rules")).toBeTruthy();
    expect(within(opened).queryByText("Document of Pricing terms")).toBeNull();
    expect(row(/Partner rules/).getAttribute("aria-expanded")).toBe("true");
    expect(row(/Pricing terms/).getAttribute("aria-expanded")).toBe("false");
});

test("a prepared need with unperformed notes says so in its mark without a second badge", () => {
    const question = { id: "q1", label: "Q1", question: "Position" };
    const need = {
        id: "insurer",
        label: "How far insurers depend on platform-run steps",
        questions: ["q1"],
        outcome: "prepared" as const,
        documents: 2,
    };
    render(
        <DocumentaryNeeds
            questions={[question]}
            needs={[
                {
                    ...need,
                    stillMissing: {
                        statement:
                            "Only the company's own filings describe these steps; no insurer or independent source was found.",
                    },
                    incomplete: true,
                    sources: [
                        {
                            id: "annual",
                            title: "10-K · 2026-01-29",
                            meta: "2 contributions",
                            reading: "partial",
                        },
                    ],
                },
                {
                    ...need,
                    id: "stopped",
                    outcome: "unperformed" as const,
                    incomplete: false,
                },
            ]}
        />,
    );
    // A prepared need can state a gap and still have left research unfinished.
    expect(screen.queryByText("Gap")).toBeNull();
    expect(screen.queryByText("Incomplete")).toBeNull();
    expect(screen.getAllByText("Unperformed").length).toBeGreaterThan(0);
    expect(
        screen.getByRole("button", {
            name: "Still missing: How far insurers depend on platform-run steps",
        }),
    ).toBeTruthy();
    expect(
        screen.getAllByRole("button", {
            name: "Serves Q1: Prepared material · gap stated · research not finished · 2 documents",
        }).length,
    ).toBeGreaterThan(0);
});

test("a prepared need with a stated gap has a still-missing window while a search with nothing usable keeps its outcome badge", () => {
    const question = { id: "q1", label: "Q1", question: "Position" };
    const need = {
        id: "insurer",
        label: "How far insurers depend on platform-run steps",
        questions: ["q1"],
        outcome: "prepared" as const,
        documents: 3,
    };
    const { unmount } = render(
        <DocumentaryNeeds
            questions={[question]}
            needs={[
                {
                    ...need,
                    stillMissing: {
                        statement: "Only the issuer's own statements.",
                    },
                },
                {
                    ...need,
                    id: "empty",
                    label: "Switching terms between platforms",
                    outcome: "gap" as const,
                    documents: 0,
                    stillMissing: { statement: "Nothing public was found." },
                },
            ]}
        />,
    );
    expect(screen.queryByText("Gap")).toBeNull();
    expect(screen.getAllByText("Nothing usable").length).toBeGreaterThan(0);
    expect(
        screen.getByRole("button", {
            name: "Still missing: How far insurers depend on platform-run steps",
        }),
    ).toBeTruthy();
    expect(
        screen.getByRole("button", {
            name: "Still missing: Switching terms between platforms",
        }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Q1: Position" }));
    expect(
        screen.getByText(
            "2 documentary needs · 1 prepared · 1 with nothing usable",
        ),
    ).toBeTruthy();
    expect(
        screen.getAllByRole("button", {
            name: "Serves Q1: Prepared material · gap stated · 3 documents",
        }).length,
    ).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(
        /none_identified|unperformed/,
    );
    unmount();
    render(<DocumentaryNeeds questions={[question]} needs={[need]} />);
    expect(screen.queryByText("Gap")).toBeNull();
    expect(
        screen.queryByRole("button", { name: /^Still missing:/ }),
    ).toBeNull();
    expect(
        screen.getAllByRole("button", {
            name: "Serves Q1: Prepared material · 3 documents",
        }).length,
    ).toBeGreaterThan(0);
});

test("an earlier gap keeps its whole paragraph, closed until its button is opened", async () => {
    const label = "How far insurers depend on platform-run steps";
    const text =
        "Only the company's own filings describe these steps; no insurer or independent source was found.";
    render(
        <DocumentaryNeeds
            questions={[{ id: "q1", label: "Q1", question: "Position" }]}
            needs={[
                {
                    id: "dependence",
                    label,
                    questions: ["q1"],
                    outcome: "prepared",
                    documents: 3,
                    stillMissing: { statement: text },
                },
            ]}
        />,
    );
    expect(screen.queryByText(text)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    const button = screen.getByRole("button", {
        name: `Still missing: ${label}`,
    });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", {
        name: `Still missing: ${label}`,
    });
    expect(within(dialog).getByText(text)).toBeTruthy();
    expect(within(dialog).queryByRole("listitem")).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("true");
});

test("missing points are counted on the button and listed with what the material shows instead", async () => {
    const need = {
        questions: ["q1"],
        outcome: "prepared" as const,
        documents: 3,
    };
    render(
        <DocumentaryNeeds
            questions={[{ id: "q1", label: "Q1", question: "Position" }]}
            needs={[
                {
                    ...need,
                    id: "access",
                    label: "Access to claims data",
                    stillMissing: {
                        points: [
                            {
                                missing: "An independent account.",
                                detail: "Only the issuer describes access.",
                            },
                            { missing: "Contract terms.", detail: null },
                        ],
                    },
                },
                {
                    ...need,
                    id: "pricing",
                    label: "Pricing terms",
                    stillMissing: {
                        points: [{ missing: "A price list.", detail: null }],
                    },
                },
            ]}
        />,
    );
    expect(
        screen.getByRole("button", {
            name: "1 point still missing: Pricing terms",
        }).textContent,
    ).toBe("1 point still missing");
    const button = screen.getByRole("button", {
        name: "2 points still missing: Access to claims data",
    });
    expect(button.textContent).toBe("2 points still missing");
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", {
        name: "2 points still missing: Access to claims data",
    });
    expect(
        within(dialog)
            .getAllByRole("listitem")
            .map((item) => item.textContent),
    ).toEqual([
        "An independent account. Only the issuer describes access.",
        "Contract terms.",
    ]);
    expect(
        within(dialog).getByText(
            "Noted during preparation. Other gaps may remain.",
        ),
    ).toBeTruthy();
});

test("each need's still-missing window names and shows only its own text", async () => {
    const first = "Pricing terms between platforms";
    const second = "Third-party access to claims data";
    const firstText = "No published schedule states the pricing terms.";
    const secondText = "No independent source documents data access.";
    render(
        <DocumentaryNeeds
            questions={[{ id: "q1", label: "Q1", question: "Position" }]}
            needs={[
                {
                    id: "pricing",
                    label: first,
                    questions: ["q1"],
                    outcome: "gap",
                    stillMissing: { statement: firstText },
                },
                {
                    id: "access",
                    label: second,
                    questions: ["q1"],
                    outcome: "prepared",
                    documents: 2,
                    stillMissing: { statement: secondText },
                },
            ]}
        />,
    );
    const firstButton = screen.getByRole("button", {
        name: `Still missing: ${first}`,
    });
    const secondButton = screen.getByRole("button", {
        name: `Still missing: ${second}`,
    });
    fireEvent.click(secondButton);
    const dialog = await screen.findByRole("dialog", {
        name: `Still missing: ${second}`,
    });
    expect(within(dialog).getByText(secondText)).toBeTruthy();
    expect(firstButton.getAttribute("aria-expanded")).toBe("false");
    expect(secondButton.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.textContent).not.toContain(firstText);
});

test("still-missing buttons appear for every outcome without removing other outcome badges, counts or flags", () => {
    const question = { id: "q1", label: "Q1", question: "Position" };
    render(
        <DocumentaryNeeds
            questions={[question]}
            needs={[
                {
                    id: "prepared",
                    label: "Insurer dependence",
                    questions: ["q1"],
                    outcome: "prepared",
                    documents: 3,
                    flag: "1 contradicted",
                    stillMissing: { statement: "No insurer source was found." },
                    sources: [
                        {
                            id: "annual",
                            title: "10-K · 2026-01-29",
                            meta: "3 contributions",
                            reading: "full",
                        },
                    ],
                },
                {
                    id: "gap",
                    label: "Switching terms",
                    questions: ["q1"],
                    outcome: "gap",
                    stillMissing: {
                        statement: "No public document states these terms.",
                    },
                },
                {
                    id: "unperformed",
                    label: "Patent coverage",
                    questions: ["q1"],
                    outcome: "unperformed",
                    stillMissing: {
                        statement: "The register was unreachable.",
                    },
                },
            ]}
        />,
    );
    expect(screen.queryByText("Gap")).toBeNull();
    expect(screen.getAllByText("Nothing usable").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Unperformed").length).toBeGreaterThan(0);
    expect(
        screen.getAllByRole("button", { name: /^3 documents/ })[0],
    ).toBeTruthy();
    expect(screen.getAllByText("1 contradicted").length).toBeGreaterThan(0);
    expect(
        screen.getByRole("button", {
            name: "Still missing: Insurer dependence",
        }),
    ).toBeTruthy();
    expect(
        screen.getByRole("button", { name: "Still missing: Switching terms" }),
    ).toBeTruthy();
    expect(
        screen.getByRole("button", { name: "Still missing: Patent coverage" }),
    ).toBeTruthy();
});

test("work not carried out stays visible as detail beside its still-missing window", () => {
    const label = "Platform plans beyond the investor-day deck";
    const detail =
        "Reading stopped at slide 40; absence beyond it is not established.";
    const text = "No plan beyond slide 40 is publicly documented.";
    render(
        <DocumentaryNeeds
            questions={[{ id: "q1", label: "Q1", question: "Position" }]}
            needs={[
                {
                    id: "deck",
                    label,
                    questions: ["q1"],
                    outcome: "prepared",
                    documents: 1,
                    detail,
                    stillMissing: { statement: text },
                },
            ]}
        />,
    );
    expect(screen.getByText(detail)).toBeTruthy();
    expect(screen.queryByText(text)).toBeNull();
    fireEvent.click(
        screen.getByRole("button", { name: `Still missing: ${label}` }),
    );
    expect(screen.getByText(detail)).toBeTruthy();
    expect(screen.getByText(text)).toBeTruthy();
});

test("Show full need follows measured overflow rather than label length and survives expansion", () => {
    const short = "Pricing terms";
    render(
        <DocumentaryNeeds
            questions={[{ id: "q1", label: "Q1", question: "Position" }]}
            needs={[
                {
                    id: "short",
                    label: short,
                    questions: ["q1"],
                    outcome: "prepared",
                    documents: 1,
                },
                {
                    id: "long",
                    label: longNeed,
                    questions: ["q1"],
                    outcome: "prepared",
                    documents: 1,
                },
            ]}
        />,
    );
    expect(
        screen.getAllByRole("button", { name: "Show full need" }).length,
    ).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Show full need" }));
    expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();
    expect(screen.getByText(longNeed)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(
        screen.getAllByRole("button", { name: "Show full need" }).length,
    ).toBe(1);

    clippedLabels.delete(longNeed);
    measureWidth();
    expect(screen.queryByRole("button", { name: "Show full need" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();
    expect(screen.getByText(short)).toBeTruthy();

    clippedLabels.add(longNeed);
    measureWidth();
    expect(
        screen.getAllByRole("button", { name: "Show full need" }).length,
    ).toBe(1);
});

test("Escape in a still-missing window closes it and keeps the selected question lens", async () => {
    const label = "Insurer dependence";
    render(
        <DocumentaryNeeds
            questions={[{ id: "q1", label: "Q1", question: "Position" }]}
            needs={[
                {
                    id: "dependence",
                    label,
                    questions: ["q1"],
                    outcome: "gap",
                    stillMissing: { statement: "No insurer source was found." },
                },
            ]}
        />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Q1: Position" }));
    const button = screen.getByRole("button", {
        name: `Still missing: ${label}`,
    });
    button.focus();
    fireEvent.click(button);
    fireEvent.keyDown(
        screen.getByRole("dialog", { name: `Still missing: ${label}` }),
        {
            key: "Escape",
        },
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(
        screen.queryByText("Select a question to see the needs it relies on."),
    ).toBeNull();
    expect(
        screen.getByText("1 documentary need · 1 with nothing usable"),
    ).toBeTruthy();
});
