import type { Id, TableNames } from "@convex/_generated/dataModel";
import schema from "@convex/schema";
import { defineSchema, makeFunctionReference } from "convex/server";
import { ConvexError, type ValidatorJSON } from "convex/values";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import rateLimiterTest from "../integrations/rate-limiter-test-register.js";

// Component configuration holds no functions and only loads inside Convex.
const modules = import.meta.glob([
    "/convex/**/*.ts",
    "!/convex/**/convex.config.ts",
]);
const CALLERS = [
    "anonymous",
    "unadmitted",
    "revoked",
    "misclaimed",
    "unclaimed",
    "foreign",
] as const;
type Caller = (typeof CALLERS)[number];
type Outcomes = Record<Caller, string>;

/** Every public function must produce these outcomes unless it is listed below. */
const REFUSED: Outcomes = {
    anonymous: "not_authenticated",
    unadmitted: "not_authorized",
    revoked: "not_authorized",
    misclaimed: "not_authorized",
    unclaimed: "not_authorized",
    foreign: "not_authorized",
};
const EVERYONE: Outcomes = {
    anonymous: "reached",
    unadmitted: "reached",
    revoked: "reached",
    misclaimed: "reached",
    unclaimed: "reached",
    foreign: "reached",
};
const SIGNED_IN: Outcomes = { ...EVERYONE, anonymous: "not_authenticated" };
const ANY_ADMITTED: Outcomes = { ...REFUSED, foreign: "reached" };
const HIDDEN: Outcomes = {
    anonymous: "null",
    unadmitted: "null",
    revoked: "null",
    misclaimed: "null",
    unclaimed: "null",
    foreign: "null",
};

function errorForSignedIn(message: string, anonymous = false): Outcomes {
    const error = `error:${message}`;
    return {
        anonymous: anonymous ? error : "not_authenticated",
        unadmitted: error,
        revoked: error,
        misclaimed: error,
        unclaimed: error,
        foreign: error,
    };
}

/** Adding an entry opens a function to callers without dossier access, so each one states why. */
const EXCEPTIONS: Record<string, { reason: string; outcomes: Outcomes }> = {
    "auth:signIn": {
        reason: "Creates the identity.",
        outcomes: errorForSignedIn(
            "Cannot sign in: Missing `provider`, `params.code` or `refreshToken`",
            true,
        ),
    },
    "auth:signOut": { reason: "Ends the caller's session.", outcomes: HIDDEN },
    "auth:isAuthenticated": {
        reason: "Reports whether the caller is signed in.",
        outcomes: EVERYONE,
    },
    "visitors:current": {
        reason: "Reports the caller's own admission state.",
        outcomes: {
            ...HIDDEN,
            revoked: "reached",
            misclaimed: "reached",
            unclaimed: "reached",
            foreign: "reached",
        },
    },
    "invitations:claim": {
        reason: "Grants admission.",
        outcomes: errorForSignedIn(
            "Access code must contain exactly four digits",
        ),
    },
    "companyResolutionActions:search": {
        reason: "Company search precedes admission.",
        outcomes: errorForSignedIn("SEC company resolution is not configured"),
    },
    "companyResolutionActions:preflight": {
        reason: "Preflight precedes admission.",
        outcomes: errorForSignedIn("Selected company must have a valid CIK"),
    },
    "sourceActions:submitManualUrl": {
        reason: "References can be prepared before a dossier exists.",
        outcomes: errorForSignedIn("invalid_url"),
    },
    "workbench:models": {
        reason: "Model choice precedes admission.",
        outcomes: { ...SIGNED_IN, anonymous: "unauthorized" },
    },
    "framing:confirmCompany": {
        reason: "Creates a dossier for the admitted caller.",
        outcomes: {
            ...REFUSED,
            foreign: "error:Company preflight is not available",
        },
    },
    "researchRuns:listMine": {
        reason: "Lists only the caller's dossiers.",
        outcomes: ANY_ADMITTED,
    },
    "browserPreviewInternals:getPreview": {
        reason: "Hides a preview instead of failing the review page.",
        outcomes: HIDDEN,
    },
    "browserPreview:renderPreview": {
        reason: "Returns visitor_not_found when visitors.current has no record; revoked, invalidly claimed and foreign visitors are hidden as source_not_found by admission and source ownership.",
        outcomes: {
            anonymous: "unauthorized",
            unadmitted: "visitor_not_found",
            revoked: "source_not_found",
            misclaimed: "source_not_found",
            unclaimed: "source_not_found",
            foreign: "source_not_found",
        },
    },
    "companyCoverImage:renderCompanyPreview": {
        reason: "Decorative cover for any admitted visitor.",
        outcomes: {
            anonymous: "unauthorized",
            unadmitted: "unauthorized",
            revoked: "unauthorized",
            misclaimed: "unauthorized",
            unclaimed: "unauthorized",
            foreign: "fetch_failed",
        },
    },
};

