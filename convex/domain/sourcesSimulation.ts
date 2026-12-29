import { shortRetrievalQuery } from "@convex/domain/sourceRetrievalPolicy";
import {
    type AgentDefinition,
    domainSnapshot,
} from "@convex/execution/agentDefinition";
import { MAX_CONCURRENT_DOCUMENTARY_CONTROLS } from "@convex/resourcePolicy";
import { z } from "zod";

const snapshot = z.object({
    activeWork: z.object({
        needs: z.array(z.object({ id: z.string() })).min(1),
        allowance: z
            .object({
                acquisitions: z.object({ used: z.number(), limit: z.number() }),
            })
            .optional(),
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
    // The requests of the latest step: one per document when the previous turn worked on several.
    const step = requests.slice(
        requests
            .map((r) => r.input.kind === latest?.input.kind)
            .lastIndexOf(false) + 1,
    );
    if (step.some((r) => r.outcome?.kind !== "success"))
        return { kind: "blocked", code: "simulation_operation_failed" };
    const need = activeWork.needs[0];
    if (!need) return { kind: "blocked", code: "simulation_context_invalid" };
    const needId = need.id;
    const requestEach = (name: string, values: unknown[]) => ({
        kind: "operations" as const,
        requests: values.map((value, index) => ({
            callId: `simulated-${name}${index ? `-${index + 1}` : ""}`,
            name,
            inputJson: JSON.stringify(value),
        })),
        workingNotes:
            "Simulation only: exercise documentary execution; no company facts established.",
    });
    const request = (name: string, value: unknown) =>
        requestEach(name, [value]);
    if (!latest)
        return request("discover_sources_for_need", {
            needId,
            query: "simulation documentary workflow",
        });
    const source = activeWork.searchResults[0];
    if (!source)
        return { kind: "blocked", code: "simulation_material_unavailable" };
    const captureOf = (captureId: string | undefined) =>
        captureId
            ? activeWork.captures?.find((c) => c.captureId === captureId)
            : undefined;
    if (latest.input.kind === "discover_sources_for_need") {
        // As many documents as can be controlled at once, so a rehearsal exercises concurrent controls.
        const acquisitions = activeWork.allowance?.acquisitions;
        const documents = Math.min(
            MAX_CONCURRENT_DOCUMENTARY_CONTROLS,
            acquisitions ? acquisitions.limit - acquisitions.used : 1,
        );
        return requestEach(
            "acquire_document",
            activeWork.searchResults
                .slice(0, Math.max(1, documents))
                .map((s) => ({ reference: s.acquisitionReference })),
        );
    }
    if (latest.input.kind === "acquire_document") {
        const references = step.flatMap(
            (r) =>
                captureOf(r.outcome?.captureId)?.readingReferences[0]
                    ?.reference ?? [],
        );
        return references.length === step.length
            ? requestEach(
                  "search_available_material",
                  references.map((reference) => ({
                      reference,
                      query: "workflow",
                  })),
              )
            : { kind: "blocked", code: "simulation_material_unavailable" };
    }
    const qualification = (
        captureId: string,
        readRequestId: string,
        passageOrder: number,
    ) => ({
        sourceId: captureOf(captureId)?.sourceId ?? source.sourceId,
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
        const found = step.filter((r) => r.outcome?.captureId);
        if (found.length) {
            const qualifications = found.flatMap((r) => {
                const passageOrder = activeWork.readingReferences?.find(
                    (read) => read.readRequestId === r.requestId,
                )?.passageOrders[0];
                return r.outcome?.captureId && passageOrder !== undefined
                    ? qualification(
                          r.outcome.captureId,
                          r.requestId,
                          passageOrder,
                      )
                    : [];
            });
            return qualifications.length === found.length
                ? requestEach(
                      "submit_documentary_qualification",
                      qualifications,
                  )
                : { kind: "blocked", code: "simulation_material_unavailable" };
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
            ? (captureOf(captureId) ??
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
