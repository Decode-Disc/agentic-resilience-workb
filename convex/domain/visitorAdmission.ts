import type { Doc } from "@convex/_generated/dataModel";

/** Admission requires both an active visitor and the invitation claimed by that visitor. */
export function isAdmitted(
    visitor: Doc<"visitors"> | null,
    invitation: Doc<"invitations"> | null,
): visitor is Doc<"visitors"> {
    return (
        visitor?.status === "active" &&
        invitation?.status === "claimed" &&
        visitor.invitationId === invitation._id &&
        invitation.claimedByVisitorId === visitor._id
    );
}
