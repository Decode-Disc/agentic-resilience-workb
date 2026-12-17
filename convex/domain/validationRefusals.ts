import { defineRefusalCatalog } from "@convex/execution/refusalCatalog";

/** Validation-agent fixture refusal codes. */
export const validationRefusals = defineRefusalCatalog({
    invalid_fixture: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The fixture input is invalid, so no fixture operation was admitted. Supply values within the fixture contract and retry.",
    },
    fixture_result_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The fixture result does not match the requested fixture value and was not adopted. Inspect the retained fixture result before retrying.",
    },
    validation_index_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The fixture index is outside the admitted fixture values, so no value was read. Select an index from the fixture scope.",
    },
    validation_result_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The validation result does not satisfy the fixture contract and was not adopted. Inspect the retained fixture state before retrying.",
    },
    fixture_value_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The fixture value is outside the safe integer range allowed by the validation contract. Supply a valid fixture input.",
    },
    validation_scope_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The delegated validation scope is outside the allowed fixture bounds, so no child mission was started. Supply a valid scope and retry.",
    },
});
