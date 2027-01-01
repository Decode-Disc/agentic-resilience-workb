import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { Infer } from "convex/values";
import { z } from "zod";
import type { ModelRoute } from "../../../convex/integrations/modelRouting.ts";
import type {
    modelDescriptor,
    reasoningEffort,
} from "../../../convex/modelConfigurationSchema.ts";
import { openQualificationJournal } from "./journal.ts";
import { sseFacts, validateAndReserveRelayRequest } from "./relay.mjs";
import { writeReplayReading } from "./replay-reading.ts";

export type ReplayModelDescriptor = Infer<typeof modelDescriptor>;

export type ReplayCatalogueEntry = {
    revisionId: string;
    catalogId?: string;
    model: string;
    provider?: string;
    reasoningEffort?: Infer<typeof reasoningEffort>;
    reasoningEnabled?: boolean;
    descriptor: ReplayModelDescriptor;
};

export type ReplayCatalogueLookup = (request: {
    catalogId?: string;
    revisionId: string;
}) => Promise<ReplayCatalogueEntry | null>;

export type ReplayDeps = {
    fetch?: typeof fetch;
    lookupModel?: ReplayCatalogueLookup;
    apiKey?: string;
    resolveApiKey?: () => string | undefined;
    log?: (line: string) => void;
};

export type ReplayCounts = {
    passed: number;
    failed: number;
    tool_call: number;
    refused: number;
    uncertain: number;
    not_run: number;
};

export type ExtractedToolCall = { name: string; arguments: string };

export type ReplayVariantResult = {
    samples: number;
    counts: ReplayCounts;
    failureRate: number | null;
    costUsd: number;
    failures: Array<{ sample: number; term: string; sentence: string }>;
    replies: string[];
    toolCalls: Array<{
        sample: number;
        tools: string[];
        calls: ExtractedToolCall[];
    }>;
};

export type ReplayResult = {
    specHash: string;
    criterionHash: string;
    invocationId: string;
    model: string;
    totalCostUsd: number;
    variants: Record<string, ReplayVariantResult>;
};

type FinishedRecord = {
    classification: string;
    costUsd?: number;
    reserveUsd?: number;
    term?: string;
    sentence?: string;
    tools?: string[];
    calls?: ExtractedToolCall[];
    text?: string;
};

const editSchema = z.union([
    z
        .object({
            tool: z.string().min(1),
            replace: z.string().min(1),
            with: z.string(),
        })
        .strict(),
    z
        .object({
            message: z.number().int().nonnegative(),
            replace: z.string().min(1),
            with: z.string(),
        })
        .strict(),
    z
        .object({
            toolParameters: z.string().min(1),
            replace: z.string().min(1),
            with: z.string(),
        })
        .strict(),
    z.object({ appendUser: z.string().min(1) }).strict(),
    z
        .object({
            appendToolExchange: z
                .object({
                    calls: z
                        .array(
                            z
                                .object({
                                    id: z.string().min(1),
                                    name: z.string().min(1),
                                    arguments: z.string(),
                                })
                                .strict(),
                        )
                        .min(1),
                    results: z
                        .array(
                            z
                                .object({
                                    callId: z.string().min(1),
                                    content: z.string(),
                                })
                                .strict(),
                        )
                        .min(1),
                    content: z.string().optional(),
                    reasoningDetails: z.array(z.unknown()).optional(),
                    beforeLastMessage: z.boolean().optional(),
                })
                .strict(),
        })
        .strict(),
]);

const variantSchema = z
    .object({
        id: z.string().regex(/^[a-z0-9-]{1,40}$/),
        probe: z.boolean().optional(),
        edits: z.array(editSchema).default([]),
    })
    .strict();

