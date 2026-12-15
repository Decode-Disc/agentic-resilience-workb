import { fireEvent, screen, within } from "@testing-library/react";

type Scope = Pick<typeof screen, "getByRole">;

/** The first row of a prepared research program, which starts folded like every other question. */
export function firstQuestionRow(scope: Scope = screen) {
    const [row] = within(
        scope.getByRole("list", { name: "Research questions" }),
    ).getAllByRole("button");
    if (!row) throw new Error("The program has no question row");
    return row;
}

/** Opens the first question, as the analyst does before reading or editing it. */
export function openFirstQuestion(scope: Scope = screen) {
    fireEvent.click(firstQuestionRow(scope));
}
