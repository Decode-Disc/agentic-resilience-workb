import { api } from "@convex/_generated/api";
import { render, screen, within } from "@testing-library/react";
import type { FunctionReturnType } from "convex/server";
import { beforeEach, expect, test, vi } from "vitest";
import { convexReactHarness } from "@/__tests__/helpers/convex-react-harness";
import {
    overview,
    overviewNeed,
    run,
    runId,
    sourceId,
    tally,
} from "@/__tests__/setup/sources-workspace-fixtures";
import {
    ConnectedSources,
    ProgressSourcesResult,
} from "@/components/workspace/sources/connected-sources";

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
const publishedMonth = "Mar 2031";
const statement =
    "Regional repair networks report that the intake module leaves claim handoffs uncoordinated.";
const needWording = "Where the platform sits in the claims workflow";
const unperformedNote =
    "Independent confirmation from repair networks was not carried out.";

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

const preparedOverview = {
    ...overview,
    materialOutcome: "partial" as const,
    needs: [
        overviewNeed({
            id: "workflow",
            information: needWording,
            questionIds: ["q1"],
            sourceIds: [sourceId],
            outcome: "prepared",
            unperformed: [unperformedNote],
        }),
    ],
};

beforeEach(() => {
    convexReactHarness.reset();
    convexReactHarness.query(api.sourcesWorkspace.overview).returns(overview);
    convexReactHarness
        .query(api.sourcesWorkspace.listSources)
        .returns([sourceRow]);
});

/** A row is found through the agent's own text, then checked for what the analyst still needs beside it. */
function rowContaining(text: string, label: string) {
    const cell = screen.queryByText(text);
    expect(cell, `The ${label} is missing from the screen.`).not.toBeNull();
    const row = cell?.closest("tr");
    expect(row, `The ${label} is not inside a table row.`).not.toBeNull();
    return within(row as HTMLElement);
}

test("a matrix row with the agent's contribution statement also identifies the document by title, producer and date", () => {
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
    const row = rowContaining(statement, "agent's contribution statement");
    const guidance =
        "update the guidance of that field in convex/domain/sourcesAgent.ts, or show the item again.";

    expect(
        row.queryByText(title),
        `The document title "${title}" is missing beside the agent's contribution statement: ${guidance}`,
    ).not.toBeNull();
    expect(
        row.queryByText(new RegExp(producerName)),
        `The producer name "${producerName}" is missing beside the agent's contribution statement: ${guidance}`,
    ).not.toBeNull();
    expect(
        row.queryByText(new RegExp(publishedMonth)),
        `The document date "${publishedMonth}" is missing beside the agent's contribution statement: ${guidance}`,
    ).not.toBeNull();
});

test("a prepared need's row with the agent's unperformed-work note also shows the need's wording", () => {
    convexReactHarness
        .query(api.sourcesWorkspace.overview)
        .returns(preparedOverview);
    render(
        <ProgressSourcesResult
            runId={runId}
            run={{ ...run, sourcesPhase: "completed" }}
            onOpenSource={vi.fn()}
        />,
    );
    const row = rowContaining(unperformedNote, "agent's unperformed-work note");

    expect(
        row.queryByText(needWording),
        `The need wording "${needWording}" is missing beside the agent's unperformed-work note: update the guidance of that field in convex/domain/sourcesAgent.ts, or show the item again.`,
    ).not.toBeNull();
});
