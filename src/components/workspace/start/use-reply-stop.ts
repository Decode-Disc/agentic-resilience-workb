import { useEffect, useRef, useState } from "react";

/** How long the interface says "Stopping…" before offering Stop again. */
const STOP_ACKNOWLEDGEMENT_MS = 10_000;

/**
 * Stops the reply the analyst is waiting for, wherever it stands: a message not yet
 * admitted is withdrawn, and one admitted in the meantime has its turn stopped instead.
 */
export function useReplyStop({
    turnId,
    messageId,
    awaiting,
    stopTurn,
    withdraw,
    onFailure,
}: {
    turnId: string | undefined;
    /** The waiting message, once the server knows it. */
    messageId: string | undefined;
    /** Whether a reply is expected or under way. */
    awaiting: boolean;
    stopTurn: () => Promise<unknown>;
    /** Resolves to false when the message was admitted before it could be withdrawn. */
    withdraw: () => Promise<boolean>;
    onFailure: () => void;
}) {
    const [stopping, setStopping] = useState(false);
    const asked = useRef<{ id: string; turn: boolean }>(undefined);
    const actions = useRef({ stopTurn, withdraw, onFailure });
    actions.current = { stopTurn, withdraw, onFailure };
    useEffect(() => {
        if (!stopping) {
            asked.current = undefined;
            return;
        }
        if (!awaiting) {
            setStopping(false);
            return;
        }
        const target = turnId ?? messageId;
        if (!target || asked.current?.id === target) return;
        // The stopped turn has ended: whatever follows was not what the analyst stopped.
        if (asked.current?.turn) {
            setStopping(false);
            return;
        }
        asked.current = { id: target, turn: !!turnId };
        const { stopTurn, withdraw, onFailure } = actions.current;
        (turnId ? stopTurn() : withdraw()).catch(() => {
            setStopping(false);
            onFailure();
        });
    }, [stopping, awaiting, turnId, messageId]);
    useEffect(() => {
        if (!stopping) return;
        const timer = setTimeout(
            () => setStopping(false),
            STOP_ACKNOWLEDGEMENT_MS,
        );
        return () => clearTimeout(timer);
    }, [stopping]);
    return { stopping, stop: () => setStopping(true) };
}
