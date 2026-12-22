import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { LOCAL_PUBLICATION_GUARD_TIMEOUT_MS } from "../convex/resourcePolicy.ts";

export type DeploymentReadinessEntry = {
    capability: string;
    status: "ready" | "blocked" | "skipped";
    cause: string | null;
    variables: Array<string>;
    missingVariables: Array<string>;
};

const CAPABILITY_LABELS: Record<string, string> = {
    workbench_agent: "Research partner",
    public_context_search: "Public context search",
    sources_mission: "Source preparation",
    documentary_qualification: "Documentary qualification",
    source_previews: "Document previews",
    firecrawl_reader: "Firecrawl page reader",
};

/** One terminal line per capability, for the local-development summary. */
export function formatDeploymentReadinessSummary(
    entries: ReadonlyArray<DeploymentReadinessEntry>,
): Array<string> {
    return entries.map((entry) => {
        const label = CAPABILITY_LABELS[entry.capability] ?? entry.capability;
        if (entry.status === "ready") return `${label}: ready`;
        const detail = entry.cause ?? "blocked";
        const missing =
            entry.missingVariables.length > 0
                ? ` (set ${entry.missingVariables.join(", ")})`
                : "";
        return `${label}: ${entry.status} (${detail})${missing}`;
    });
}

const internalReadiness = makeFunctionReference<
    "query",
    Record<string, never>,
    Array<DeploymentReadinessEntry>
>("deploymentReadiness:internal");

function localAdminKey(root: string): string | undefined {
    const configPath = join(root, ".convex/local/default/config.json");
    if (!existsSync(configPath)) return undefined;
    try {
        const config = JSON.parse(readFileSync(configPath, "utf8")) as {
            adminKey?: unknown;
        };
        return typeof config.adminKey === "string" && config.adminKey
            ? config.adminKey
            : undefined;
    } catch {
        return undefined;
    }
}

/** Best-effort readiness summary for `pnpm dev`; failures warn and never block startup. */
export async function printDeploymentReadiness(
    root: string,
    convexPort: number,
): Promise<void> {
    try {
        const adminKey = localAdminKey(root);
        if (!adminKey) {
            console.warn(
                "Warning: deployment readiness summary unavailable (no local admin key).",
            );
            return;
        }
        const client = new ConvexHttpClient(`http://127.0.0.1:${convexPort}`, {
            logger: false,
            fetch: (input, init) =>
                fetch(input, {
                    ...init,
                    redirect: "error",
                    signal: AbortSignal.timeout(
                        LOCAL_PUBLICATION_GUARD_TIMEOUT_MS,
                    ),
                }),
        });
        (
            client as ConvexHttpClient & { setAdminAuth(key: string): void }
        ).setAdminAuth(adminKey);
        const entries = await client.query(internalReadiness, {});
        for (const line of formatDeploymentReadinessSummary(entries))
            console.log(`Configuration: ${line}`);
    } catch {
        console.warn(
            "Warning: deployment readiness summary unavailable; startup continues.",
        );
    }
}