const specSchema = z
    .object({
        lot: z.string().min(1),
        invocationId: z.string().min(1),
        samples: z.number().int().min(1).max(1000),
        limit: z.object({ costUsd: z.number().finite().positive() }).strict(),
        criterion: z
            .object({
                forbidden: z.array(z.string().min(1)).default([]),
                required: z.array(z.string().min(1)).default([]),
            })
            .strict(),
        variants: z.array(variantSchema).min(1),
    })
    .strict()
    .superRefine((spec, ctx) => {
        const ids = spec.variants.map((variant) => variant.id);
        if (new Set(ids).size !== ids.length)
            ctx.addIssue({
                code: "custom",
                message: "Replay variant ids must be unique",
            });
        const original = spec.variants.find(
            (variant) => variant.id === "original",
        );
        if (!original)
            ctx.addIssue({
                code: "custom",
                message:
                    "Replay spec requires an original variant with no edits",
            });
        else if (original.edits.length > 0)
            ctx.addIssue({
                code: "custom",
                message: "Replay original variant must have no edits",
            });
    });

type ReplaySpec = z.infer<typeof specSchema>;
type ReplayEdit = z.infer<typeof editSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical);
    if (isRecord(value))
        return Object.fromEntries(
            Object.keys(value)
                .sort()
                .map((key) => [key, canonical(value[key])]),
        );
    return value;
}

function hashCanonical(value: unknown): string {
    return createHash("sha256")
        .update(JSON.stringify(canonical(value)))
        .digest("hex");
}

function countOccurrences(text: string, needle: string): number {
    return text.split(needle).length - 1;
}

function replaceExactlyOnce(
    text: string,
    replace: string,
    withText: string,
    target: string,
): string {
    const count = countOccurrences(text, replace);
    assert(
        count === 1,
        `Replay edit replace must occur exactly once in ${target} (found ${count})`,
    );
    return text.replace(replace, withText);
}

function toolFunction(
    body: Record<string, unknown>,
    name: string,
): Record<string, unknown> {
    const tools = body.tools;
    assert(Array.isArray(tools), `Replay edit target missing: tool ${name}`);
    const tool = tools.find(
        (candidate: unknown) =>
            isRecord(candidate) &&
            isRecord(candidate.function) &&
            candidate.function.name === name,
    );
    assert(
        isRecord(tool) && isRecord(tool.function),
        `Replay edit target missing: tool ${name}`,
    );
    return tool.function;
}

