import { api } from "@convex/_generated/api";
import { MAX_RESEARCH_REQUEST_CHARACTERS } from "@convex/resourcePolicy";
import {
    act,
    fireEvent,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    insertInResearchRequest,
    pressBackspaceInResearchRequest,
    pressKeyInResearchRequest,
    removeLastResearchRequestCharacter,
    researchRequest,
    typeInResearchRequest,
} from "@/__tests__/helpers/research-composer";
import {
    renderWithInvitationAccess,
    submitWorkspaceAccessCode,
} from "@/__tests__/helpers/workspace-access";

const {
    claimInvitation,
    confirmCompany,
    navigate,
    preflight,
    searchCompanies,
    warmUpCompanySearch,
    submitManualUrl,
    retrySession,
    useAnonymousSession,
} = vi.hoisted(() => ({
    claimInvitation: vi.fn(),
    confirmCompany: vi.fn(),
    navigate: vi.fn(),
    preflight: vi.fn(),
    searchCompanies: vi.fn(),
    warmUpCompanySearch: vi.fn(),
    submitManualUrl: vi.fn(),
    retrySession: vi.fn(),
    useAnonymousSession: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
    const router =
        await importOriginal<typeof import("@tanstack/react-router")>();
    return { ...router, useNavigate: () => navigate };
});

vi.mock("convex/react", async () => {
    const { convexReactHarness } = await import(
        "@/__tests__/helpers/convex-react-harness"
    );
    return convexReactHarness.module;
});
vi.mock("@/hooks/use-anonymous-session", () => ({ useAnonymousSession }));

import { convexReactHarness } from "@/__tests__/helpers/convex-react-harness";
import { InvitationAccessProvider } from "@/components/workspace/invitation-access-context";
import { StartResearchPage } from "@/components/workspace/start/start-research-page";
import { Route } from "@/routes/workspace/start";

const resolvedCompany = {
    preflightId: "preflight-1",
    company: {
        legalName: "CCC Intelligent Solutions Holdings Inc.",
        ticker: "CCCS",
        exchange: "NASDAQ",
        cik: "1818201",
    },
    expiresAt: Date.now() + 60_000,
};
const companyCandidates = [resolvedCompany.company];

const otherCompany = {
    legalName: "ServiceNow, Inc.",
    ticker: "NOW",
    exchange: "NYSE",
    cik: "1373715",
};
const cccOption =
    /CCC Intelligent Solutions Holdings Inc\..*CCCS.*NASDAQ.*CIK 1818201/i;

function rankedCompanies(count: number) {
    return Array.from({ length: count }, (_, index) => ({
        legalName: `Ranked Company ${index + 1}`,
        ticker: `R${index + 1}`,
        exchange: "NASDAQ",
        cik: String(2_000_000 + index),
    }));
}

async function searchInCompanySlot(query: string) {
    fireEvent.click(
        screen.getByRole("button", {
            name: "Choose the company to investigate",
        }),
    );
    fireEvent.change(
        await screen.findByRole("combobox", { name: "Company search" }),
        { target: { value: query } },
    );
}

async function chooseCompanyFromSlot(query = "CCC") {
    await searchInCompanySlot(query);
    fireEvent.click(await screen.findByRole("option", { name: cccOption }));
    await screen.findByRole("button", {
        name: "Change company: CCC Intelligent Solutions Holdings Inc.",
    });
}

async function searchAndSelectCompany(query = "CCC") {
    await chooseCompanyFromSlot(query);
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
    await screen.findByRole("region", { name: "Confirm company and mandate" });
}

describe("StartResearchPage", () => {
    beforeEach(() => {
        navigate.mockReset();
        preflight.mockReset();
        searchCompanies.mockReset();
        submitManualUrl.mockReset();
        retrySession.mockReset();
        confirmCompany.mockReset();
        claimInvitation.mockReset();
        convexReactHarness.reset();
        convexReactHarness.query(api.workbench.models).returns({
            selectedId: "model-first",
            label: "First model",
            available: true,
            effort: "low",
            effortChoices: ["low", "high"],
            revision: 0,
            choices: [
                {
                    id: "model-first",
                    label: "First model",
                    effort: "low",
                    effortChoices: ["low", "high"],
                },
                {
                    id: "model-second",
                    label: "Second model",
                    effort: "low",
                    effortChoices: ["low", "high"],
                },
            ],
        });
        convexReactHarness
            .query(api.visitors.current)
            .returns({ status: "active", admitted: true } as never);
        convexReactHarness.query(api.deploymentReadiness.analyst).returns([
            { capability: "workbench_agent", status: "ready" },
            { capability: "public_context_search", status: "ready" },
            { capability: "sources_mission", status: "ready" },
            { capability: "documentary_qualification", status: "ready" },
            { capability: "source_previews", status: "ready" },
        ]);
        useAnonymousSession.mockReset();
        useAnonymousSession.mockReturnValue({
            isSessionLoading: false,
            isSessionReady: true,
            sessionError: null,
            retrySession,
        });
        convexReactHarness
            .action(api.companyResolutionActions.search)
            .uses(searchCompanies);
        convexReactHarness
            .action(api.companyResolutionActions.preflight)
            .uses(preflight);
        warmUpCompanySearch.mockReset();
        warmUpCompanySearch.mockResolvedValue(null);
        convexReactHarness
            .action(api.companyResolutionActions.warmUp)
            .uses(warmUpCompanySearch);
        convexReactHarness
            .query(api.companyResolution.knownWebsites)
            .returns([]);
        convexReactHarness
            .mutation(api.framing.confirmCompany)
            .uses(confirmCompany);
        convexReactHarness
            .action(api.sourceActions.submitManualUrl)
            .uses(submitManualUrl);
        convexReactHarness.action(api.invitations.claim).uses(claimInvitation);
    });

    it("retries anonymous session preparation", () => {
        useAnonymousSession.mockReturnValue({
            isSessionLoading: false,
            isSessionReady: false,
            sessionError: "We couldn't prepare your research workspace.",
            retrySession,
        });

        renderWithInvitationAccess(<StartResearchPage />);

        fireEvent.click(screen.getByRole("button", { name: /Try again/i }));

        expect(retrySession).toHaveBeenCalledOnce();
    });

    it("preserves the draft when the visitor query retries", async () => {
        const consoleError = vi
            .spyOn(console, "error")
            .mockImplementation(() => undefined);
        const visitorQuery = convexReactHarness.query(api.visitors.current);
        visitorQuery.returns({ status: "active", admitted: true } as never);
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);

        const { rerender } = renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Preserve this analyst draft.");
        await searchAndSelectCompany();

        visitorQuery.throws(new Error("Visitor query failed"));
        rerender(
            <InvitationAccessProvider>
                <StartResearchPage />
            </InvitationAccessProvider>,
        );

        visitorQuery.returns({ status: "active", admitted: true } as never);
        fireEvent.click(screen.getByRole("button", { name: /Try again/i }));

        expect(
            screen.getByRole("button", {
                name: /Confirm and propose framing/i,
            }),
        ).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /^Back$/i }));
        await waitFor(() =>
            expect(researchRequest().textContent).toBe(
                "Preserve this analyst draft.",
            ),
        );
        expect(
            screen.getByRole("button", {
                name: "Change company: CCC Intelligent Solutions Holdings Inc.",
            }),
        ).toBeTruthy();
        consoleError.mockRestore();
    });

    it("keeps the draft when the readiness query fails", async () => {
        const consoleError = vi
            .spyOn(console, "error")
            .mockImplementation(() => undefined);
        convexReactHarness
            .query(api.deploymentReadiness.analyst)
            .throws(new Error("Readiness query failed"));

        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Draft survives a readiness failure.");
        expect(
            screen.getByText("Workspace capabilities unavailable"),
        ).toBeTruthy();
        expect(researchRequest().textContent).toBe(
            "Draft survives a readiness failure.",
        );
        consoleError.mockRestore();
    });

    it("keeps the composer open until the user continues after selection", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        renderWithInvitationAccess(<StartResearchPage />);

        await searchInCompanySlot("CCC");
        await waitFor(() =>
            expect(searchCompanies).toHaveBeenCalledWith({ query: "CCC" }),
        );
        const candidate = await screen.findByRole("option", {
            name: cccOption,
        });
        expect(preflight).not.toHaveBeenCalled();

        fireEvent.click(candidate);
        await waitFor(() =>
            expect(preflight).toHaveBeenCalledWith({ cik: "1818201" }),
        );
        await waitFor(() =>
            expect(
                screen.queryByRole("combobox", { name: "Company search" }),
            ).toBeNull(),
        );
        expect(researchRequest()).toBeTruthy();
        expect(
            screen.queryByRole("button", {
                name: /Confirm and propose framing/i,
            }),
        ).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));

        expect(screen.getByText(/CCCS · NASDAQ/i)).toBeTruthy();
        expect(screen.getByText(/CIK 1818201/i)).toBeTruthy();
        await waitFor(() =>
            expect(
                screen.queryByRole("textbox", { name: /Research request/i }),
            ).toBeNull(),
        );
        expect(confirmCompany).not.toHaveBeenCalled();
    });

    it("opens the company search when the analyst continues without a company", async () => {
        renderWithInvitationAccess(<StartResearchPage />);

        fireEvent.click(
            screen.getByRole("button", {
                name: "Choose the company to continue",
            }),
        );

        expect(
            await screen.findByRole("combobox", { name: "Company search" }),
        ).toBeTruthy();
        expect(
            screen.getByText("Enter a company name, ticker, CIK, or SEC URL."),
        ).toBeTruthy();
        expect(searchCompanies).not.toHaveBeenCalled();
    });

    it("pages ranked company results without repeating the search action", async () => {
        searchCompanies.mockResolvedValue(rankedCompanies(17));
        renderWithInvitationAccess(<StartResearchPage />);

        await searchInCompanySlot("ranked");

        expect(await screen.findAllByRole("option")).toHaveLength(5);
        fireEvent.click(screen.getByRole("button", { name: "Page 2" }));

        expect(
            await screen.findByRole("option", {
                name: /Ranked Company 6.*R6.*NASDAQ/i,
            }),
        ).toBeTruthy();
        expect(screen.getAllByRole("option")).toHaveLength(5);
        expect(searchCompanies).toHaveBeenCalledTimes(1);
    });

    it("pages the @ company list without repeating rows from earlier pages", async () => {
        searchCompanies.mockResolvedValue(rankedCompanies(17));
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("@ranked");
        expect(await screen.findAllByRole("option")).toHaveLength(5);
        for (const page of [2, 3, 4]) {
            fireEvent.click(
                screen.getByRole("button", { name: `Page ${page}` }),
            );
            await screen.findByRole("option", {
                name: new RegExp(
                    `Company ${(page - 1) * 5 + 1}R${(page - 1) * 5 + 1}`,
                ),
            });
        }

        expect(
            screen.getAllByRole("option").map((option) => option.textContent),
        ).toEqual([
            expect.stringContaining("Ranked Company 16"),
            expect.stringContaining("Ranked Company 17"),
        ]);
        expect(searchCompanies).toHaveBeenCalledTimes(1);
    });

    it.each([
        [1, "1 match"],
        [17, "17 matches"],
        [40, "Top 40 matches — keep typing to narrow"],
    ])("labels %i company results honestly", async (count, label) => {
        searchCompanies.mockResolvedValue(rankedCompanies(count));
        renderWithInvitationAccess(<StartResearchPage />);

        await searchInCompanySlot("ranked");

        expect(await screen.findByText(label)).toBeTruthy();
    });

    it("tells the analyst when no SEC company matches", async () => {
        searchCompanies.mockResolvedValue([]);
        renderWithInvitationAccess(<StartResearchPage />);

        await searchInCompanySlot("zzzz");

        expect(
            await screen.findByText(
                "No company in the SEC list matches “zzzz”. Try the ticker, CIK, or an SEC URL.",
            ),
        ).toBeTruthy();
    });

    it("shows the selected company once in the slot when returning to the composer", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        renderWithInvitationAccess(<StartResearchPage />);

        await searchAndSelectCompany();
        fireEvent.click(screen.getByRole("button", { name: /^Back$/i }));

        const chip = await screen.findByRole("button", {
            name: "Change company: CCC Intelligent Solutions Holdings Inc.",
        });
        expect(chip.textContent).toBe(
            "CCCSCCC Intelligent Solutions Holdings Inc.",
        );
        expect(
            screen.queryByRole("button", {
                name: "Choose the company to investigate",
            }),
        ).toBeNull();
    });

    it("adds the company inline with @ and sends the question with its name", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        confirmCompany.mockResolvedValue({
            runId: "run-mention",
            remainingAnalyses: 1,
        });
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Who controls claims at @CC");
        await waitFor(() =>
            expect(searchCompanies).toHaveBeenCalledWith({ query: "CC" }),
        );
        fireEvent.click(await screen.findByRole("option", { name: cccOption }));

        await waitFor(() =>
            expect(preflight).toHaveBeenCalledExactlyOnceWith({
                cik: "1818201",
            }),
        );
        await screen.findByRole("button", {
            name: "Change company: CCC Intelligent Solutions Holdings Inc.",
        });
        expect(researchRequest().textContent).toContain(
            "Who controls claims at CCC Intelligent Solutions Holdings Inc.",
        );
        expect(researchRequest().textContent).not.toContain("@");

        fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));
        fireEvent.click(
            await screen.findByRole("button", {
                name: /Confirm and propose framing/i,
            }),
        );
        await waitFor(() =>
            expect(confirmCompany).toHaveBeenCalledWith(
                expect.objectContaining({
                    researchAngle:
                        "Who controls claims at CCC Intelligent Solutions Holdings Inc.",
                }),
            ),
        );
    });

    it("explains a question over the length limit at the field, keeps the text, and continues once it is shortened", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        renderWithInvitationAccess(<StartResearchPage />);
        const limit = MAX_RESEARCH_REQUEST_CHARACTERS;
        const counted = (length: number) =>
            `${length.toLocaleString("en")} / ${limit.toLocaleString("en")}`;

        await typeInResearchRequest("Who controls claims?");
        expect(screen.queryByText(/ \/ 5,000/)).toBeNull();

        const filler = "a".repeat(limit - "Who controls claims?".length);
        await insertInResearchRequest(filler);
        expect(await screen.findByText(counted(limit))).toBeTruthy();
        expect(screen.queryByRole("alert")).toBeNull();

        await insertInResearchRequest("b");
        expect((await screen.findByRole("alert")).textContent).toBe(
            "Shorten your question to 5,000 characters or fewer to continue.",
        );
        expect(screen.getByText(counted(limit + 1))).toBeTruthy();
        expect(researchRequest().textContent).toBe(
            `Who controls claims?${filler}b`,
        );

        await chooseCompanyFromSlot();
        const next = screen.getByRole<HTMLButtonElement>("button", {
            name: "Continue",
        });
        expect(next.disabled).toBe(true);

        await removeLastResearchRequestCharacter();
        await waitFor(() => expect(next.disabled).toBe(false));
        expect(screen.queryByRole("alert")).toBeNull();
        fireEvent.click(next);
        fireEvent.click(
            await screen.findByRole("button", {
                name: /Confirm and propose framing/i,
            }),
        );
        await waitFor(() =>
            expect(confirmCompany).toHaveBeenCalledWith(
                expect.objectContaining({
                    researchAngle: `Who controls claims?${filler}`,
                }),
            ),
        );
    });

    it("names the cause when the server refuses the question's length", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        confirmCompany.mockRejectedValue(
            new ConvexError({ code: "message_capacity" }),
        );
        renderWithInvitationAccess(<StartResearchPage />);
        await typeInResearchRequest("Who controls claims?");
        await searchAndSelectCompany();
        fireEvent.click(
            screen.getByRole("button", {
                name: /Confirm and propose framing/i,
            }),
        );

        expect(
            await screen.findByText(
                "Your question is too long to start a dossier. Go back and shorten it to 5,000 characters or fewer.",
            ),
        ).toBeTruthy();
        expect(screen.queryByText(/try again/i)).toBeNull();
        expect(screen.queryByText(/message_capacity/)).toBeNull();
    });

    it("replaces the company when the analyst mentions another one", async () => {
        searchCompanies
            .mockResolvedValueOnce(companyCandidates)
            .mockResolvedValueOnce([otherCompany]);
        preflight.mockResolvedValueOnce(resolvedCompany).mockResolvedValueOnce({
            ...resolvedCompany,
            preflightId: "preflight-2",
            company: otherCompany,
        });
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Compare @CC");
        fireEvent.click(await screen.findByRole("option", { name: cccOption }));
        await screen.findByRole("button", {
            name: "Change company: CCC Intelligent Solutions Holdings Inc.",
        });

        await typeInResearchRequest(" with @Serv");
        expect(
            await screen.findByText(
                "· Replaces CCC Intelligent Solutions Holdings Inc.",
            ),
        ).toBeTruthy();
        fireEvent.click(
            await screen.findByRole("option", { name: /ServiceNow, Inc\./ }),
        );

        await screen.findByRole("button", {
            name: "Change company: ServiceNow, Inc.",
        });
        await waitFor(() =>
            expect(researchRequest().textContent).not.toContain(
                "CCC Intelligent Solutions",
            ),
        );
        expect(researchRequest().textContent).toContain("ServiceNow, Inc.");
    });

    it("removes the company when the analyst deletes its block", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("@CC");
        fireEvent.click(await screen.findByRole("option", { name: cccOption }));
        await screen.findByRole("button", {
            name: "Change company: CCC Intelligent Solutions Holdings Inc.",
        });

        while (researchRequest().textContent?.includes("CCC Intelligent"))
            await pressBackspaceInResearchRequest();

        expect(
            await screen.findByRole("button", {
                name: "Choose the company to investigate",
            }),
        ).toBeTruthy();
        expect(
            screen.getByRole("button", {
                name: "Choose the company to continue",
            }),
        ).toBeTruthy();
    });

    it("removes the company and its block from the slot", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Risk at @CC");
        fireEvent.click(await screen.findByRole("option", { name: cccOption }));
        await screen.findByRole("button", {
            name: "Change company: CCC Intelligent Solutions Holdings Inc.",
        });

        fireEvent.click(
            screen.getByRole("button", { name: "Remove selected company" }),
        );

        expect(
            await screen.findByRole("button", {
                name: "Choose the company to investigate",
            }),
        ).toBeTruthy();
        await waitFor(() =>
            expect(researchRequest().textContent?.trim()).toBe("Risk at"),
        );
    });

    it("closes the @ list on Escape and keeps it closed while the analyst keeps typing", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Who decides at @CC");
        await screen.findByRole("option", { name: cccOption });
        await pressKeyInResearchRequest("Escape");

        await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
        await typeInResearchRequest("C today");
        expect(screen.queryByText("Company to investigate")).toBeNull();
        expect(researchRequest().textContent).toContain("@CCC today");

        await typeInResearchRequest(" @CC");
        expect(
            await screen.findByRole("option", { name: cccOption }),
        ).toBeTruthy();
    });

    it("lets the analyst write a plain @ without opening the company list", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Meet @ the board");

        expect(screen.queryByText("Company to investigate")).toBeNull();
        expect(researchRequest().textContent).toContain("Meet @ the board");
        expect(searchCompanies).not.toHaveBeenCalled();
    });

    it("closes the @ list when the analyst leaves the question", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Who decides at @CC");
        await screen.findByRole("option", { name: cccOption });
        fireEvent.blur(researchRequest(), {
            relatedTarget: screen.getByRole("button", {
                name: "Choose the company to continue",
            }),
        });

        await waitFor(() =>
            expect(screen.queryByText("Company to investigate")).toBeNull(),
        );
    });

    it("prepares the company search in the background once the session is ready", async () => {
        useAnonymousSession.mockReturnValue({
            isSessionLoading: true,
            isSessionReady: false,
            sessionError: null,
            retrySession,
        });
        const { rerender } = renderWithInvitationAccess(<StartResearchPage />);
        expect(warmUpCompanySearch).not.toHaveBeenCalled();

        useAnonymousSession.mockReturnValue({
            isSessionLoading: false,
            isSessionReady: true,
            sessionError: null,
            retrySession,
        });
        rerender(
            <InvitationAccessProvider>
                <StartResearchPage />
            </InvitationAccessProvider>,
        );
        rerender(
            <InvitationAccessProvider>
                <StartResearchPage />
            </InvitationAccessProvider>,
        );

        await waitFor(() => expect(warmUpCompanySearch).toHaveBeenCalledOnce());
        expect(researchRequest()).toBeTruthy();
    });

    it("shows the logo of a company whose website is already known once it arrives", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        convexReactHarness
            .query(api.companyResolution.knownWebsites)
            .returnsFrom(({ args }) =>
                args !== "skip" && args.ciks.includes("1818201")
                    ? [{ cik: "1818201", websiteUrl: "https://www.cccis.com/" }]
                    : [],
            );
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Who decides at @CC");
        const option = await screen.findByRole("option", { name: cccOption });

        expect(
            within(option).getByLabelText(
                "CCC Intelligent Solutions Holdings Inc. favicon",
            ),
        ).toBeTruthy();
    });

    it("continues as soon as the chosen company is confirmed when the analyst does not wait", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        let resolvePreflight: (result: typeof resolvedCompany) => void =
            () => {};
        preflight.mockReturnValue(
            new Promise((resolve) => {
                resolvePreflight = resolve;
            }),
        );
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Who decides at @CC");
        fireEvent.click(await screen.findByRole("option", { name: cccOption }));
        fireEvent.click(
            await screen.findByRole("button", { name: /^Continue$/i }),
        );

        expect(
            screen.queryByRole("region", {
                name: "Confirm company and mandate",
            }),
        ).toBeNull();

        await act(async () => resolvePreflight(resolvedCompany));

        expect(
            await screen.findByRole("region", {
                name: "Confirm company and mandate",
            }),
        ).toBeTruthy();
    });

    it("shows the chosen company right away and withdraws it if it cannot be confirmed", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        let rejectPreflight: (error: Error) => void = () => {};
        preflight.mockReturnValue(
            new Promise((_resolve, reject) => {
                rejectPreflight = reject;
            }),
        );
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Who decides at @CC");
        fireEvent.click(await screen.findByRole("option", { name: cccOption }));

        expect(
            await screen.findByRole("button", {
                name: "Change company: CCC Intelligent Solutions Holdings Inc.",
            }),
        ).toBeTruthy();
        expect(screen.getByRole("status").textContent).toBe(
            "Selecting company…",
        );

        await act(async () => rejectPreflight(new Error("unavailable")));

        expect(await screen.findByRole("alert")).toBeTruthy();
        expect(
            screen.getByRole("button", {
                name: "Choose the company to investigate",
            }),
        ).toBeTruthy();
    });

    it("keeps the question when the selected company cannot be confirmed", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockRejectedValue(
            new Error(
                "[CONVEX A(companyResolutionActions:preflight)] Server Error",
            ),
        );
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Who decides at @CC");
        fireEvent.click(await screen.findByRole("option", { name: cccOption }));

        expect(await screen.findByRole("alert")).toBeTruthy();
        expect(screen.queryByText(/CONVEX|preflight/)).toBeNull();
        await waitFor(() =>
            expect(researchRequest().textContent?.trim()).toBe(
                "Who decides at",
            ),
        );
        expect(
            screen.getByRole("button", {
                name: "Choose the company to investigate",
            }),
        ).toBeTruthy();
    });

    it("defaults to Balanced and navigates to the confirmed dossier once", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        confirmCompany.mockResolvedValue({
            runId: "run-42",
            remainingAnalyses: 2,
        });
        renderWithInvitationAccess(<StartResearchPage />);

        await searchAndSelectCompany("CCCS");

        expect(screen.getByRole("radio", { name: /Balanced/i })).toHaveProperty(
            "checked",
            true,
        );
        const confirmButton = screen.getByRole("button", {
            name: /Confirm and propose framing/i,
        });
        fireEvent.click(confirmButton);
        fireEvent.click(confirmButton);

        await waitFor(() => expect(confirmCompany).toHaveBeenCalledTimes(1));
        expect(confirmCompany).toHaveBeenCalledWith(
            expect.objectContaining({
                preflightId: "preflight-1",
                coveragePreset: "balanced",
            }),
        );
        expect(navigate).toHaveBeenCalledWith({
            to: "/workspace/$runId",
            params: { runId: "run-42" },
            search: { section: "overview" },
        });
    });

    it("allows a coverage preset and optional research angle", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        confirmCompany.mockResolvedValue({
            runId: "run-43",
            remainingAnalyses: 1,
        });
        renderWithInvitationAccess(<StartResearchPage />);

        await typeInResearchRequest("Test workflow control claims.");
        await searchAndSelectCompany();
        fireEvent.click(
            screen.getByRole("radio", { name: /Independent scrutiny/i }),
        );
        fireEvent.click(
            screen.getByRole("button", {
                name: /Confirm and propose framing/i,
            }),
        );

        await waitFor(() =>
            expect(confirmCompany).toHaveBeenCalledWith(
                expect.objectContaining({
                    coveragePreset: "independent_scrutiny",
                    researchAngle: "Test workflow control claims.",
                }),
            ),
        );
    });

    it("collects public references from the toolbar and includes them when creating the dossier", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        confirmCompany.mockResolvedValue({
            runId: "run-with-references",
            remainingAnalyses: 1,
        });
        submitManualUrl
            .mockResolvedValueOnce({
                kind: "prepared",
                preparationId: "preparation-1",
                canonicalUrl: "https://example.com/public-report",
                title: "Public report",
                expiresAt: Date.now() + 60_000,
            })
            .mockResolvedValueOnce({
                kind: "prepared",
                preparationId: "preparation-2",
                canonicalUrl: "https://example.com/investor-update",
                title: "Investor update",
                expiresAt: Date.now() + 60_000,
            });
        renderWithInvitationAccess(<StartResearchPage />);

        fireEvent.click(
            screen.getByRole("button", { name: /^Composer tools/ }),
        );
        fireEvent.click(
            screen.getByRole("menuitem", { name: /Attach references/i }),
        );
        expect(
            await screen.findByRole("heading", {
                name: /Add public documents/i,
            }),
        ).toBeTruthy();

        fireEvent.change(screen.getByLabelText(/Public document link/i), {
            target: { value: "http://example.com/private-report" },
        });
        fireEvent.click(screen.getByRole("button", { name: /^Add$/i }));
        expect((await screen.findByRole("alert")).textContent).toMatch(
            /beginning with https:\/\//i,
        );

        fireEvent.change(screen.getByLabelText(/Public document link/i), {
            target: { value: "https://example.com/public-report" },
        });
        fireEvent.click(screen.getByRole("button", { name: /^Add$/i }));
        await waitFor(() =>
            expect(submitManualUrl).toHaveBeenCalledWith(
                expect.objectContaining({
                    url: "https://example.com/public-report",
                    target: expect.objectContaining({
                        kind: "prelaunch",
                    }),
                }),
            ),
        );
        expect(
            screen.getByText("https://example.com/public-report"),
        ).toBeTruthy();

        fireEvent.change(screen.getByLabelText(/Public document link/i), {
            target: { value: "https://example.com/investor-update" },
        });
        fireEvent.click(screen.getByRole("button", { name: /^Add$/i }));
        expect(
            await screen.findByText("https://example.com/investor-update"),
        ).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /Done/i }));
        expect(
            screen.getByRole("button", {
                name: /Composer tools \(2\)/i,
            }),
        ).toBeTruthy();

        await searchAndSelectCompany("CCCS");
        fireEvent.click(
            screen.getByRole("button", {
                name: /Confirm and propose framing/i,
            }),
        );

        await waitFor(() =>
            expect(confirmCompany).toHaveBeenCalledWith(
                expect.objectContaining({
                    manualSourcePreparationIds: [
                        "preparation-1",
                        "preparation-2",
                    ],
                }),
            ),
        );
    }, 20_000);

    it("keeps one prepared reference when different inputs resolve to the same canonical URL", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        confirmCompany.mockResolvedValue({
            runId: "run-with-canonical-reference",
            remainingAnalyses: 1,
        });
        submitManualUrl
            .mockResolvedValueOnce({
                kind: "prepared",
                preparationId: "preparation-canonical-1",
                canonicalUrl: "https://example.com/public-report",
                title: "Public report",
                expiresAt: Date.now() + 60_000,
            })
            .mockResolvedValueOnce({
                kind: "prepared",
                preparationId: "preparation-canonical-2",
                canonicalUrl: "https://example.com/public-report",
                title: "Public report",
                expiresAt: Date.now() + 60_000,
            });
        renderWithInvitationAccess(<StartResearchPage />);

        fireEvent.click(
            screen.getByRole("button", { name: /^Composer tools/ }),
        );
        fireEvent.click(
            screen.getByRole("menuitem", { name: /Attach references/i }),
        );
        const references = within(
            await screen.findByRole("dialog", { name: "Add public documents" }),
        );
        for (const url of [
            "https://example.com/public-report#overview",
            "https://example.com/public-report#summary",
        ]) {
            fireEvent.change(
                references.getByLabelText(/Public document link/i),
                {
                    target: { value: url },
                },
            );
            fireEvent.click(references.getByRole("button", { name: /^Add$/i }));
            await waitFor(() =>
                expect(submitManualUrl).toHaveBeenCalledTimes(
                    url.endsWith("overview") ? 1 : 2,
                ),
            );
        }

        expect(
            screen.getAllByText("https://example.com/public-report"),
        ).toHaveLength(1);
        fireEvent.click(references.getByRole("button", { name: /Done/i }));
        expect(
            screen.getByRole("button", { name: /Composer tools \(1\)/i }),
        ).toBeTruthy();

        await searchAndSelectCompany("CCCS");
        fireEvent.click(
            screen.getByRole("button", {
                name: /Confirm and propose framing/i,
            }),
        );
        await waitFor(() =>
            expect(confirmCompany).toHaveBeenCalledWith(
                expect.objectContaining({
                    manualSourcePreparationIds: ["preparation-canonical-1"],
                }),
            ),
        );
    }, 10_000);

    it("asks the analyst to re-add an expired reference before creating the dossier", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        submitManualUrl.mockResolvedValue({
            kind: "prepared",
            preparationId: "preparation-expired",
            canonicalUrl: "https://example.com/expired-report",
            title: "Expired report",
            expiresAt: Date.now() + 60_000,
        });
        confirmCompany.mockRejectedValue(
            new ConvexError({
                area: "manual_source_intake",
                code: "preparation_expired",
                retryable: false,
                preparationId: "preparation-expired",
            }),
        );
        renderWithInvitationAccess(<StartResearchPage />);

        fireEvent.click(
            screen.getByRole("button", { name: /^Composer tools/ }),
        );
        fireEvent.click(
            screen.getByRole("menuitem", { name: /Attach references/i }),
        );
        fireEvent.change(screen.getByLabelText(/Public document link/i), {
            target: { value: "https://example.com/expired-report" },
        });
        fireEvent.click(screen.getByRole("button", { name: /^Add$/i }));
        await screen.findByText("https://example.com/expired-report");
        fireEvent.click(screen.getByRole("button", { name: /Done/i }));

        await searchAndSelectCompany("CCCS");
        fireEvent.click(
            screen.getByRole("button", {
                name: /Confirm and propose framing/i,
            }),
        );

        expect(
            await screen.findByText(/add this document again before starting/i),
        ).toBeTruthy();
        expect(screen.queryByText(/manual_source_intake|CONVEX/i)).toBeNull();
    });

    it("waits for visitor access before accepting confirmation", async () => {
        const visitor = convexReactHarness.query(api.visitors.current);
        visitor.returns(undefined);
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        renderWithInvitationAccess(<StartResearchPage />);
        await searchAndSelectCompany("CCCS");
        const confirm = screen.getByRole("button", {
            name: "Checking access…",
        });
        expect(confirm.hasAttribute("disabled")).toBe(true);
        fireEvent.click(confirm);
        expect(document.getElementById("invitation-code")).toBeNull();
    });

    it("retains the selected research model when confirming the company", async () => {
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        confirmCompany.mockResolvedValue({
            runId: "run-selected-model",
            remainingAnalyses: 3,
        });
        renderWithInvitationAccess(<StartResearchPage />);
        fireEvent.click(
            screen.getByRole("button", {
                name: "Research partner model and effort",
            }),
        );
        fireEvent.click(
            await screen.findByRole("menuitemradio", { name: "Second model" }),
        );
        await searchAndSelectCompany("CCCS");
        fireEvent.click(
            screen.getByRole("button", {
                name: /Confirm and propose framing/i,
            }),
        );
        await waitFor(() =>
            expect(confirmCompany).toHaveBeenCalledWith(
                expect.objectContaining({
                    modelSelection: { catalogId: "model-second" },
                }),
            ),
        );
    });

    it.each([
        null,
        { status: "active", admitted: false, workspace: null },
    ])("asks for an access code when a non-admitted visitor confirms dossier creation: %j", async (visitor) => {
        convexReactHarness
            .query(api.visitors.current)
            .returns(visitor as never);
        searchCompanies.mockResolvedValue(companyCandidates);
        preflight.mockResolvedValue(resolvedCompany);
        claimInvitation.mockResolvedValue({
            visitorId: "visitor-1",
            role: "analyst",
        });
        confirmCompany.mockResolvedValue({
            runId: "run-44",
            remainingAnalyses: 2,
        });
        renderWithInvitationAccess(<StartResearchPage />);

        await searchAndSelectCompany("CCCS");
        fireEvent.click(
            screen.getByRole("button", {
                name: /Confirm and propose framing/i,
            }),
        );

        await waitFor(() =>
            expect(document.getElementById("invitation-code")).not.toBeNull(),
        );
        expect(confirmCompany).not.toHaveBeenCalled();

        submitWorkspaceAccessCode("4207");

        await waitFor(() =>
            expect(claimInvitation).toHaveBeenCalledWith({
                code: "4207",
            }),
        );
        await waitFor(() => expect(confirmCompany).toHaveBeenCalledTimes(1));
        expect(navigate).toHaveBeenCalledWith({
            to: "/workspace/$runId",
            params: { runId: "run-44" },
            search: { section: "overview" },
        });
    });

    it("keeps the search calm when company search fails and retries on request", async () => {
        searchCompanies
            .mockRejectedValueOnce(
                new Error(
                    "[CONVEX A(companyResolutionActions:search)] Server Error Uncaught Error: SEC request failed at searchCompaniesWithResolver Called by client",
                ),
            )
            .mockResolvedValueOnce(companyCandidates);
        renderWithInvitationAccess(<StartResearchPage />);

        await searchInCompanySlot("CCC");

        expect(
            await screen.findByText("Company search is unavailable right now."),
        ).toBeTruthy();
        expect(screen.getByText(/Your question is kept\./)).toBeTruthy();
        expect(
            screen.queryByText(/\[CONVEX A\(|SEC request failed/i),
        ).toBeNull();
        expect(screen.queryByText(/drop files/i)).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Try again" }));

        expect(
            await screen.findByRole("option", { name: cccOption }),
        ).toBeTruthy();
        expect(searchCompanies).toHaveBeenCalledTimes(2);
    });

    it("debounces search-as-you-type and ignores 1-character non-numeric queries", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        searchCompanies.mockResolvedValue(companyCandidates);
        const { unmount } = renderWithInvitationAccess(<StartResearchPage />);
        try {
            fireEvent.click(
                screen.getByRole("button", {
                    name: "Choose the company to investigate",
                }),
            );
            const searchInput = screen.getByRole("combobox", {
                name: "Company search",
            });
            fireEvent.change(searchInput, { target: { value: "C" } });
            await act(async () => vi.runOnlyPendingTimersAsync());
            expect(searchCompanies).not.toHaveBeenCalled();
            fireEvent.change(searchInput, { target: { value: "CC" } });
            fireEvent.change(searchInput, { target: { value: "CCC" } });
            expect(searchCompanies).not.toHaveBeenCalled();
            await act(async () => vi.runOnlyPendingTimersAsync());
            expect(searchCompanies).toHaveBeenCalledExactlyOnceWith({
                query: "CCC",
            });
            expect(
                screen.getByRole("option", { name: cccOption }),
            ).toBeTruthy();
        } finally {
            unmount();
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("searches faster once a first search has completed", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        searchCompanies.mockResolvedValue(companyCandidates);
        const { unmount } = renderWithInvitationAccess(<StartResearchPage />);
        try {
            fireEvent.click(
                screen.getByRole("button", {
                    name: "Choose the company to investigate",
                }),
            );
            const searchInput = screen.getByRole("combobox", {
                name: "Company search",
            });
            fireEvent.change(searchInput, { target: { value: "CCC" } });
            await act(async () => vi.runOnlyPendingTimersAsync());
            expect(searchCompanies).toHaveBeenCalledExactlyOnceWith({
                query: "CCC",
            });
            fireEvent.change(searchInput, { target: { value: "Serv" } });
            await act(async () => {
                await vi.advanceTimersByTimeAsync(150);
            });
            expect(searchCompanies).toHaveBeenCalledWith({ query: "Serv" });
        } finally {
            unmount();
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("keeps the previous matches on screen while the next search runs", async () => {
        let resolveNextSearch: (value: (typeof otherCompany)[]) => void =
            () => {};
        searchCompanies
            .mockResolvedValueOnce(companyCandidates)
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        resolveNextSearch = resolve;
                    }),
            );
        renderWithInvitationAccess(<StartResearchPage />);

        await searchInCompanySlot("CC");
        await screen.findByRole("option", { name: cccOption });
        fireEvent.change(
            screen.getByRole("combobox", { name: "Company search" }),
            { target: { value: "Serv" } },
        );
        await waitFor(() =>
            expect(searchCompanies).toHaveBeenCalledWith({ query: "Serv" }),
        );

        expect(screen.getByRole("option", { name: cccOption })).toBeTruthy();
        expect(screen.getByText("Searching companies…")).toBeTruthy();

        await act(async () => resolveNextSearch([otherCompany]));
        expect(
            await screen.findByRole("option", { name: /ServiceNow, Inc\./ }),
        ).toBeTruthy();
        expect(screen.queryByRole("option", { name: cccOption })).toBeNull();
    });

    it("ignores stale search results when the user continues typing", async () => {
        let resolveStaleSearch:
            | ((value: typeof companyCandidates) => void)
            | undefined;
        searchCompanies
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        resolveStaleSearch = resolve;
                    }),
            )
            .mockResolvedValueOnce([otherCompany]);
        renderWithInvitationAccess(<StartResearchPage />);

        await searchInCompanySlot("CC");
        await waitFor(() =>
            expect(searchCompanies).toHaveBeenCalledWith({ query: "CC" }),
        );

        fireEvent.change(
            screen.getByRole("combobox", { name: "Company search" }),
            { target: { value: "ServiceNow" } },
        );
        await waitFor(() =>
            expect(searchCompanies).toHaveBeenCalledWith({
                query: "ServiceNow",
            }),
        );

        resolveStaleSearch?.(companyCandidates);
        expect(
            await screen.findByRole("option", {
                name: /ServiceNow, Inc\..*NOW.*NYSE.*CIK 1373715/i,
            }),
        ).toBeTruthy();
        expect(
            screen.queryByRole("option", {
                name: /CCC Intelligent Solutions Holdings Inc\./i,
            }),
        ).toBeNull();
    });
});

describe("StartAnalysisRoute", () => {
    it("renders the approved START entry with live inputs and a labelled illustrative workspace", () => {
        const Component = Route.options.component as ComponentType;
        renderWithInvitationAccess(<Component />);

        expect(
            screen.getByRole("heading", { name: /Start a research dossier/i }),
        ).toBeTruthy();
        expect(researchRequest()).toBeTruthy();
        expect(
            screen.getByRole("region", { name: "Suggested research requests" }),
        ).toBeTruthy();
        expect(
            screen.getByRole("button", {
                name: /Open showcase: Who holds the photo-led claim workflow/,
            }),
        ).toBeTruthy();
        expect(
            screen.getByText(/illustrative workspace, not live research/),
        ).toBeTruthy();
        expect(screen.queryByText("Evidence layers")).toBeNull();
    });
});