/** Administrative functions also refuse the analyst who owns the dossier. */
const ADMINISTRATION = new Set([
    "admin:reopenAtSourcesTimeLimit",
    "admin:restoreQuota",
    "admin:withdrawDossier",
    "adminOperations:backfillPhase5Authority",
    "adminOperations:backfillSourceReviewProjection",
    "adminOperations:backfillSourceSelectionProposals",
    "adminOperations:countRunProviderCalls",
    "adminOperations:countRuns",
    "adminOperations:get",
    "adminOperations:inspectJournalEvent",
    "adminOperations:inspectProviderCall",
    "adminOperations:inspectRun",
    "adminOperations:listInvocationPayloadFragmentsPage",
    "adminOperations:listRestorableRunsPage",
    "adminOperations:listRunJournalEventsPage",
    "adminOperations:listRunProviderCallsPage",
    "adminOperations:listRunsPage",
    "adminOperations:readInvocationJournalPayload",
    "adminOperations:readInvocationVisibleOutput",
    "adminOperations:setPaidWorkEnabled",
    "evidenceArtifacts:adminReconcileArtifactStorage",
    "framingCitationPolicy:get",
    "framingCitationPolicy:set",
    "modelConfiguration:assign",
    "modelConfiguration:list",
    "modelConfiguration:setReasoningPreference",
    "modelConfiguration:setResponseControl",
    "modelConfiguration:updateAvailability",
    "modelConfigurationActions:initialize",
    "modelConfigurationActions:prepare",
    "modelConfigurationActions:refreshProfiles",
    "modelConfigurationActions:verifyResponseControlModel",
    "providerCalls:retryBilling",
    "responseControl:audit",
]);

const ARGUMENTS: Record<string, Record<string, unknown>> = {
    "companyCoverImage:renderCompanyPreview": { url: "https://example.com/" },
};

type RegisteredFunction = {
    isPublic?: boolean;
    isQuery?: boolean;
    isMutation?: boolean;
    isAction?: boolean;
    exportArgs: () => string;
};

function isPublicFunction(value: unknown): value is RegisteredFunction {
    return (
        typeof value === "function" &&
        "isPublic" in value &&
        ("isQuery" in value || "isMutation" in value || "isAction" in value)
    );
}

async function publicFunctions() {
    const found: Array<{ name: string; definition: RegisteredFunction }> = [];
    for (const [path, load] of Object.entries(modules)) {
        if (path.includes("/_generated/")) continue;
        const exports = await load();
        if (typeof exports !== "object" || exports === null) continue;
        if (path === "/convex/researchRuns.ts")
            expect(Reflect.get(exports, "listAnalyzedCompanies")).toBe(
                Reflect.get(exports, "listMine"),
            );
        for (const [key, definition] of Object.entries(exports))
            if (
                isPublicFunction(definition) &&
                !(
                    path === "/convex/researchRuns.ts" &&
                    key === "listAnalyzedCompanies"
                )
            )
                found.push({
                    name: `${path.slice("/convex/".length, -".ts".length)}:${key}`,
                    definition,
                });
    }
    return found;
}

type SeededIds = Record<string, string>;

