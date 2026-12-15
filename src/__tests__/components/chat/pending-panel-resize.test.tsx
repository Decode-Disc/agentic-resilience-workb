import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConversationPendingPanel } from "@/components/chat/workbench-conversation";

const NATURAL_HEIGHT = 200;
const LAYOUT_CEILING = 300;

// jsdom has no layout: the body reports the size its stylesheet would give it, its natural height until the
// analyst resizes it, and never more than the space the surrounding dock leaves.
beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
        function (this: HTMLElement) {
            if (this.dataset.slot !== "conversation-pending-body") return 0;
            const size = Number.parseFloat(
                this.style.getPropertyValue("--pending-body-size"),
            );
            return Number.isNaN(size)
                ? NATURAL_HEIGHT
                : Math.min(size, LAYOUT_CEILING);
        },
    );
});
afterEach(() => vi.restoreAllMocks());

function renderPanel() {
    return render(
        <ConversationPendingPanel
            title="Proposed research program"
            summary="4 questions"
            footer={<button type="button">Start research</button>}>
            <p>Questions</p>
        </ConversationPendingPanel>,
    );
}
const handle = () =>
    screen.getByRole("separator", { name: "Resize proposed research program" });
const body = () =>
    document.querySelector<HTMLElement>(
        '[data-slot="conversation-pending-body"]',
    );

it("lets the analyst resize the questions by keyboard within the space the dock allows", () => {
    renderPanel();
    expect(handle().getAttribute("aria-orientation")).toBe("horizontal");
    expect(handle().getAttribute("aria-valuenow")).toBe(`${NATURAL_HEIGHT}`);

    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    expect(handle().getAttribute("aria-valuenow")).toBe("224");
    expect(body()?.style.getPropertyValue("--pending-body-size")).toBe("224px");

    fireEvent.keyDown(handle(), { key: "ArrowDown" });
    fireEvent.keyDown(handle(), { key: "ArrowDown" });
    expect(handle().getAttribute("aria-valuenow")).toBe("176");

    // Growing stops where the layout stops it, and the handle reports that limit.
    fireEvent.keyDown(handle(), { key: "End" });
    expect(handle().getAttribute("aria-valuenow")).toBe(`${LAYOUT_CEILING}`);
    expect(handle().getAttribute("aria-valuemax")).toBe(`${LAYOUT_CEILING}`);

    fireEvent.keyDown(handle(), { key: "Home" });
    expect(handle().getAttribute("aria-valuenow")).toBe(
        handle().getAttribute("aria-valuemin"),
    );

    // Enter returns to the panel's own height.
    fireEvent.keyDown(handle(), { key: "Enter" });
    expect(body()?.style.getPropertyValue("--pending-body-size")).toBe("");
    expect(handle().getAttribute("aria-valuenow")).toBe(`${NATURAL_HEIGHT}`);
});

it("keeps the analyst's height for the next program", () => {
    const view = renderPanel();
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    view.unmount();

    const again = renderPanel();
    expect(body()?.style.getPropertyValue("--pending-body-size")).toBe("224px");
    fireEvent.doubleClick(handle());
    again.unmount();
    renderPanel();
    expect(body()?.style.getPropertyValue("--pending-body-size")).toBe("");
});

it("offers no resize handle while the questions are folded", () => {
    renderPanel();
    fireEvent.click(screen.getByText("Hide"));
    expect(
        screen.queryByRole("separator", {
            name: "Resize proposed research program",
        }),
    ).toBeNull();
});
