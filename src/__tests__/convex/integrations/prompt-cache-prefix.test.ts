import {
    PI_STATE_SECTION,
    preparePiModelPayload,
} from "@convex/integrations/modelInput";
import {
    applicationNotice,
    outgoingRequest,
} from "@convex/integrations/piModelAdapter";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { assert, expect, test } from "vitest";
import {
    nativePiFixtureModel,
    nativePiFixtureProvider,
    nativePiFixtureRoute,
    nativeTextReply,
} from "@/__tests__/setup/pi-native";

type Messages = Parameters<typeof normalizeContext>[0]["messages"];
type WireMessage = { role: string; content: unknown };

const user = (content: string) => ({
    role: "user" as const,
    content,
    timestamp: 0,
});
const firstNotice = applicationNotice("\nA source was captured.");
const secondNotice = applicationNotice(" required mission context changed.");
const conversation: Messages = [
    user("Prepare the sources."),
    user(firstNotice),
    user(secondNotice),
];

/** The conversation a provider receives, without the cache marker that Pi moves to its last message. */
async function sentConversation(
    model: string,
    messages: Messages,
): Promise<WireMessage[]> {
    const fixtureModel = nativePiFixtureModel;
    assert(fixtureModel);
    const outgoing = outgoingRequest({ ...fixtureModel, id: model }, [
        {
            role: "system",
            content: "",
            sections: {
                instructions: "Work from the dossier.",
                [PI_STATE_SECTION]: "{}",
            },
            timestamp: 0,
        },
        ...messages,
    ]);
    let body: string | undefined;
    await nativePiFixtureProvider
        .streamSimple(
            outgoing.model,
            normalizeContext({ messages: outgoing.messages }),
            {
                apiKey: "fixture-only",
                fetch: async (_url, init) => {
                    body = String(init?.body);
                    return nativeTextReply("Done.");
                },
                onPayload: (payload) =>
                    preparePiModelPayload(payload as object, {
                        ...nativePiFixtureRoute,
                        model,
                    }).payload,
            },
        )
        .result();
    assert(body);
    const sent: WireMessage[] = JSON.parse(body).messages;
    return sent
        .filter(({ role }) => role !== "system")
        .map(({ role, content }) => ({
            role,
            content: Array.isArray(content)
                ? content.map(({ text }) => text).join("|")
                : content,
        }));
}

test.each([
    "anthropic/claude-haiku-5.5",
    nativePiFixtureRoute.model,
])("%s receives consecutive application notices as one message, apart from the analyst's", async (model) => {
    expect(
        await sentConversation(model, [
            ...conversation,
            user("Focus on billing."),
        ]),
    ).toEqual([
        { role: "user", content: "Prepare the sources." },
        { role: "user", content: `${firstNotice}\n\n${secondNotice}` },
        { role: "user", content: "Focus on billing." },
    ]);
});

test.each([
    ["empty", fauxAssistantMessage([])],
    [
        "interrupted",
        fauxAssistantMessage("Reading the", { stopReason: "aborted" }),
    ],
])("an %s turn, which no provider receives, does not split application notices", async (_, turn) => {
    expect(
        await sentConversation(nativePiFixtureRoute.model, [
            user("Prepare the sources."),
            user(firstNotice),
            turn,
            user(secondNotice),
        ]),
    ).toEqual([
        { role: "user", content: "Prepare the sources." },
        { role: "user", content: `${firstNotice}\n\n${secondNotice}` },
    ]);
});

test("a delivered reply keeps the notices around it apart", async () => {
    expect(
        await sentConversation(nativePiFixtureRoute.model, [
            user(firstNotice),
            fauxAssistantMessage("Noted."),
            user(secondNotice),
        ]),
    ).toEqual([
        { role: "user", content: firstNotice },
        { role: "assistant", content: "Noted." },
        { role: "user", content: secondNotice },
    ]);
});
