import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { api, internal } from "@convex/_generated/api";
import { sha256Hex } from "@convex/domain/hashing";
import type { ModelRoute } from "@convex/integrations/modelRouting";
import {
    INITIAL_MODEL_CATALOG,
    NATIVE_PROFILE_CATALOG,
} from "@convex/integrations/modelRouting";
import { prepareNativeProfiles } from "@convex/integrations/piModelProfiles";
import type {
    modelDescriptor,
    nativeProfile,
} from "@convex/modelConfigurationSchema";
import {
    NATIVE_PROFILE_BATCH_SIZE,
    RESOURCE_POLICY_VERSION,
    STRUCTURED_OUTPUT_POLICY,
} from "@convex/resourcePolicy";
import type schema from "@convex/schema";
import type { Infer } from "convex/values";
import type { TestConvex } from "convex-test";
import { inject } from "vitest";
import { seedAdmittedVisitor } from "@/__tests__/setup/admitted-visitor";
import { SOURCES_TEST_WINDOW_MINUTES } from "./sources-mission";

/** An explicit current grant for deterministic transport fixtures, evaluated at fixture creation. */
export function modelAttemptAuthority(
    deadlineAt = Date.now() + SOURCES_TEST_WINDOW_MINUTES * 60_000,
) {
    return {
        resourcePolicy: RESOURCE_POLICY_VERSION,
        deadlineAt,
        structuredOutputPolicy: STRUCTURED_OUTPUT_POLICY,
    };
}

/** Candidate configuration is calibrated without enabling provider calls. */
export const WORKBENCH_MODEL_ROUTE: ModelRoute & { authorizedForAgent: true } =
    {
        model: INITIAL_MODEL_CATALOG[0].model,
        reasoningEffort: "low",
        authorizedForAgent: true,
    };

export const fixtureModelDescriptor = {
    contextWindow: 131072,
    maxTokens: 8192,
    reasoning: false,
    inputPrice: 0.03,
    outputPrice: 0.1,
    cacheReadPrice: 0.01,
    structuredOutputs: true,
};

const prepared = new Map<string, ReturnType<typeof prepareNativeProfiles>>();

type NativeProfile = Infer<typeof nativeProfile>;

/** Profiles prepared earlier in this test run for exactly these keys; see native-profile-store.global.ts. */
function storedProfilesPath(keys: readonly string[]) {
    return join(
        inject("nativeProfileStore"),
        `${sha256Hex(keys.join("\n"))}.json`,
    );
}

function readStoredProfiles(keys: string[]): Promise<NativeProfile[]> {
    try {
        return Promise.resolve(
            JSON.parse(readFileSync(storedProfilesPath(keys), "utf8")),
        );
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
            return Promise.resolve([]);
        throw error;
    }
}

/** Production preparation, reusing this run's profiles through its own `readProfiles` contract. */
async function prepareRunProfiles(
    route: ModelRoute,
    descriptor: Infer<typeof modelDescriptor>,
) {
    let requested: string[] | undefined;
    let stored = 0;
    const profiles = await prepareNativeProfiles(
        route,
        descriptor,
        undefined,
        async (keys) => {
            requested = keys;
            const found = await readStoredProfiles(keys);
            stored = found.length;
            return found;
        },
    );
    if (requested && stored < requested.length) {
        const path = storedProfilesPath(requested);
        // Another worker may write the same keys; renaming a complete file keeps every read whole.
        const partial = `${path}.${process.pid}.tmp`;
        writeFileSync(partial, JSON.stringify(profiles));
        renameSync(partial, path);
    }
    return profiles;
}

/** Supplies a real configured binding; only provider metadata is a deterministic external fixture. */
export async function installModel(
    t: TestConvex<typeof schema>,
    route: ModelRoute,
    agent: "workbench" | "sources" | "saved_material_inspection" = "workbench",
    capabilities: Partial<
        Pick<
            Infer<typeof modelDescriptor>,
            | "reasoningEfforts"
            | "reasoningMandatory"
            | "reasoningDefault"
            | "contextWindow"
            | "maxTokens"
            | "verifiedRouteMaxOutputTokens"
        >
    > = {},
) {
    const admin = await admittedModelAdmin(t);
    const descriptor = {
        ...fixtureModelDescriptor,
        reasoning: !!route.reasoningEffort,
        ...(route.reasoningEffort
            ? { reasoningEfforts: [route.reasoningEffort] }
            : {}),
        ...capabilities,
    };
    const key = JSON.stringify({ route, capabilities });
    let profiles = prepared.get(key);
    if (!profiles) {
        profiles = prepareRunProfiles(route, descriptor);
        prepared.set(key, profiles);
    }
    const pending = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: route.model,
            provider: route.provider,
            label: route.model,
            requestKey: `prepare:${route.model}`,
        },
    );
    const allProfiles = await profiles;
    let offset = 0;
    for (
        ;
        offset + NATIVE_PROFILE_BATCH_SIZE < allProfiles.length;
        offset += NATIVE_PROFILE_BATCH_SIZE
    ) {
        await admin.mutation(
            internal.modelConfiguration.retainNativeProfileBatch,
            {
                profileCatalog: NATIVE_PROFILE_CATALOG,
                profiles: allProfiles.slice(
                    offset,
                    offset + NATIVE_PROFILE_BATCH_SIZE,
                ),
            },
        );
    }
    const ready = await admin.mutation(
        internal.modelConfiguration.finishPreparation,
        {
            catalogId: pending.catalogId,
            revision: pending.revision,
            descriptor,
            profileCatalog: NATIVE_PROFILE_CATALOG,
            profiles: allProfiles.slice(offset),
        },
    );
    await admin.mutation(api.modelConfiguration.updateAvailability, {
        catalogId: ready.catalogId,
        expectedRevision: ready.revision,
        enabled: true,
        workbenchSelectable: true,
        requestKey: `enable:${route.model}`,
    });
    const config = await admin.query(api.modelConfiguration.list, {});
    const existing = config.assignments.find((a) => a.agent === agent);
    await admin.mutation(api.modelConfiguration.assign, {
        agent,
        catalogId: ready.catalogId,
        expectedRevision: existing?.revision ?? 0,
        requestKey: `assign:${route.model}`,
    });
    return { admin, catalogId: ready.catalogId };
}

export async function admittedModelAdmin(t: TestConvex<typeof schema>) {
    const userId = await t.run(async (ctx) => {
        const existing = await ctx.db
            .query("invitations")
            .withIndex("by_slot_key", (q) => q.eq("slotKey", "admin"))
            .unique();
        if (existing?.claimedByVisitorId) {
            const visitor = await ctx.db.get(existing.claimedByVisitorId);
            if (visitor?.authUserId) return visitor.authUserId;
        }
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "admin",
            role: "admin",
            codeDigest: "model-admin",
            status: "claimed",
            createdAt: 1,
        });
        await seedAdmittedVisitor(ctx, {
            authUserId: userId,
            invitationId,
            role: "admin",
            analysesReserved: 0,
            admittedAt: 1,
        });
        return userId;
    });
    return t.withIdentity({ subject: userId });
}
