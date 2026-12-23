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
            libraryAvailable={false}
            {...props}
        />,
    );
const titles = () =>
    within(screen.getByRole("list", { name: "Documents" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent);
const open = (title: string) =>
    screen.getByRole("button", { name: new RegExp(`^${title}`) });

test("lists every document as one control, readable ones first and without their status", () => {
    renderDocuments();
    expect(titles()).toEqual([
        "Investor deckdeck.example",
        "Ledger articleledger.example · Dec 2026",
        "Panel notesnotes.example",
        "Annual filingfiling.example(opens in a new tab)",
        "Pending pagepending.example(opens in a new tab)",
        "Removed pagegone.example(opens in a new tab)",
    ]);
    for (const item of screen.getAllByRole("listitem"))
        expect(item.querySelectorAll("a, button")).toHaveLength(1);
});

test("a document without a saved text opens at its source", () => {
    renderDocuments();
    const original = screen.getByRole("link", { name: /^Annual filing/ });
    expect(original.getAttribute("href")).toBe(
        "https://www.filing.example/article",
    );
    expect(original.getAttribute("target")).toBe("_blank");
});

test("says when the dossier has no document", () => {
    renderDocuments({ sources: [] });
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
        within(sheet).queryByRole("button", { name: "Full text" }),
    ).toBeNull();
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
    renderDocuments({ launched: true, libraryAvailable: true });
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

test("after a launch that recorded no document library, a saved title still opens over the conversation", async () => {
    renderDocuments({ launched: true });
    fireEvent.click(open("Ledger article"));
    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByText("Saved first passage.")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
});

test("offers no search for a short list", () => {
    renderDocuments();
    expect(screen.queryByRole("searchbox")).toBeNull();
});

test("searches a long list by title and Escape clears the search without closing around it", () => {
    const onKeyDown = vi.fn();
    render(
        // biome-ignore lint/a11y/noStaticElementInteractions: stands for the context card listening for Escape.
        <div onKeyDown={onKeyDown}>
            <ConnectedDossierDocuments
                runId={runId}
                sources={[...sources, source("extra", "Extra page", "full")]}
                launched={false}
                libraryAvailable={false}
            />
        </div>,
    );
    const field = screen.getByRole("searchbox", { name: "Find a document" });
    fireEvent.change(field, { target: { value: " ledger " } });
    expect(titles()).toEqual(["Ledger articleledger.example · Dec 2026"]);
    fireEvent.change(field, { target: { value: "nothing like this" } });
    expect(
        screen.getByText("No matching document. Try another title."),
    ).toBeTruthy();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(titles()).toHaveLength(7);
    expect(onKeyDown).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onKeyDown).toHaveBeenCalledTimes(1);

    fireEvent.change(field, { target: { value: "ledger" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(titles()).toHaveLength(7);
    expect(document.activeElement).toBe(field);
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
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
