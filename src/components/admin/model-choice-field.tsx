import { api } from "@convex/_generated/api";
import { useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { type RefObject, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { convexErrorCode } from "@/lib/convex-error";

type AvailableModel = FunctionReturnType<
    typeof api.modelConfigurationActions.available
>[number];

type LoadState =
    | { kind: "loading" }
    | { kind: "ready"; options: AvailableModel[] }
    | { kind: "failed" }
    | { kind: "missing_key" };

/** The allowed model choice in add mode, with its own loading, failure and retry states. */
export function ModelChoiceField({
    value,
    disabled,
    focusTargetRef,
    onSelect,
}: {
    value: string;
    disabled: boolean;
    focusTargetRef: RefObject<HTMLInputElement | null>;
    onSelect: (option: AvailableModel) => void;
}) {
    const available = useAction(api.modelConfigurationActions.available);
    const catalogue = useQuery(api.modelConfiguration.list, {});
    const [state, setState] = useState<LoadState>({ kind: "loading" });
    useEffect(() => {
        if (state.kind !== "loading") return;
        let cancelled = false;
        void (async () => {
            try {
                const models = await available({});
                if (!cancelled) setState({ kind: "ready", options: models });
            } catch (error) {
                if (!cancelled)
                    setState(
                        convexErrorCode(error) === "missing_configuration"
                            ? { kind: "missing_key" }
                            : { kind: "failed" },
                    );
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [available, state.kind]);
    const retry = () => {
        focusTargetRef.current?.focus();
        setState({ kind: "loading" });
    };
    if (state.kind === "failed" || state.kind === "missing_key")
        return (
            <div className="space-y-2">
                <p role="alert" className="text-sm text-destructive">
                    {state.kind === "missing_key"
                        ? "Add the OpenRouter key to the server settings to list models."
                        : "The models could not be read from OpenRouter."}
                </p>
                <Button type="button" variant="outline" onClick={retry}>
                    Try again
                </Button>
            </div>
        );
    if (state.kind === "loading" || catalogue === undefined)
        return (
            <Select disabled value={value}>
                <SelectTrigger
                    id="catalog-model"
                    className="w-full"
                    aria-label="OpenRouter model"
                    aria-describedby="catalog-model-help">
                    <SelectValue>Loading models…</SelectValue>
                </SelectTrigger>
            </Select>
        );
    const saved = new Set(catalogue.models.map((entry) => entry.model));
    // Saving adds the chosen model to the catalogue before its check ends, and a refused one stays there.
    const options = state.options.filter(
        (option) => option.model === value || !saved.has(option.model),
    );
    if (!options.length)
        return (
            <p className="text-sm text-muted-foreground">
                Every model your OpenRouter rules allow is already in the
                catalogue.
            </p>
        );
    return (
        <Select
            value={value}
            disabled={disabled}
            items={options.map((option) => ({
                value: option.model,
                label: option.name,
            }))}
            onValueChange={(next) => {
                const option = options.find((entry) => entry.model === next);
                if (option) onSelect(option);
            }}>
            <SelectTrigger
                id="catalog-model"
                className="w-full"
                aria-label="OpenRouter model"
                aria-describedby="catalog-model-help">
                <SelectValue>
                    {options.find((option) => option.model === value)?.name ??
                        "Choose model"}
                </SelectValue>
            </SelectTrigger>
            <SelectContent
                alignItemWithTrigger={false}
                className="w-(--anchor-width)">
                {options.map((option) => (
                    <SelectItem key={option.model} value={option.model}>
                        <span className="flex min-w-0 flex-col">
                            <span>{option.name}</span>
                            <span className="truncate text-xs font-normal text-muted-foreground">
                                {option.model}
                            </span>
                        </span>
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}
