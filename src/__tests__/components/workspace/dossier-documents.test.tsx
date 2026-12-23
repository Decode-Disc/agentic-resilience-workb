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
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { convexReactHarness } from "@/__tests__/helpers/convex-react-harness";
import { deferred } from "@/__tests__/setup/deferred";
import { ConversationContext } from "@/components/chat/workbench-conversation";
import {
    ConnectedDossierDocuments,
    type DossierDocument,
} from "@/components/workspace/start/dossier-documents";

vi.mock(
    "convex/react",
    async () =>
        (await import("@/__tests__/helpers/convex-react-harness"))
            .convexReactHarness.module,
);
const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

const runId = "run-documents" as Id<"researchRuns">;
const source = (
    id: string,
    title: string,
    reading: DossierDocument["reading"],
    extra: Partial<DossierDocument> = {},
): DossierDocument => ({
    id: id as Id<"sources">,
    title,
    url: `https://www.${id}.example/article`,
    reading,
    analystSupplied: false,
    ...extra,
});
const deck = source("deck", "Investor deck", "full", {
    analystSupplied: true,
});
const sources = [
    source("filing", "Annual filing", "not_captured"),
    deck,
    source("ledger", "Ledger article", "partial", {
        publishedAt: Date.UTC(2026, 11, 15),
    }),
    source("notes", "Panel notes", "unknown"),
    source("pending", "Pending page", "capturing"),
    source("gone", "Removed page", "unavailable"),
];
const saved = (quotation: string) => ({
    status: "ready" as const,
    sections: [
        {
            id: "excerpt-1",
            heading: "Estimates",
            passages: [{ order: 1, quotation }],
        },
    ],
});
const read = vi.fn();

beforeEach(() => {
    convexReactHarness.reset();
    navigate.mockReset();
    read.mockReset().mockResolvedValue(saved("Saved first passage."));
    convexReactHarness
        .action(api.sourceRetrievalActions.readSavedDocument)
        .uses(read);
});
afterEach(() => vi.restoreAllMocks());

const renderDocuments = (
    props: Partial<Parameters<typeof ConnectedDossierDocuments>[0]> = {},
) =>
    render(
        <ConnectedDossierDocuments
            runId={runId}
            sources={sources}
            launched={false}
            {...props}
        />,
    );
const entries = (name: RegExp) =>
    within(screen.getByRole("list", { name }))
        .getAllByRole("listitem")
        .map((item) => item.textContent);
const open = (title: string) =>
    screen.getByRole("button", { name: new RegExp(`^${title}`) });

test("groups saved and unread documents with their counts and capture limits", () => {
    renderDocuments();
    expect(entries(/^Ready to read · 3$/)).toEqual([
        "Investor deckdeck.example · Added by analyst",
        "Ledger articleledger.example · Dec 2026 · Excerpt only",
        "Panel notesnotes.example · May be incomplete",
    ]);
    expect(entries(/^Found, not read · 3$/)).toEqual([
        "Annual filingfiling.example",
        "Pending pagepending.example · Capturing",
        "Removed pagegone.example · Could not be read",
    ]);
    expect(screen.queryByRole("button", { name: /^Annual filing/ })).toBeNull();
    const original = screen.getByRole("link", {
        name: "Open original: Annual filing",
    });
    expect(original.getAttribute("href")).toBe(
        "https://www.filing.example/article",
    );
    expect(original.getAttribute("target")).toBe("_blank");
});

test("leaves out an empty group and says when the dossier has no document", () => {
    const { rerender } = renderDocuments({ sources: [deck] });
    expect(screen.queryByText(/Found, not read/)).toBeNull();
    rerender(
        <ConnectedDossierDocuments
            runId={runId}
            sources={[]}
            launched={false}
        />,
    );
    expect(screen.getByText("No references supplied.")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
});

test("opens a saved document in the reader and returns focus to its entry", async () => {
    renderDocuments();
    const entry = open("Ledger article");
    entry.focus();
    fireEvent.click(entry);
    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByText("Saved first passage.")).toBeTruthy();
    expect(read).toHaveBeenCalledWith({ runId, sourceId: "ledger" });
    expect(
        within(sheet).getByText(/Excerpt only · ledger\.example/),
    ).toBeTruthy();
    expect(within(sheet).getByText("Estimates")).toBeTruthy();
    expect(
        within(sheet)
            .getByRole("link", { name: "Open original document" })
            .getAttribute("href"),
    ).toBe("https://www.ledger.example/article");
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(entry));
    expect(navigate).not.toHaveBeenCalled();
});

