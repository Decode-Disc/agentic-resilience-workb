import { ConversationWorkMark } from "@/components/chat/conversation-activity";
import { FaviconAvatar, parseFaviconUrl } from "@/components/favicon-avatar";
import type { ProgramStep } from "@/lib/presentation/workbench";
import styles from "./program-preparation.module.css";

/** The recorded work behind a research program, shown in the program's own place until its reply arrives. */
export function ProgramPreparation({
    steps,
}: {
    steps: readonly ProgramStep[];
}) {
    return (
        <ol className={styles.steps} aria-label="Work on the research program">
            {steps.map(({ id, label, state, subject, url }) => {
                const site = url && parseFaviconUrl(url)?.hostname;
                return (
                    <li key={id} data-state={state}>
                        <ConversationWorkMark state={state} />
                        <span className={styles.text}>
                            <span className={styles.label}>{label}</span>
                            {(subject || site) && (
                                <span className={styles.subject}>
                                    {url && (
                                        <FaviconAvatar
                                            canonicalUrl={url}
                                            size="xs"
                                        />
                                    )}
                                    {subject && (
                                        <span
                                            className={styles.name}
                                            title={subject}>
                                            {subject}
                                        </span>
                                    )}
                                    {site && (
                                        <span className={styles.site}>
                                            {site.replace(/^www\./, "")}
                                        </span>
                                    )}
                                </span>
                            )}
                        </span>
                    </li>
                );
            })}
        </ol>
    );
}
