import { expect, test } from "vitest";

test("flags shared internals in selectors while allowing layout custom properties", async () => {
    const { findConversationSelectors } = await import(
        "../../../scripts/check-conversation-styles.ts"
    );
    const violating = `
        @media (max-width: 760px) {
            .screen :is([data-slot="conversation-thread"], .chat-reference) {
                [data-slot='prompt-composer-input'],
                [data-slot^=agent-question],
                [data-slot="message-content"],
                [class~="chat-context"],
                [data-composer-placement] {
                    padding: 0;
                }
            }
        }
    `;
    expect(
        findConversationSelectors(violating).map(({ selector }) => selector),
    ).toEqual([
        '[data-slot="conversation-thread"]',
        ".chat-reference",
        "[data-slot='prompt-composer-input']",
        "[data-slot^=agent-question]",
        '[data-slot="message-content"]',
        '[class~="chat-context"]',
        "[data-composer-placement]",
    ]);

    const allowed = `
        /* .chat-reference is owned by the conversation. */
        .screen {
            --chat-lane: min(48rem, 100%);
            --conversation-dock-bottom: 12px;
            width: var(--chat-lane);
            content: '[data-slot="conversation-thread"]';
        }
    `;
    expect(findConversationSelectors(allowed)).toEqual([]);
});
