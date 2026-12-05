import type { Id } from "@convex/_generated/dataModel";
import { runPiMission } from "@convex/integrations/piMission";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { expect, vi } from "vitest";
import { nativeTextReply } from "./pi-native";
import type { seedWorkbench } from "./workbench";

/** Drive the installed native generation loop against an offline model through publication. */
export async function verifyFramingPublication(
    f: {
        t: Awaited<ReturnType<typeof seedWorkbench>>["t"];
        missionId: Id<"agentMissions">;
        turnId: Id<"agentConversationTurns">;
    },
    expectedReads: number | null,
) {
    let generations = 0;
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubGlobal("fetch", async () => {
        generations++;
        if (generations > 2) throw new Error("Unexpected third generation");
        return nativeTextReply(
            "The provisional program is saved. Which event did you mean?",
        );
    });
    await f.t.action((ctx) =>
        runPiMission(
            ctx,
            { missionId: f.missionId, expectedGeneration: 1 },
            "framing-review",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    const invocations = await f.t.run((ctx) =>
        ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect(),
    );
    const turn = await f.t.run((ctx) => ctx.db.get(f.turnId));
    expect(turn?.status).toEqual("published");
    const corrections = invocations.flatMap((i) =>
        i.correction ? [i.correction] : [],
    );
    expect(generations).toBe(expectedReads === null ? 1 : 2);
    expect(corrections.map((c) => c.code)).toEqual(
        expectedReads === null ? [] : ["framing_chronology_review_required"],
    );
    if (expectedReads !== null)
        expect(JSON.stringify(corrections)).toContain(
            expectedReads + " subsequent documentary reads",
        );
}
