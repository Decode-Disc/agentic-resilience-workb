import type { Server } from "node:http";
/** Persisted events emitted by the retained qualification relay. */
export type RelayEvent = {
    event: string;
    scenario?: string;
    call?: number;
    generationId?: string;
    cost?: number;
    reserveUsd?: number;
    outcome?: string;
    retryable?: boolean;
    retryAfterAt?: number;
};
export function createQualificationRelay(
    root: string,
    key: string | undefined,
    providerFetch?: typeof fetch,
): Server;
export function readRelayContinuation(root: string): {
    safe: boolean;
    reason: string | null;
};
export function readLedger(root: string): RelayEvent[] | null;
export function readRelayFault(
    root: string,
    scenario: string,
    event: string,
): "applied" | "unreachable" | "missing";

/** Observable provider facts parsed from a retained OpenRouter SSE stream. */
export type RelaySseFacts = {
    usage: unknown;
    cost: number | undefined;
    generationId: string | undefined;
    provider: string | undefined;
    terminal: boolean;
    done: boolean;
    invalidFrame: boolean;
    billingConflict: boolean;
};
export function sseFacts(body: string): RelaySseFacts;

export function validateAndReserveRelayRequest(
    payload: Record<string, unknown>,
    route: import("../../../convex/integrations/modelRouting").ModelRoute,
    limits?: {
        maximumRequests?: number;
        calls: number;
        budgetedUsd: number;
        maximumCostUsd: number;
    },
): { reservedOutputTokens: number; reserveUsd: number };
