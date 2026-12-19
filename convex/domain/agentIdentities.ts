/** Display identity for an analytical or conversational agent, independent of execution providers. */
export type AgentIdentity = { readonly id: string; readonly name: string };

/** Canonical registry of agent display identities shared across Convex definitions and UI surfaces. */
export const AGENT_IDENTITIES = {
    workbench: { id: "workbench", name: "Research partner" },
    sources: { id: "sources", name: "Source researcher" },
    investigation: { id: "investigation", name: "Investigator" },
    synthesis: { id: "synthesis", name: "Synthesist" },
} as const satisfies Record<string, AgentIdentity>;

export type AgentIdentityId = keyof typeof AGENT_IDENTITIES;

/** Returns the canonical display name for a registered agent identity. */
export function agentName(id: AgentIdentityId): string {
    return AGENT_IDENTITIES[id].name;
}

/** Canonical display names of the research phases, shared by model input and UI surfaces. */
const PHASE_NAMES = {
    framing: "Framing",
    sourcePreparation: "Source preparation",
    investigation: "Investigation",
    synthesis: "Synthesis",
} as const;

export type PhaseId = keyof typeof PHASE_NAMES;

/** Returns the canonical display name for a research phase. */
export function phaseName(id: PhaseId): string {
    return PHASE_NAMES[id];
}
