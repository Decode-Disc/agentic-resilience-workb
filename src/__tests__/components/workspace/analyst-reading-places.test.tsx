import { api } from "@convex/_generated/api";
import { documentFactsGivenToAnalyst } from "@convex/domain/sourcesContracts";
import { render } from "@testing-library/react";
import type { FunctionReturnType } from "convex/server";
import { beforeEach, expect, test, vi } from "vitest";
import { convexReactHarness } from "@/__tests__/helpers/convex-react-harness";
import {
    overview,
    run,
    runId,
    sourceId,
    tally,
} from "@/__tests__/setup/sources-workspace-fixtures";
import { ConnectedSources } from "@/components/workspace/sources/connected-sources";

vi.mock(
    "convex/react",
    async () =>
        (await import("@/__tests__/helpers/convex-react-harness"))
            .convexReactHarness.module,
);

type Row = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.listSources>
>[number];

const title = "How claims coordination platforms are changing repair networks";
const producerName = "Harbor Ledger";
const statement =
    "Regional repair networks report that the intake module leaves claim handoffs uncoordinated.";
const sourceRow: Row = {
    preparationId: overview.preparationId,
    capture: null,
    retainedSnapshot: null,
    qualification: { status: "not_recorded" },
    sourceId,
    title,
    url: "https://harborledger.example/claims-coordination",
    host: "harborledger.example",
    siteName: "Harbor Ledger Review",
    origin: "exa",
    analystSupplied: false,
    producer: {
        state: "stated",
        name: producerName,
        nature: "news_organization",
        check: { state: "not_confirmed", reason: "no_known_official_site" },
    },
    publishedAt: Date.UTC(2031, 2, 3),
    reading: "full",
    membership: "pending",
    contextOnly: false,
    contributions: tally,
    limitations: [],
    leadStatement: statement,
};

beforeEach(() => {
    convexReactHarness.reset();
    convexReactHarness.query(api.sourcesWorkspace.overview).returns(overview);
    convexReactHarness
        .query(api.sourcesWorkspace.listSources)
        .returns([sourceRow]);
});

/** Every item the agent is told the dossier gives needs its proof here; a new item without one fails the type check. */
const shownFor: Record<(typeof documentFactsGivenToAnalyst)[number], RegExp> = {
    title: new RegExp(title),
    source: new RegExp(producerName),
    "date when known": /Mar 2031/,
};

test("the dossier gives the analyst every document fact the Source researcher is told it gives, wherever it is placed", () => {
    render(
        <ConnectedSources
            runId={runId}
            run={run}
            search={{ sourcesView: "matrix" }}
            onSearchChange={vi.fn()}
            navigation={<nav aria-label="Research workspace sections" />}
            fallback={<p>Corpus review</p>}
        />,
    );
    expect(document.body.textContent).toContain(statement);

    for (const fact of documentFactsGivenToAnalyst)
        expect(
            document.body.textContent,
            `The document's ${fact} is no longer on the screen: show it again, or remove it from documentFactsGivenToAnalyst so the agent writes it.`,
        ).toMatch(shownFor[fact]);
});