test.each([
    ["no saved text", { status: "unavailable" }],
    ["no document", null],
])("says the saved text cannot be shown when there is %s", async (_, result) => {
    read.mockResolvedValue(result);
    renderDocuments();
    fireEvent.click(open("Investor deck"));
    const sheet = await screen.findByRole("dialog");
    expect(
        await within(sheet).findByText("The saved text cannot be shown here."),
    ).toBeTruthy();
    expect(
        within(sheet).getByRole("link", { name: "Open original document" }),
    ).toBeTruthy();
});

test("retries a failed reading without showing its cause", async () => {
    read.mockRejectedValueOnce(new Error("storage_debug_id"));
    renderDocuments();
    fireEvent.click(open("Investor deck"));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(
        await within(sheet).findByRole("button", { name: "Try again" }),
    );
    expect(await within(sheet).findByText("Saved first passage.")).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain("storage_debug_id");
});

test("a late reading does not replace the document opened since", async () => {
    const first = deferred<ReturnType<typeof saved>>();
    read.mockReturnValueOnce(first.promise).mockResolvedValue(
        saved("Second document text."),
    );
    renderDocuments();
    fireEvent.click(open("Investor deck"));
    const sheet = await screen.findByRole("dialog");
    expect(
        within(sheet).getByRole("status", { name: "Loading document" }),
    ).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(open("Ledger article"));
    expect(await screen.findByText("Second document text.")).toBeTruthy();
    await act(async () => first.resolve(saved("Late first text.")));
    expect(screen.queryByText("Late first text.")).toBeNull();
    expect(screen.getByText("Second document text.")).toBeTruthy();
});

test("after launch a saved title opens the Documents reader instead", () => {
    renderDocuments({ launched: true });
    fireEvent.click(open("Ledger article"));
    expect(navigate).toHaveBeenLastCalledWith({
        to: "/workspace/$runId",
        params: { runId },
        search: {
            section: "sources",
            sourcesView: "reader",
            source: "ledger",
        },
    });
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Inspect documents" }));
    expect(navigate).toHaveBeenLastCalledWith({
        to: "/workspace/$runId",
        params: { runId },
        search: { section: "sources" },
    });
});

test("offers no search while every document is visible", () => {
    renderDocuments();
    expect(
        screen.queryByRole("button", { name: "Find a document" }),
    ).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
});

test("searches a scrolling list by title and Escape restores it", () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(400);
    renderDocuments();
    fireEvent.click(screen.getByRole("button", { name: "Find a document" }));
    const field = screen.getByRole("searchbox", { name: "Find a document" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: " ledger " } });
    expect(entries(/^Ready to read · 1$/)).toHaveLength(1);
    expect(screen.queryByText(/Found, not read/)).toBeNull();
    fireEvent.change(field, { target: { value: "nothing like this" } });
    expect(
        screen.getByText("No matching document. Try another title."),
    ).toBeTruthy();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(entries(/^Ready to read · 3$/)).toHaveLength(3);
    expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Find a document" }),
    );
});

test("keeps the factual-support limit one help tip away from the Documents heading", async () => {
    render(
        <ConversationContext
            scope="Claims coordination"
            questions={[]}
            sources={null}
            sourcesHelp="Saved captures do not establish support."
        />,
    );
    const help = await screen.findByRole("button", { name: "About documents" });
    fireEvent.click(help);
    expect(
        await screen.findAllByText("Saved captures do not establish support."),
    ).toHaveLength(2);
});
