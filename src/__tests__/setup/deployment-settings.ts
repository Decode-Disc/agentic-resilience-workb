import { internal } from "@convex/_generated/api";
import type { sourcesEnvelopeValidator } from "@convex/sourcesStartSettings";
import type { publicContextAllowanceValidator } from "@convex/domain/workbenchContracts";
import type schema from "@convex/schema";
import type { Infer } from "convex/values";
import type { TestConvex } from "convex-test";

/** A partial administrator budget patch; absent fields keep the current effective value. */
export type DeploymentSettingsPatch = {
    publicContextBudget?: Infer<typeof publicContextAllowanceValidator>;
    sourcesEnvelope?: Infer<typeof sourcesEnvelopeValidator>;
    sourcesPreparationWindowMinutes?: number;
};

/** Writes the deployment settings singleton through the same validated internal mutation the E2E setup uses. */
export async function setDeploymentSettings(
    t: TestConvex<typeof schema>,
    settings: DeploymentSettingsPatch,
) {
    return t.mutation(internal.deploymentSettings.setForTest, { settings });
}