function applyEdits(
    retained: Record<string, unknown>,
    edits: readonly ReplayEdit[],
): Record<string, unknown> {
    const body = structuredClone(retained);
    for (const edit of edits) {
        if ("tool" in edit) {
            const tool = toolFunction(body, edit.tool);
            const description = tool.description;
            assert(
                typeof description === "string",
                `Replay edit target missing: tool ${edit.tool} description`,
            );
            tool.description = replaceExactlyOnce(
                description,
                edit.replace,
                edit.with,
                `tool ${edit.tool} description`,
            );
        } else if ("toolParameters" in edit) {
            // Schema edits match the compact JSON text, so one replacement can rename, add or require fields.
            const tool = toolFunction(body, edit.toolParameters);
            const target = `tool ${edit.toolParameters} parameters`;
            assert(
                isRecord(tool.parameters),
                `Replay edit target missing: ${target}`,
            );
            let parameters: unknown;
            try {
                parameters = JSON.parse(
                    replaceExactlyOnce(
                        JSON.stringify(tool.parameters),
                        edit.replace,
                        edit.with,
                        target,
                    ),
                );
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
                throw new Error(
                    `Replay edit must leave ${target} a JSON object: ${error.message}`,
                    { cause: error },
                );
            }
            assert(
                isRecord(parameters),
                `Replay edit must leave ${target} a JSON object`,
            );
            tool.parameters = parameters;
        } else if ("message" in edit) {
            const messages = body.messages;
            assert(
                Array.isArray(messages),
                "Replay edit target missing: messages",
            );
            const message: unknown = messages[edit.message];
            assert(
                isRecord(message) && typeof message.content === "string",
                `Replay edit target missing: message ${edit.message} string content`,
            );
            message.content = replaceExactlyOnce(
                message.content,
                edit.replace,
                edit.with,
                `message ${edit.message} content`,
            );
        } else if ("appendUser" in edit) {
            const messages = body.messages;
            assert(
                Array.isArray(messages),
                "Replay edit target missing: messages",
            );
            messages.push({ role: "user", content: edit.appendUser });
        } else {
            const messages = body.messages;
            assert(
                Array.isArray(messages),
                "Replay edit target missing: messages",
            );
            const {
                calls,
                results,
                content,
                reasoningDetails,
                beforeLastMessage,
            } = edit.appendToolExchange;
            const callIds = new Set(calls.map((call) => call.id));
            assert(
                callIds.size === calls.length,
                "Replay appendToolExchange call ids must be unique",
            );
            for (const call of calls) {
                toolFunction(body, call.name);
                let parsed: unknown;
                try {
                    parsed = JSON.parse(call.arguments);
                } catch (error) {
                    if (!(error instanceof SyntaxError)) throw error;
                    throw new Error(
                        `Replay appendToolExchange call ${call.id} arguments must be a JSON object: ${error.message}`,
                        { cause: error },
                    );
                }
                assert(
                    isRecord(parsed),
                    `Replay appendToolExchange call ${call.id} arguments must be a JSON object`,
                );
            }
            const resultIds = results.map((result) => result.callId);
            assert(
                new Set(resultIds).size === resultIds.length,
                "Replay appendToolExchange result call ids must be unique",
            );
            assert(
                resultIds.length === callIds.size &&
                    resultIds.every((id) => callIds.has(id)),
                "Replay appendToolExchange result call ids must match call ids exactly",
            );
            const inserted: unknown[] = [
                {
                    role: "assistant",
                    content: content ?? null,
                    ...(reasoningDetails !== undefined
                        ? { reasoning_details: reasoningDetails }
                        : {}),
                    tool_calls: calls.map((call) => ({
                        id: call.id,
                        type: "function",
                        function: {
                            name: call.name,
                            arguments: call.arguments,
                        },
                    })),
                },
                ...results.map((result) => ({
                    role: "tool",
                    tool_call_id: result.callId,
                    content: result.content,
                })),
            ];
            if (beforeLastMessage) {
                const last: unknown = messages.at(-1);
                assert(
                    isRecord(last) && last.role === "system",
                    "Replay appendToolExchange beforeLastMessage requires the last message to have role system",
                );
                messages.splice(messages.length - 1, 0, ...inserted);
            } else {
                messages.push(...inserted);
            }
        }
    }
    for (const field of ["model", "reasoning", "provider"] as const) {
        assert.equal(
            JSON.stringify(canonical(body[field])),
            JSON.stringify(canonical(retained[field])),
            `Replay edit changed protected request field ${field}`,
        );
    }
    return body;
}

function sentenceContaining(text: string, term: string): string {
    const index = text.toLowerCase().indexOf(term.toLowerCase());
    if (index < 0) return "";
    let start = 0;
    for (let i = 0; i < index; i++) {
        const char = text[i];
        if (
            (char === "." || char === "!" || char === "?") &&
            (i + 1 >= text.length ||
                text[i + 1] === " " ||
                text[i + 1] === "\n")
        )
            start = i + 1;
    }
    while (start < text.length && (text[start] === " " || text[start] === "\n"))
        start++;
    let end = text.length;
    for (let i = index; i < text.length; i++) {
        const char = text[i];
        if (char === "." || char === "!" || char === "?") {
            end = i + 1;
            break;
        }
    }
    return text.slice(start, end).trim();
}

