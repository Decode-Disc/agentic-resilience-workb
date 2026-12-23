import { shortRetrievalQuery } from "@convex/domain/sourceRetrievalPolicy";
import {
    type AgentDefinition,
    domainSnapshot,
} from "@convex/execution/agentDefinition";
import { z } from "zod";

const snapshot = z.object({
    activeWork: z.object({
        needs: z.array(z.object({ id: z.string() })).min(1),
        searchResults: z.array(
            z.object({
                sourceId: z.string(),
                acquisitionReference: z.string(),
                title: z.string().optional(),
            }),
        ),
        captures: z
            .array(
                z.object({
                    captureId: z.string().optional(),
                    sourceId: z.string().optional(),
                    readingReferences: z.array(
                        z.object({ reference: z.string() }),
                    ),
                }),
            )
            .optional(),
        readingReferences: z
            .array(
                z.object({
                    readRequestId: z.string(),
                    passageOrders: z.array(z.number()),
                }),
            )
            .optional(),
    }),
    triggeringRequestsAndResults: z.array(
        z.object({
            requestId: z.string(),
            input: z.object({ kind: z.string() }),
            outcome: z
                .object({ kind: z.string(), captureId: z.string().optional() })
                .nullable(),
        }),
    ),
});
/**
 * Derives the one follow-up search query from the candidate document title.
 * The snapshot carries no read text (triggering outcomes expose only kind and
 * captureId), and the retained title is extracted from the document itself.
 */
function derivedSearchQuery(title: string | undefined): string | undefined {
    if (!title) return undefined;
    const terms = shortRetrievalQuery(title).split(" ").filter(Boolean);
    while (terms.length > 1 && terms.join(" ").length > 512) terms.pop();
    const query = terms.join(" ");
    return query.length >= 3 && query.length <= 512 ? query : undefined;
}
/** Fixed replies drive real operations; they never assert success or fabricate evidence identities. */
export const sourcesSimulation: NonNullable<AgentDefinition["simulate"]> = (
    input,
) => {
    const parsed = snapshot.safeParse(domainSnapshot(input));
    if (!parsed.success)
        return { kind: "blocked", code: "simulation_context_invalid" };
    const { activeWork, triggeringRequestsAndResults: requests } = parsed.data;
    const latest = requests.at(-1);
    if (latest && latest.outcome?.kind !== "success")
        return { kind: "blocked", code: "simulation_operation_failed" };
    const need = activeWork.needs[0];
    if (!need) return { kind: "blocked", code: "simulation_context_invalid" };
    const needId = need.id;
    const request = (name: string, value: unknown) => ({
        kind: "operations" as const,
        requests: [
            {
                callId: `simulated-${name}`,
                name,
                inputJson: JSON.stringify(value),
            },
        ],
        workingNotes:
            "Simulation only: exercise documentary execution; no company facts established.",
    });
    if (!latest)
        return request("discover_sources_for_need", {
            needId,
            query: "simulation documentary workflow",
        });
    const source = activeWork.searchResults[0];
    if (!source)
        return { kind: "blocked", code: "simulation_material_unavailable" };
    if (latest.input.kind === "discover_sources_for_need")
        return request("acquire_document", {
            reference: source.acquisitionReference,
        });
    if (latest.input.kind === "acquire_document") {
        const capture = activeWork.captures?.find(
            (c) => c.captureId === latest.outcome?.captureId,
        );
        const reference = capture?.readingReferences[0]?.reference;
        return reference
            ? request("search_available_material", {
                  reference,
                  query: "workflow",
              })
            : { kind: "blocked", code: "simulation_material_unavailable" };
    }
    const qualification = (
        captureId: string,
        readRequestId: string,
        passageOrder: number,
    ) =>
        request("submit_documentary_qualification", {
            sourceId: source.sourceId,
            captureId,
            // The simulation sees no passage text, so it can name no producer.
            producer: { state: "not_established" },
            changes: [
                {
                    contribution: {
                        needIds: [needId],
                        statement:
                            "This simulated document describes a documentary workflow.",
                        period: "Simulation fixture",
                        modality: "Illustrative description",
                        attribution: "Simulation fixture; not live",
                        kind: "context",
                        evidence: [{ readRequestId, passageOrder }],
                    },
                },
            ],
        });
    if (latest.input.kind === "search_available_material") {
        if (latest.outcome?.captureId) {
            const passageOrder = activeWork.readingReferences?.find(
                (read) => read.readRequestId === latest.requestId,
            )?.passageOrders[0];
            if (passageOrder === undefined)
                return {
                    kind: "blocked",
                    code: "simulation_material_unavailable",
                };
            return qualification(
                latest.outcome.captureId,
                latest.requestId,
                passageOrder,
            );
        }
        if (requests.some((entry) => entry.input.kind === "read_in_context"))
            return { kind: "blocked", code: "simulation_material_unavailable" };
        const capture = activeWork.captures?.find(
            (c) => c.sourceId === source.sourceId,
        );
        const reference = capture?.readingReferences[0]?.reference;
        return reference
            ? request("read_in_context", { reference })
            : { kind: "blocked", code: "simulation_material_unavailable" };
    }
    if (latest.input.kind === "read_in_context") {
        const captureId = latest.outcome?.captureId;
        const query = derivedSearchQuery(source.title);
        const capture = captureId
            ? (activeWork.captures?.find((c) => c.captureId === captureId) ??
              activeWork.captures?.find((c) => c.sourceId === source.sourceId))
            : undefined;
        const reference = capture?.readingReferences[0]?.reference;
        return captureId && query && reference
            ? request("search_available_material", { reference, query })
            : { kind: "blocked", code: "simulation_material_unavailable" };
    }
    if (latest.input.kind === "submit_documentary_qualification")
        return {
            kind: "complete",
            needs: activeWork.needs.map((entry) => ({
                needId: entry.id,
                // All simulated work targeted the first need; the others were never examined.
                gap:
                    entry.id === needId
                        ? { kind: "none_identified" as const }
                        : { kind: "not_examined" as const },
                unperformed: [
                    "Simulation only; real documentary needs remain unqualified.",
                ],
            })),
            workingNotes:
                "Simulation completed; no live evidence or model quality established.",
        };
    return { kind: "blocked", code: "simulation_step_unavailable" };
};
