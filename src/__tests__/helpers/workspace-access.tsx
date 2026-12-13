import type { ReactNode } from "react";
import { InvitationAccessProvider } from "@/components/workspace/invitation-access-context";
import { fireEvent, render, screen, within } from "@testing-library/react";

export function submitWorkspaceAccessCode(
    code: string,
    accessCodeForm = screen.getByRole("form", {
        name: /Workspace access/i,
    }),
) {
    fireEvent.change(within(accessCodeForm).getByRole("textbox"), {
        target: { value: code },
    });
    fireEvent.submit(accessCodeForm);
}

export function renderWithInvitationAccess(component: ReactNode) {
    return render(
        <InvitationAccessProvider>{component}</InvitationAccessProvider>,
    );
}