function extractReply(bodyText: string): {
    text: string;
    toolNames: string[];
    calls: ExtractedToolCall[];
} {
    let text = "";
    const fragments = new Map<number, { name: string; arguments: string }>();
    const collectTools = (value: unknown) => {
        if (!Array.isArray(value)) return;
        for (const [position, entry] of value.entries()) {
            if (!isRecord(entry) || !isRecord(entry.function)) continue;
            const index =
                typeof entry.index === "number" ? entry.index : position;
            const fragment = fragments.get(index) ?? {
                name: "",
                arguments: "",
            };
            if (typeof entry.function.name === "string")
                fragment.name += entry.function.name;
            if (typeof entry.function.arguments === "string")
                fragment.arguments += entry.function.arguments;
            fragments.set(index, fragment);
        }
    };
    for (const raw of bodyText.split("\n")) {
        const line = raw.trimEnd();
        if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
        let frame: unknown;
        try {
            frame = JSON.parse(line.slice(6));
        } catch {
            continue;
        }
        if (!isRecord(frame) || !Array.isArray(frame.choices)) continue;
        for (const choice of frame.choices) {
            if (!isRecord(choice)) continue;
            if (isRecord(choice.delta)) {
                if (typeof choice.delta.content === "string")
                    text += choice.delta.content;
                collectTools(choice.delta.tool_calls);
            }
            if (isRecord(choice.message)) {
                if (typeof choice.message.content === "string")
                    text += choice.message.content;
                collectTools(choice.message.tool_calls);
            }
        }
    }
    const calls = [...fragments.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, fragment]) => ({
            name: fragment.name,
            arguments: fragment.arguments,
        }))
        .filter((call) => call.name.length > 0);
    const toolNames = [...new Set(calls.map((call) => call.name))];
    return { text, toolNames, calls };
}

function findRetainedRequest(
    lot: string,
    invocationId: string,
): Record<string, unknown> {
    assert(existsSync(lot), `Replay lot not found: ${lot}`);
    const files: string[] = [];
    const visit = (directory: string) => {
        for (const entry of readdirSync(directory, {
            withFileTypes: true,
        }).sort((a, b) => a.name.localeCompare(b.name))) {
            const path = join(directory, entry.name);
            if (entry.isDirectory()) visit(path);
            else if (
                entry.isFile() &&
                /^invocations-\d+\.json$/.test(entry.name)
            )
                files.push(path);
        }
    };
    visit(lot);
    const unreadable: string[] = [];
    for (const file of files) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(readFileSync(file, "utf8"));
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            unreadable.push(file);
            continue;
        }
        if (
            !isRecord(parsed) ||
            !Array.isArray(parsed.page) ||
            parsed.page.length === 0
        )
            continue;
        const first: unknown = parsed.page[0];
        if (!isRecord(first) || first._id !== invocationId) continue;
        const payloads = parsed.payloads;
        assert(
            Array.isArray(payloads),
            `Replay invocation ${invocationId} has no request payload`,
        );
        const requestPayload = payloads.find(
            (entry: unknown) => isRecord(entry) && entry.part === "request",
        );
        assert(
            isRecord(requestPayload) && typeof requestPayload.json === "string",
            `Replay invocation ${invocationId} has no request payload`,
        );
        const retained: unknown = JSON.parse(requestPayload.json);
        assert(
            isRecord(retained) && isRecord(retained.input),
            "Replay retained request is invalid",
        );
        const input = retained.input;
        assert(
            typeof input.model === "string" &&
                input.model.length > 0 &&
                Array.isArray(input.messages),
            "Replay retained request is invalid",
        );
        return input;
    }
    // An unreadable export may hold the invocation, so a bare "not found" would be untrue.
    throw new Error(
        unreadable.length
            ? `Replay invocation ${invocationId} not found; unreadable evidence files: ${unreadable.join(", ")}`
            : `Replay invocation not found: ${invocationId}`,
    );
}

function readRetainedRevision(
    campaignRoot: string,
    model: string,
): { revisionId: string; catalogId?: string } {
    const path = join(campaignRoot, "model-readiness.json");
    assert(existsSync(path), `Replay model readiness not found: ${path}`);
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    assert(
        isRecord(parsed) && Array.isArray(parsed.prepared),
        "Replay model readiness is invalid",
    );
    const candidates = parsed.prepared.filter(
        (entry: unknown): entry is Record<string, unknown> =>
            isRecord(entry) &&
            entry.model === model &&
            typeof entry.revisionId === "string",
    );
    assert(
        candidates.length > 0,
        `Replay catalogue revision missing for model ${model}`,
    );
    const revisionIds = new Set(
        candidates.map((entry) => entry.revisionId as string),
    );
    assert(
        revisionIds.size === 1,
        `Replay catalogue revision is ambiguous for model ${model}`,
    );
    const [first] = candidates;
    assert(first);
    return {
        revisionId: first.revisionId as string,
        ...(typeof first.catalogId === "string"
            ? { catalogId: first.catalogId }
            : {}),
    };
}