/** Builds required arguments that pass the function's own validator. */
function argumentFor(validator: ValidatorJSON, ids: SeededIds): unknown {
    switch (validator.type) {
        case "object":
            return Object.fromEntries(
                Object.entries(validator.value)
                    .filter(([, field]) => !field.optional)
                    .map(([key, field]) => [
                        key,
                        argumentFor(field.fieldType, ids),
                    ]),
            );
        case "union": {
            const choice =
                validator.value.find((member) => member.type === "null") ??
                validator.value[0];
            if (!choice) throw new Error("Empty union validator");
            return argumentFor(choice, ids);
        }
        case "id": {
            const id = ids[validator.tableName];
            if (!id) throw new Error(`No seeded ${validator.tableName}`);
            return id;
        }
        case "literal":
            return validator.value;
        case "string":
            return "admission-contract";
        case "number":
            return 1;
        case "boolean":
            return false;
        case "array":
            return [];
        case "record":
            return {};
        case "null":
            return null;
        default:
            throw new Error(`Add a ${validator.type} argument`);
    }
}

/** Exercise each union member and optional ID without multiplying unrelated scalar choices. */
function argumentVariants(validator: ValidatorJSON, ids: SeededIds): unknown[] {
    if (
        validator.type === "union" &&
        validator.value.some(
            (member) => member.type === "object" || idTables(member).size > 0,
        )
    )
        return validator.value.flatMap((member) =>
            argumentVariants(member, ids),
        );
    if (validator.type === "object") {
        const fields = Object.entries(validator.value).filter(
            ([, field]) =>
                !field.optional || idTables(field.fieldType).size > 0,
        );
        const choices = fields.map(
            ([key, field]) =>
                [
                    key,
                    field.optional
                        ? [undefined, ...argumentVariants(field.fieldType, ids)]
                        : argumentVariants(field.fieldType, ids),
                ] as const,
        );
        const base = Object.fromEntries(
            choices
                .filter(([, values]) => values[0] !== undefined)
                .map(([key, values]) => [key, values[0]]),
        );
        return [
            base,
            ...choices.flatMap(([key, values]) =>
                values.slice(1).map((value) => ({ ...base, [key]: value })),
            ),
        ];
    }
    if (validator.type === "array" && idTables(validator.value).size > 0)
        return argumentVariants(validator.value, ids).map((value) => [value]);
    return [argumentFor(validator, ids)];
}

function idTables(validator: ValidatorJSON): Set<string> {
    if (validator.type === "id") return new Set([validator.tableName]);
    const children =
        validator.type === "object"
            ? Object.values(validator.value).map((field) => field.fieldType)
            : validator.type === "union"
              ? validator.value
              : validator.type === "array"
                ? [validator.value]
                : [];
    return new Set(children.flatMap((child) => [...idTables(child)]));
}

/** Arguments only need valid IDs, so unrelated tables hold placeholder rows. */
const looseSchema = defineSchema(schema.tables, { schemaValidation: false });

