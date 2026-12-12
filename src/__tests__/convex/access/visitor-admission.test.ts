import type { Doc, Id } from "@convex/_generated/dataModel";
import { isAdmitted } from "@convex/domain/visitorAdmission";
import { expect, test } from "vitest";

const visitor: Doc<"visitors"> = {
    _id: "visitor" as Id<"visitors">,
    _creationTime: 1,
    authUserId: "user" as Id<"users">,
    invitationId: "invitation" as Id<"invitations">,
    role: "analyst",
    status: "active",
    analysesReserved: 0,
    admittedAt: 1,
};
const invitation: Doc<"invitations"> = {
    _id: visitor.invitationId,
    _creationTime: 1,
    slotKey: "analyst-1",
    role: "analyst",
    codeDigest: "test",
    status: "claimed",
    claimedByVisitorId: visitor._id,
    createdAt: 1,
};

test.each([
    { name: "missing visitor", visitor: null, invitation, admitted: false },
    { name: "missing invitation", visitor, invitation: null, admitted: false },
    {
        name: "revoked visitor",
        visitor: { ...visitor, status: "revoked" as const },
        invitation,
        admitted: false,
    },
    {
        name: "unclaimed invitation",
        visitor,
        invitation: { ...invitation, status: "available" as const },
        admitted: false,
    },
    {
        name: "another claimant",
        visitor,
        invitation: {
            ...invitation,
            claimedByVisitorId: "other" as Id<"visitors">,
        },
        admitted: false,
    },
    {
        name: "visitor linked elsewhere",
        visitor: { ...visitor, invitationId: "other" as Id<"invitations"> },
        invitation,
        admitted: false,
    },
    { name: "matching claim", visitor, invitation, admitted: true },
])("admission: $name", ({ visitor, invitation, admitted }) => {
    expect(isAdmitted(visitor, invitation)).toBe(admitted);
});
