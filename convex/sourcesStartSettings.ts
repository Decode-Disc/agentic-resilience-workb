import { v } from "convex/values";
import { validate } from "convex-helpers/validators";
import {
    requiredPositiveInteger,
    SOURCES_ENVELOPE_MAX_ACQUISITIONS,
    SOURCES_ENVELOPE_MAX_COUNT,
} from "./resourcePolicy.ts";

export const sourcesEnvelopeValidator = v.object({
    version: v.literal(1),
    maxNeeds: v.number(),
    initialSearches: v.number(),
    complementSearches: v.number(),
    acquisitions: v.number(),
    controls: v.number(),
});

/** Deployment settings shared by Start admission and live qualification preflight. */
export const SOURCES_START_SETTINGS = {
    SOURCES_PREPARATION_WINDOW_MINUTES: (value: string | undefined) => {
        try {
            const minutes = requiredPositiveInteger(
                value,
                "Sources preparation window",
                Number.MAX_SAFE_INTEGER,
            );
            if (minutes === undefined) return undefined;
            const windowMs = minutes * 60_000;
            return Number.isSafeInteger(windowMs) ? windowMs : undefined;
        } catch {
            return undefined;
        }
    },
    SOURCES_MISSION_ENVELOPE: (setting: string | undefined) => {
        let value: unknown;
        try {
            value = JSON.parse(setting ?? "null");
        } catch {
            return undefined;
        }
        if (
            !validate(sourcesEnvelopeValidator, value) ||
            Object.entries(value).some(
                ([key, count]) =>
                    key !== "version" &&
                    (!Number.isSafeInteger(count) ||
                        count < 1 ||
                        count > SOURCES_ENVELOPE_MAX_COUNT),
            ) ||
            value.acquisitions > SOURCES_ENVELOPE_MAX_ACQUISITIONS
        )
            return undefined;
        return value;
    },
};