async function seedCallers() {
    const t = convexTest(looseSchema, modules);
    rateLimiterTest.register(t);
    const seeded = await t.run(async (ctx) => {
        const visitor = async (
            slotKey: string,
            status: "active" | "revoked",
        ) => {
            const userId = await ctx.db.insert("users", { isAnonymous: true });
            const invitationId = await ctx.db.insert("invitations", {
                slotKey,
                role: "analyst",
                codeDigest: slotKey,
                status: "claimed",
                createdAt: 1,
            });
            const visitorId = await ctx.db.insert("visitors", {
                authUserId: userId,
                invitationId,
                role: "analyst",
                status,
                analysesReserved: 0,
                admittedAt: 1,
            });
            await ctx.db.patch(invitationId, { claimedByVisitorId: visitorId });
            return { userId, visitorId, invitationId };
        };
        const dossier = async (owner: {
            userId: Id<"users">;
            visitorId: Id<"visitors">;
            invitationId: Id<"invitations">;
        }): Promise<SeededIds> => {
            const runId = await ctx.db.insert("researchRuns", {
                purpose: "research",
                ownerVisitorId: owner.visitorId,
                executionGeneration: 1,
                lifecycleState: "draft",
                executionStatus: "idle",
                nextEventSequence: 1,
                createdAt: 1,
                updatedAt: 1,
            });
            const ids: SeededIds = {
                researchRuns: runId,
                users: owner.userId,
                visitors: owner.visitorId,
                invitations: owner.invitationId,
            };
            for (const table of Object.keys(schema.tables) as TableNames[])
                if (!ids[table])
                    ids[table] = await ctx.db.insert(table, { runId } as never);
            await ctx.db.patch(runId, {
                activeCorpusRevisionId:
                    ids.corpusRevisions as Id<"corpusRevisions">,
            });
            await ctx.db.patch(ids.corpusRevisions as Id<"corpusRevisions">, {
                status: "draft",
                revision: 1,
                createdAt: 1,
                sourceSelectionProposalId:
                    ids.sourceSelectionProposals as Id<"sourceSelectionProposals">,
            });
            await ctx.db.patch(
                ids.sourceSelectionProposals as Id<"sourceSelectionProposals">,
                {
                    corpusRevisionId:
                        ids.corpusRevisions as Id<"corpusRevisions">,
                    version: 1,
                    status: "ready",
                },
            );
            await ctx.db.patch(
                ids.manualSourcePreparations as Id<"manualSourcePreparations">,
                { ownerAuthUserId: owner.userId },
            );
            await ctx.db.patch(ids.claims as Id<"claims">, {
                corpusRevisionId: ids.corpusRevisions as Id<"corpusRevisions">,
            });
            await ctx.db.patch(ids.sources as Id<"sources">, {
                canonicalUrl: "https://example.com/evidence",
                title: "Admission evidence",
                origin: "analyst_url",
                category: "analyst_supplied",
                dateEvidence: [],
                createdAt: 1,
            });
            await ctx.db.replace(ids.previewCaches as Id<"previewCaches">, {
                sourceId: ids.sources as Id<"sources">,
                createdAt: 1,
                dataUrl: "data:image/png;base64,dGVzdA==",
                sizeBytes: 4,
                expiresAt: Date.now() + 60_000,
            });
            await ctx.db.patch(ids.approvalRequests as Id<"approvalRequests">, {
                action: "pause_research",
                requestedBy: { type: "system" },
                status: "pending",
                expectedGeneration: 0,
                createdAt: 1,
            });
            for (const table of [
                "approvalGrants",
                "agentConversationTurns",
                "workbenchInstructions",
            ] as const) {
                await ctx.db.patch(
                    ids[table] as Id<typeof table>,
                    argumentFor(
                        Reflect.get(
                            schema.tables[table].validator,
                            "json",
                        ) as ValidatorJSON,
                        ids,
                    ) as never,
                );
            }
            return ids;
        };
        const owner = await visitor("analyst-1", "active");
        const foreign = await visitor("analyst-2", "active");
        const revoked = await visitor("analyst-3", "revoked");
        const misclaimed = await visitor("misclaimed", "active");
        const unclaimed = await visitor("unclaimed", "active");
        await ctx.db.patch(misclaimed.invitationId, {
            claimedByVisitorId: foreign.visitorId,
        });
        await ctx.db.patch(unclaimed.invitationId, { status: "available" });
        return {
            users: {
                anonymous: null,
                unadmitted: await ctx.db.insert("users", { isAnonymous: true }),
                revoked: revoked.userId,
                misclaimed: misclaimed.userId,
                unclaimed: unclaimed.userId,
                foreign: foreign.userId,
                owner: owner.userId,
            },
            ownedIds: await dossier(owner),
            refusedIds: {
                revoked: await dossier(revoked),
                misclaimed: await dossier(misclaimed),
                unclaimed: await dossier(unclaimed),
            },
            foreignIds: await dossier(foreign),
        };
    });
    const outcome = async (
        { name, definition }: { name: string; definition: RegisteredFunction },
        caller: Caller | "owner",
        suppliedArgs?: Record<string, unknown>,
    ) => {
        const userId = seeded.users[caller];
        const session = userId
            ? t.withIdentity({ subject: `${userId}|${caller}` })
            : t;
        const callerIds =
            caller === "revoked" ||
            caller === "misclaimed" ||
            caller === "unclaimed"
                ? seeded.refusedIds[caller]
                : seeded.ownedIds;
        const generated = argumentFor(
            JSON.parse(definition.exportArgs()),
            callerIds,
        );
        const args = {
            ...(generated as Record<string, unknown>),
            ...ARGUMENTS[name],
            ...(name === "researchRuns:listMine"
                ? {
                      workspaceKey: `research:${caller === "foreign" ? seeded.foreignIds.visitors : callerIds.visitors}`,
                  }
                : {}),
            ...suppliedArgs,
        };
        try {
            const result: unknown = await (definition.isQuery
                ? session.query(makeFunctionReference<"query">(name), args)
                : definition.isMutation
                  ? session.mutation(
                        makeFunctionReference<"mutation">(name),
                        args,
                    )
                  : session.action(
                        makeFunctionReference<"action">(name),
                        args,
                    ));
            return resultOutcome(result);
        } catch (error) {
            return errorOutcome(error);
        }
    };
    return { t, seeded, outcome };
}

