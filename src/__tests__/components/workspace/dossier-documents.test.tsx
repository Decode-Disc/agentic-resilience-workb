import type { Id } from "@convex/_generated/dataModel";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { ConversationContext } from "@/components/chat/workbench-conversation";
import {
    ConnectedDossierDocuments,
    type DossierDocument,
} from "@/components/workspace/start/dossier-documents";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

const runId = "run-documents" as Id<"researchRuns">;
const source = (
    id: string,
    title: string,
    passagesAvailable: boolean,
    publishedAt?: number,
): DossierDocument => ({
    id: id as Id<"sources">,
    title,
    url: `https://www.${id}.example/article`,
    passagesAvailable,
    publishedAt,
});
const sources = [
    source("filing", "Annual filing", false),
    source("deck", "Investor deck", true),
    source("ledger", "Ledger article", true, Date.UTC(2026, 11, 15)),
];

beforeEach(() => navigate.mockReset());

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
const titles = () =>
    within(screen.getByRole("list", { name: "Documents" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent);

test("lists every document as one control, those the reader can show first and without their status", () => {
    renderDocuments({ launched: true });
    expect(titles()).toEqual([
        "Investor deckdeck.example",
        "Ledger articleledger.example · Dec 2026",
        "Annual filingfiling.example(opens in a new tab)",
    ]);
    for (const item of screen.getAllByRole("listitem"))
        expect(item.querySelectorAll("a, button")).toHaveLength(1);
});

test.each([
    ["before launch", false, 3],
    ["after launch without passages", true, 1],
])("a document opens at its source %s", (_, launched, links) => {
    renderDocuments({ launched });
    expect(screen.getAllByRole("link")).toHaveLength(links);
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

test("after launch a document with passages opens the Documents reader", () => {
    renderDocuments({ launched: true });
    fireEvent.click(screen.getByRole("button", { name: /^Ledger article/ }));
    expect(navigate).toHaveBeenLastCalledWith({
        to: "/workspace/$runId",
        params: { runId },
        search: {
            section: "sources",
            sourcesView: "reader",
            source: "ledger",
        },
    });
    fireEvent.click(screen.getByRole("button", { name: "Inspect documents" }));
    expect(navigate).toHaveBeenLastCalledWith({
        to: "/workspace/$runId",
        params: { runId },
        search: { section: "sources" },
    });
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
                sources={[
                    ...sources,
                    ...["a", "b", "c", "d"].map((id) =>
                        source(id, `Extra page ${id}`, false),
                    ),
                ]}
                launched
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
