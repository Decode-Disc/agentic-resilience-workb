import { api } from "@convex/_generated/api";
import { useQuery } from "convex/react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
    type AnalystCapability,
    analystReadinessWarning,
} from "@/lib/presentation/workbench";

/** Calm warning shown only when a capability this surface needs is blocked. */
export function DeploymentReadinessWarning({
    needed,
    enabled = true,
    className,
}: {
    /** Capability keys this surface depends on. */
    needed: ReadonlyArray<AnalystCapability>;
    enabled?: boolean;
    className?: string;
}) {
    const readiness = useQuery(
        api.deploymentReadiness.analyst,
        enabled ? {} : "skip",
    );
    const warning = analystReadinessWarning(readiness, needed);
    if (!warning) return null;
    return (
        <Alert className={className}>
            <AlertTitle>{warning.title}</AlertTitle>
            <AlertDescription>{warning.description}</AlertDescription>
        </Alert>
    );
}