function resultOutcome(result: unknown) {
    if (result === null) return "null";
    if (typeof result !== "object") return "reached";
    if ("page" in result && Array.isArray(result.page))
        return result.page.length === 0 ? "empty" : "reached";
    const refused =
        "status" in result &&
        result.status === "unavailable" &&
        "error" in result &&
        typeof result.error === "string";
    return refused ? String(result.error) : "reached";
}

/** An argument rejected by a validator proves nothing about admission. */
function errorOutcome(error: unknown) {
    if (!(error instanceof Error)) throw error;
    if (
        error.message.startsWith("Validator error") ||
        error.message.startsWith("Return value validation failed")
    )
        throw error;
    const code =
        error instanceof ConvexError &&
        typeof error.data === "object" &&
        error.data !== null &&
        "code" in error.data
            ? error.data.code
            : undefined;
    if (
        code === "not_authenticated" ||
        code === "not_authorized" ||
        code === "unauthorized"
    )
        return code;
    if (error.message === "Not authenticated") return "not_authenticated";
    if (error.message === "Unauthorized") return "not_authorized";
    return `error:${String(code ?? error.message)}`;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("SEC_USER_AGENT", "");
    vi.stubEnv("PREVIEW_SERVICE_URL", "http://127.0.0.1:1");
    vi.stubEnv("PREVIEW_SERVICE_SECRET", "test-only-secret");
});
afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

