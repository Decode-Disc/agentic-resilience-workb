import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { executionError } from "@convex/execution/errors";

/** Sends provider requests through the qualification relay when this mission is bound to one. */
export function relayedFetch({
    ctx,
    args,
    dispatch,
    onNotDispatched,
}: {
    ctx: ActionCtx;
    args: { missionId: Id<"agentMissions">; expectedGeneration: number };
    /** Names the caller in the correlation the relay records. */
    dispatch: Readonly<Record<string, string>>;
    onNotDispatched: (correlation: string) => Promise<void>;
}): typeof fetch {
    return async (input, init) => {
        const relay = await ctx.runQuery(
            internal.execution.fixtures.workbenchRelay,
            args,
        );
        if (!relay) return fetch(input, init);
        const request = new Request(input, init);
        if (request.url !== "https://openrouter.ai/api/v1/chat/completions")
            throw executionError("evaluation_dossier_not_authorized");
        request.headers.delete("authorization");
        request.headers.set("x-workbench-fixture", relay.fixtureKey);
        const body = await request.text();
        const correlation = JSON.stringify({
            ...dispatch,
            generation: args.expectedGeneration,
            bodyHash: sha256Hex(body),
        });
        request.headers.set("x-workbench-relay-dispatch", correlation);
        const response = await fetch(`${relay.origin}/chat/completions`, {
            method: request.method,
            headers: Object.fromEntries(request.headers),
            body,
            signal: request.signal,
            redirect: "error",
        });
        if (
            response.status === 400 &&
            response.headers.get("x-workbench-relay-not-dispatched") ===
                correlation
        ) {
            await onNotDispatched(correlation);
        }
        return response;
    };
}