async function resolveApiKey(deps: ReplayDeps): Promise<string> {
    if (deps.apiKey !== undefined) return deps.apiKey;
    if (deps.resolveApiKey) return deps.resolveApiKey() ?? "";
    const { reviewerSetting } = await import("./campaign-review.ts");
    return reviewerSetting("OPENROUTER_API_KEY") ?? "";
}

export async function runReplay(
    specPath: string,
    deps: ReplayDeps = {},
): Promise<ReplayResult> {
    const log = deps.log ?? ((line: string) => console.log(line));
    const fetchFn = deps.fetch ?? globalThis.fetch;
    const resolvedSpecPath = resolve(specPath);
    const spec: ReplaySpec = specSchema.parse(
        JSON.parse(readFileSync(resolvedSpecPath, "utf8")),
    );
    const lot = resolve(spec.lot);
    const retained = findRetainedRequest(lot, spec.invocationId);
    const model = retained.model as string;

    const editedBodies = new Map<string, Record<string, unknown>>();
    for (const variant of spec.variants)
        editedBodies.set(variant.id, applyEdits(retained, variant.edits));

    const apiKey = await resolveApiKey(deps);
    assert(
        apiKey.trim().length > 0,
        "Replay provider key absent: OPENROUTER_API_KEY is required",
    );

    const campaignRoot = dirname(dirname(lot));
    const retainedRevision = readRetainedRevision(campaignRoot, model);
    assert(deps.lookupModel, "Replay catalogue lookup unavailable");
    const catalogue = await deps.lookupModel({
        ...retainedRevision,
    });
    assert(
        catalogue?.descriptor,
        `Replay catalogue revision missing for model ${model}`,
    );
    assert.equal(
        catalogue.revisionId,
        retainedRevision.revisionId,
        `Replay catalogue revision not found for model ${model}`,
    );
    assert.equal(
        catalogue.model,
        model,
        `Replay catalogue model changed for model ${model}`,
    );
    assert(
        retainedRevision.catalogId === undefined ||
            catalogue.catalogId === retainedRevision.catalogId,
        `Replay catalogue revision belongs to another catalogue for model ${model}`,
    );

    const route: ModelRoute = {
        model: catalogue.model,
        ...(catalogue.provider ? { provider: catalogue.provider } : {}),
        ...(catalogue.reasoningEffort
            ? { reasoningEffort: catalogue.reasoningEffort }
            : {}),
        ...(catalogue.reasoningEnabled !== undefined
            ? { reasoningEnabled: catalogue.reasoningEnabled }
            : {}),
        descriptor: catalogue.descriptor,
    };

    const reserves = new Map<string, number>();
    for (const variant of spec.variants) {
        const body = editedBodies.get(variant.id);
        assert(body, `Replay variant body missing: ${variant.id}`);
        reserves.set(
            variant.id,
            validateAndReserveRelayRequest(body, route).reserveUsd,
        );
    }

    const specHash = hashCanonical(spec);
    const criterionHash = hashCanonical(spec.criterion);
    const requestHash = hashCanonical(retained);
    const replayName =
        basename(resolvedSpecPath, extname(resolvedSpecPath)) || "replay";
    const root = join(lot, "replays", replayName);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const journal = openQualificationJournal(root, {
        kind: "model_call_replay",
        specHash,
        criterionHash,
        invocationId: spec.invocationId,
        requestHash,
        revisionId: retainedRevision.revisionId,
    });

    const finished = new Map<string, FinishedRecord>();
    for (const entry of journal.results()) {
        if (typeof entry.scenario !== "string") continue;
        finished.set(entry.scenario, {
            classification:
                typeof entry.classification === "string"
                    ? entry.classification
                    : "refused",
            ...(typeof entry.costUsd === "number"
                ? { costUsd: entry.costUsd }
                : {}),
            ...(typeof entry.reserveUsd === "number"
                ? { reserveUsd: entry.reserveUsd }
                : {}),
            ...(typeof entry.term === "string" ? { term: entry.term } : {}),
            ...(typeof entry.sentence === "string"
                ? { sentence: entry.sentence }
                : {}),
            ...(Array.isArray(entry.tools)
                ? {
                      tools: entry.tools.filter(
                          (tool): tool is string => typeof tool === "string",
                      ),
                  }
                : {}),
            ...(Array.isArray(entry.calls)
                ? {
                      calls: entry.calls.filter(
                          (call): call is ExtractedToolCall =>
                              isRecord(call) &&
                              typeof call.name === "string" &&
                              typeof call.arguments === "string",
                      ),
                  }
                : {}),
            ...(typeof entry.text === "string" ? { text: entry.text } : {}),
        });
    }

    const progressPath = join(root, "progress.jsonl");
    if (existsSync(progressPath)) {
        for (const line of readFileSync(progressPath, "utf8")
            .split("\n")
            .filter(Boolean)) {
            const entry: unknown = JSON.parse(line);
            if (
                !isRecord(entry) ||
                entry.event !== "started" ||
                typeof entry.scenario !== "string"
            )
                continue;
            const key = entry.scenario;
            if (finished.has(key)) continue;
            const variantId = key.split("/")[0] ?? "";
            const reserveUsd = reserves.get(variantId) ?? 0;
            const record: FinishedRecord = {
                classification: "uncertain",
                costUsd: reserveUsd,
                reserveUsd,
            };
            journal.finish(key, record);
            finished.set(key, record);
        }
    }

    let budgetedUsd = [...finished.values()].reduce(
        (sum, record) => sum + (record.costUsd ?? 0),
        0,
    );
    let dispatched = finished.size;
    let budgetStopped = false;
    const notRun = new Set<string>();

    for (const variant of spec.variants) {
        const editedBody = editedBodies.get(variant.id) as Record<
            string,
            unknown
        >;
        for (let sample = 0; sample < spec.samples; sample++) {
            const key = `${variant.id}/${sample}`;
            if (finished.has(key)) continue;
            if (budgetStopped) {
                notRun.add(key);
                continue;
            }
            let reserveUsd: number;
            try {
                reserveUsd = validateAndReserveRelayRequest(editedBody, route, {
                    calls: dispatched,
                    budgetedUsd,
                    maximumCostUsd: spec.limit.costUsd,
                }).reserveUsd;
            } catch (error) {
                if (
                    error instanceof Error &&
                    error.message.includes(
                        "Authorized aggregate ceiling reached",
                    )
                ) {
                    budgetStopped = true;
                    notRun.add(key);
                    continue;
                }
                throw error;
            }
            journal.begin(key);
            dispatched++;
            const response = await fetchFn(
                "https://openrouter.ai/api/v1/chat/completions",
                {
                    method: "POST",
                    headers: {
                        authorization: `Bearer ${apiKey}`,
                        "content-type": "application/json",
                    },
                    body: JSON.stringify(editedBody),
                    redirect: "error",
                },
            );
            const raw = await response.text();
            const variantRoot = join(root, variant.id);
            mkdirSync(variantRoot, { recursive: true, mode: 0o700 });
            writeFileSync(join(variantRoot, `${sample}.sse`), raw, {
                mode: 0o600,
            });

            const facts = sseFacts(response.ok ? raw : "");
            const { text, toolNames, calls } = extractReply(
                response.ok ? raw : "",
            );
            let classification: string;
            let term: string | undefined;
            let sentence: string | undefined;
            if (
                !response.ok ||
                !facts.terminal ||
                !facts.done ||
                facts.invalidFrame ||
                facts.billingConflict
            ) {
                classification = "refused";
            } else if (toolNames.length > 0) {
                classification = "tool_call";
            } else if (variant.probe) {
                classification = "probe";
            } else {
                classification = "passed";
                for (const forbidden of spec.criterion.forbidden) {
                    if (text.toLowerCase().includes(forbidden.toLowerCase())) {
                        classification = "failed";
                        term = forbidden;
                        sentence = sentenceContaining(text, forbidden);
                        break;
                    }
                }
                if (classification === "passed") {
                    for (const required of spec.criterion.required) {
                        if (
                            !text.toLowerCase().includes(required.toLowerCase())
                        ) {
                            classification = "failed";
                            term = required;
                            sentence = "";
                            break;
                        }
                    }
                }
            }
            const costUsd =
                facts.cost !== undefined && !facts.billingConflict
                    ? facts.cost
                    : reserveUsd;
            const record: FinishedRecord = {
                classification,
                costUsd,
                reserveUsd,
                ...(toolNames.length > 0 ? { tools: toolNames } : {}),
                ...(calls.length > 0 ? { calls } : {}),
                ...(term !== undefined ? { term } : {}),
                ...(sentence !== undefined ? { sentence } : {}),
                text,
            };
            journal.finish(key, record);
            finished.set(key, record);
            budgetedUsd += costUsd;
        }
    }

    const variants: Record<string, ReplayVariantResult> = {};
    let totalCostUsd = 0;
    for (const variant of spec.variants) {
        const counts: ReplayCounts = {
            passed: 0,
            failed: 0,
            tool_call: 0,
            refused: 0,
            uncertain: 0,
            not_run: 0,
        };
        const failures: ReplayVariantResult["failures"] = [];
        const replies: string[] = [];
        const toolCalls: ReplayVariantResult["toolCalls"] = [];
        let costUsd = 0;
        for (let sample = 0; sample < spec.samples; sample++) {
            const key = `${variant.id}/${sample}`;
            if (notRun.has(key)) {
                counts.not_run++;
                continue;
            }
            const record = finished.get(key);
            if (!record) {
                counts.not_run++;
                continue;
            }
            costUsd += record.costUsd ?? 0;
            if (record.classification === "passed") counts.passed++;
            else if (record.classification === "failed") counts.failed++;
            else if (record.classification === "tool_call") counts.tool_call++;
            else if (record.classification === "refused") counts.refused++;
            else if (record.classification === "uncertain") counts.uncertain++;
            if (record.classification === "failed")
                failures.push({
                    sample,
                    term: record.term ?? "",
                    sentence: record.sentence ?? "",
                });
            if (record.tools && record.tools.length > 0)
                toolCalls.push({
                    sample,
                    tools: record.tools,
                    calls: record.calls ?? [],
                });
            const replyPath = join(root, variant.id, `${sample}.sse`);
            if (existsSync(replyPath)) replies.push(replyPath);
        }
        const judged = counts.passed + counts.failed;
        variants[variant.id] = {
            samples: spec.samples,
            counts,
            failureRate: judged > 0 ? counts.failed / judged : null,
            costUsd,
            failures,
            replies,
            toolCalls,
        };
        totalCostUsd += costUsd;
    }

    const result: ReplayResult = {
        specHash,
        criterionHash,
        invocationId: spec.invocationId,
        model,
        totalCostUsd,
        variants,
    };
    writeFileSync(
        join(root, "result.json"),
        `${JSON.stringify(result, null, 2)}\n`,
        { mode: 0o600 },
    );
    writeReplayReading({
        replayRoot: root,
        request: retained,
        variants: spec.variants.map(({ id, edits }) => ({
            id,
            edits,
            replies: variants[id]?.replies ?? [],
        })),
    });
    for (const variant of spec.variants) {
        const summary = variants[variant.id];
        assert(summary);
        const judged = summary.counts.passed + summary.counts.failed;
        log(
            `${variant.id}  failed ${summary.counts.failed}/${judged}  tool_call ${summary.counts.tool_call}  refused ${summary.counts.refused}  $${summary.costUsd.toFixed(6)}`,
        );
    }
    return result;
}
