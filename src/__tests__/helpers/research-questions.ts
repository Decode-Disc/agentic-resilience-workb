import { fireEvent, screen, within } from "@testing-library/react";

type Scope = Pick<typeof screen, "getByRole">;

/** The first row of a prepared research program, which starts folded like every other question. */
export function firstQuestionRow(scope: Scope = screen) {
    return within(
        scope.getByRole("list", { name: "Research questions" }),
    ).getAllByRole("button")[0];
}

/** Opens the first question, as the analyst does before reading or editing it. */
export function openFirstQuestion(scope: Scope = screen) {
    fireEvent.click(firstQuestionRow(scope));
}
