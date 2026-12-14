import { api } from "@convex/_generated/api";
import {
    ArrowRight01Icon,
    InformationCircleIcon,
} from "@hugeicons/core-free-icons";
import { useQuery } from "convex/react";
import { useState } from "react";
import Icon from "@/components/icon";
import {
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
    type AnalystCapability,
    analystReadinessWarning,
} from "@/lib/presentation/workbench";

/** Quiet one-line heads-up shown only when a capability this surface needs is blocked. */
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
    const [open, setOpen] = useState(false);
    if (!warning) return null;
    return (
        <Collapsible open={open} onOpenChange={setOpen} className={className}>
            <CollapsibleTrigger
                render={<button type="button" />}
                className="group inline-flex items-center gap-1.5 rounded-sm text-left text-xs text-muted-foreground outline-none hover:text-foreground hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring/50">
                <Icon iconNode={InformationCircleIcon} className="size-3.5" />
                <span>{warning.title}</span>
                <Icon
                    iconNode={ArrowRight01Icon}
                    className="size-3 transition-transform group-aria-expanded:rotate-90 motion-reduce:transition-none"
                />
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-1 pl-5 text-xs text-muted-foreground">
                {warning.description}
            </CollapsibleContent>
        </Collapsible>
    );
}
