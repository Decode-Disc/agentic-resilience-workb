import { api } from "@convex/_generated/api";
import {
    ArrowRight01Icon,
    InformationCircleIcon,
} from "@hugeicons/core-free-icons";
import { useQuery } from "convex/react";
import { useState } from "react";
import Icon from "@/components/icon";
import { Button } from "@/components/ui/button";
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
                render={<Button type="button" variant="ghost" size="sm" />}
                className="group h-auto w-full justify-start gap-1.5 px-0 text-left font-normal text-muted-foreground hover:bg-transparent hover:text-foreground">
                <Icon iconNode={InformationCircleIcon} className="size-4" />
                <span className="flex-1">{warning.title}</span>
                <Icon
                    iconNode={ArrowRight01Icon}
                    className="size-3.5 transition-transform group-aria-expanded:rotate-90 motion-reduce:transition-none"
                />
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-1 pl-6 text-sm text-muted-foreground">
                {warning.description}
            </CollapsibleContent>
        </Collapsible>
    );
}