test("every public function refuses callers without access unless it is a listed exception", async () => {
    const { outcome, seeded } = await seedCallers();
    const functions = await publicFunctions();
    const observed: Record<string, Outcomes> = {};
    const expected: Record<string, Outcomes> = {};
    for (const entry of functions) {
        const validator: ValidatorJSON = JSON.parse(
            entry.definition.exportArgs(),
        );
        const variants = argumentVariants(validator, seeded.ownedIds);
        for (const [index, variant] of variants.entries()) {
            const args = {
                ...(variant as Record<string, unknown>),
                ...ARGUMENTS[entry.name],
            };
            const key = `${entry.name}[${index}]`;
            const dossierVariant =
                (entry.name === "workbench:models" && "runId" in args) ||
                (entry.name === "framing:confirmCompany" &&
                    "manualSourcePreparationIds" in args) ||
                (entry.name === "sourceActions:submitManualUrl" &&
                    (args.target as { kind: string }).kind === "run");
            if (
                dossierVariant &&
                entry.name === "sourceActions:submitManualUrl"
            )
                args.url = "https://example.com/evidence";
            if (!EXCEPTIONS[entry.name] || dossierVariant) {
                const ownerOutcome = await outcome(entry, "owner", args);
                expect
                    .soft(
                        ["not_authenticated", "not_authorized"].includes(
                            ownerOutcome,
                        ),
                        key,
                    )
                    .toBe(ADMINISTRATION.has(entry.name));
            }
            const outcomes = { ...REFUSED };
            for (const caller of CALLERS) {
                const callerArgs = {
                    ...((caller === "revoked" ||
                    caller === "misclaimed" ||
                    caller === "unclaimed"
                        ? argumentVariants(
                              validator,
                              seeded.refusedIds[caller],
                          )[index]
                        : args) as Record<string, unknown>),
                    ...ARGUMENTS[entry.name],
                };
                if (
                    dossierVariant &&
                    entry.name === "sourceActions:submitManualUrl"
                )
                    callerArgs.url = "https://example.com/evidence";
                // listMine's workspace key is selected from the authenticated caller.
                if (entry.name === "researchRuns:listMine")
                    delete callerArgs.workspaceKey;
                outcomes[caller] = await outcome(entry, caller, callerArgs);
            }
            observed[key] = outcomes;
            expected[key] = dossierVariant
                ? {
                      ...REFUSED,
                      ...(entry.name === "workbench:models"
                          ? { anonymous: "unauthorized" }
                          : {}),
                  }
                : (EXCEPTIONS[entry.name]?.outcomes ?? REFUSED);
        }
    }
    expect(observed).toEqual(expected);
    expect(functions.map(({ name }) => name)).toEqual(
        expect.arrayContaining([...ADMINISTRATION]),
    );
    expect(functions.map(({ name }) => name)).toEqual(
        expect.arrayContaining(Object.keys(EXCEPTIONS)),
    );
}, 60_000);

test("the reserved test workspace cannot start provider work before a dossier exists", async () => {
    const { t, seeded } = await seedCallers();
    await t.run(async (ctx) => {
        const invitation = await ctx.db
            .query("invitations")
            .withIndex("by_slot_key", (q) => q.eq("slotKey", "analyst-2"))
            .unique();
        if (!invitation) throw new Error("Missing invitation");
        await ctx.db.patch(invitation._id, { slotKey: "analyst-4" });
    });
    const session = t.withIdentity({
        subject: `${seeded.users.foreign}|test-workspace`,
    });
    for (const [name, args] of [
        ["companyResolutionActions:search", { query: "example" }],
        ["companyResolutionActions:preflight", { cik: "320193" }],
    ] as const)
        await expect(
            session.action(makeFunctionReference<"action">(name), args),
        ).rejects.toThrow("paid_work_disabled");
    await expect(
        session.action(
            makeFunctionReference<"action">("sourceActions:submitManualUrl"),
            {
                requestKey: "test-workspace",
                url: "https://example.com/",
                target: { kind: "prelaunch", collectionKey: "test" },
            },
        ),
    ).rejects.toMatchObject({ data: { code: "not_authorized" } });
});

test("list and preview exceptions expose real owned data but never another visitor's data", async () => {
    const { t, seeded } = await seedCallers();
    for (const caller of ["owner", "foreign"] as const) {
        const ids = caller === "owner" ? seeded.ownedIds : seeded.foreignIds;
        const session = t.withIdentity({
            subject: `${seeded.users[caller]}|${caller}`,
        });
        const list: { page: Array<{ runId: string }> } = await session.query(
            makeFunctionReference<"query">("researchRuns:listMine"),
            {
                workspaceKey: `research:${ids.visitors}`,
                paginationOpts: { numItems: 10, cursor: null },
            },
        );
        expect(list.page.map((run) => run.runId)).toEqual([ids.researchRuns]);
        expect(
            await session.query(
                makeFunctionReference<"query">(
                    "browserPreviewInternals:getPreview",
                ),
                {
                    sourceId: seeded.ownedIds.sources,
                },
            ),
        ).toEqual(
            caller === "owner"
                ? { dataUrl: "data:image/png;base64,dGVzdA==" }
                : null,
        );
    }
});

