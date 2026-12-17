import type { documentaryRefusals } from "@convex/domain/documentaryRefusals";
import type { sourcesRefusals } from "@convex/domain/sourcesRefusals";
import type { validationRefusals } from "@convex/domain/validationRefusals";
import type { workbenchRefusals } from "@convex/domain/workbenchRefusals";
import type { commonRefusals } from "./commonRefusals";
import type { InternalExecutionCode } from "./internalExecutionCodes";
import type { RefusalCatalogCode } from "./refusalCatalog";

/**
 * Type-only union of every catalogued model-facing refusal code across all five
 * owning catalogs. Importing this module adds zero runtime code to Tier 1 bundles.
 */
export type CatalogRefusalCode =
    | RefusalCatalogCode<typeof commonRefusals>
    | RefusalCatalogCode<typeof documentaryRefusals>
    | RefusalCatalogCode<typeof workbenchRefusals>
    | RefusalCatalogCode<typeof sourcesRefusals>
    | RefusalCatalogCode<typeof validationRefusals>;

/** Union of all legal codes for `executionError` and `sourcePreparationError`. */
export type ExecutionErrorCode = CatalogRefusalCode | InternalExecutionCode;

export type { InternalExecutionCode };
