import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Reads a retained campaign artifact, translating parse failures into one typed refusal. */
export function readCampaignJson(path: string) {
    try {
        return JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
        throw new Error("Retained campaign data is invalid", { cause: error });
    }
}

/** Writes a retained campaign artifact with the shared owner-only mode. */
export function saveCampaignJson(root: string, name: string, value: unknown) {
    writeFileSync(
        join(root, `${name}.json`),
        `${JSON.stringify(value, null, 2)}\n`,
        { mode: 0o600 },
    );
}