// These APIs hide foreign children or use domain-specific refusal codes.
// Unknown functions and newly added child IDs default to not_authorized.
const MIXED_REFUSALS: Record<string, string> = {
    "browserPreview:renderPreview:sources": "source_not_found",
    "execution/conversations:readMessageBody:agentMessageDeliveries":
        "error:conversation_message_unavailable",
    "execution/conversations:submit:agentConversationTurns":
        "error:active_turn_required",
    "framing:chooseEvent:agentConversationTurns": "error:active_turn_required",
    "sourceRetrieval:searchApprovedSource:sources": "error:source_not_approved",
    "sourceRetrievalActions:ensureApprovedSourceIndex:sources":
        "error:source_not_approved",
    "sourceSelectionProposals:recompute:sourceSelectionProposals":
        "error:Source selection proposal cannot be recomputed",
    "sources:getReviewSource:sources": "null",
    "sourcesWorkspace:getSource:sources": "null",
    "workbench:framingSource:framingRevisions": "null",
    "workbench:turnWork:agentConversationTurns":
        "error:Conversation turn unavailable",
};

test("mixed dossier identifiers are refused", async () => {
    const { t, outcome, seeded } = await seedCallers();
    await t.run(async (ctx) => {
        const ids = seeded.foreignIds;
        await ctx.db.patch(ids.researchRuns as Id<"researchRuns">, {
            startMode: "framed",
            lifecycleState: "framing",
            currentFramingRevisionId:
                ids.framingRevisions as Id<"framingRevisions">,
        });
        await ctx.db.patch(ids.framingRevisions as Id<"framingRevisions">, {
            revision: 1,
            requestKey: "initial",
            contentHash: "initial",
            origin: "initial",
            createdAt: 1,
            content: {
                scope: "Claims routing",
                questions: [
                    {
                        id: "control",
                        shortLabel: "Control",
                        text: "Who controls routing?",
                        rationale: "Assess control.",
                    },
                ],
            },
            eventBasis: {
                kind: "unresolved_event",
                activityExcerpt: "Claims routing",
                eventPhrase: "routing",
                candidates: [
                    {
                        id: "admission-contract",
                        label: "Routing update",
                        references: [],
                    },
                ],
            },
        });
        await ctx.db.patch(ids.agentConversations as Id<"agentConversations">, {
            activeTurnId:
                ids.agentConversationTurns as Id<"agentConversationTurns">,
            queuedCount: 0,
            createdAt: 1,
        });
        await ctx.db.patch(
            ids.agentConversationTurns as Id<"agentConversationTurns">,
            { status: "active" },
        );
    });
    const observed: Record<string, string> = {};
    const expected: Record<string, string> = {};
    const exercised = new Set<string>();
    for (const entry of await publicFunctions()) {
        if (ADMINISTRATION.has(entry.name)) continue;
        const validator: ValidatorJSON = JSON.parse(
            entry.definition.exportArgs(),
        );
        const tables = idTables(validator);
        if (!tables.has("researchRuns")) continue;
        for (const table of tables) {
            // Model catalog entries are shared configuration, not dossier children.
            if (table === "researchRuns" || table === "modelCatalog") continue;
            const childId = seeded.ownedIds[table];
            if (!childId) throw new Error(`No seeded ${table}`);
            const ids = { ...seeded.foreignIds, [table]: childId };
            for (const [index, variant] of argumentVariants(
                validator,
                ids,
            ).entries()) {
                const args = variant as Record<string, unknown>;
                if (
                    !JSON.stringify(args).includes(
                        seeded.ownedIds[table] as string,
                    )
                )
                    continue;
                if (entry.name === "sourceActions:submitManualUrl")
                    args.url = "https://example.com/evidence";
                if (
                    entry.name === "execution/conversations:submit" ||
                    entry.name === "framing:chooseEvent"
                )
                    args.delivery = "steer";
                const key = `${entry.name}:${table}`;
                exercised.add(key);
                observed[`${key}[${index}]`] = await outcome(
                    entry,
                    "foreign",
                    args,
                );
                expected[`${key}[${index}]`] =
                    MIXED_REFUSALS[key] ?? "not_authorized";
            }
        }
    }
    expect(observed).toEqual(expected);
    expect([...exercised]).toEqual(
        expect.arrayContaining(Object.keys(MIXED_REFUSALS)),
    );
});
