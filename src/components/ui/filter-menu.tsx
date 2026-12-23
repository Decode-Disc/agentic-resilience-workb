import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import Icon from "@/components/icon";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface FilterMenuOption {
    id: string;
    label: string;
    /** Names the applied option in the trigger when its menu label is long. */
    short?: string;
    /** How many items the option keeps. */
    count?: number;
    /** Narrows the last option above it that is not nested; that option opens them in a submenu. */
    nested?: boolean;
}

const contentSize =
    "w-[max-content] min-w-[180px] max-w-[min(420px,calc(100vw-24px))]";

function OptionText({
    label,
    count,
}: Pick<FilterMenuOption, "label" | "count">) {
    return (
        <>
            <span className="flex-1">{label}</span>
            {count !== undefined && (
                <span className="text-muted-foreground tabular-nums">
                    {count}
                </span>
            )}
        </>
    );
}

function OptionItem({ id, label, count }: FilterMenuOption) {
    return (
        <DropdownMenuRadioItem value={id} closeOnClick>
            <OptionText label={label} count={count} />
        </DropdownMenuRadioItem>
    );
}

/** Each option with the ones that narrow it. */
function optionGroups(options: readonly FilterMenuOption[]) {
    const groups: { option: FilterMenuOption; within: FilterMenuOption[] }[] =
        [];
    for (const option of options) {
        const group = groups.at(-1);
        if (option.nested && group) group.within.push(option);
        else groups.push({ option, within: [] });
    }
    return groups;
}

/** A single-choice filter whose first option means no filtering. It stands out on the page background, like a field. */
export function FilterMenu({
    label,
    options,
    value,
    onChange,
}: {
    label: string;
    options: readonly FilterMenuOption[];
    value: string;
    onChange: (optionId: string) => void;
}) {
    const applied = options.slice(1).find((option) => option.id === value);
    const appliedText = applied && (applied.short ?? applied.label);
    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                aria-label={appliedText && `${label}: ${appliedText}`}
                render={
                    <Button
                        variant="outline"
                        size="sm"
                        data-applied={applied ? "" : undefined}
                        className="text-[13px] border-input-border bg-card shadow-xs hover:bg-[color-mix(in_oklab,var(--card),var(--foreground)_4%)] aria-expanded:bg-card data-applied:border-brand-purple/45 data-applied:bg-[color-mix(in_oklab,var(--brand-purple)_7%,var(--card))] dark:bg-card dark:hover:bg-[color-mix(in_oklab,var(--card),var(--foreground)_6%)] dark:data-applied:bg-[color-mix(in_oklab,var(--brand-purple)_14%,var(--card))]"
                    />
                }>
                {label}
                {applied && (
                    <span className="text-accent-foreground">
                        <span className="mr-1 text-muted-foreground"> · </span>
                        {appliedText}
                    </span>
                )}
                <Icon
                    iconNode={ArrowDown01Icon}
                    size={14}
                    data-icon="inline-end"
                />
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="start"
                sideOffset={6}
                className={contentSize}>
                <DropdownMenuRadioGroup
                    value={value}
                    onValueChange={(next) => onChange(String(next))}>
                    {optionGroups(options).map(({ option, within }) =>
                        within.length ? (
                            <DropdownMenuSub key={option.id}>
                                <DropdownMenuSubTrigger
                                    className="pr-2 data-applied:text-accent-foreground"
                                    data-applied={
                                        [option, ...within].some(
                                            ({ id }) => id === value,
                                        )
                                            ? ""
                                            : undefined
                                    }>
                                    <OptionText {...option} />
                                </DropdownMenuSubTrigger>
                                <DropdownMenuSubContent className={contentSize}>
                                    <OptionItem {...option} label="All" />
                                    {within.map((choice) => (
                                        <OptionItem
                                            key={choice.id}
                                            {...choice}
                                        />
                                    ))}
                                </DropdownMenuSubContent>
                            </DropdownMenuSub>
                        ) : (
                            <OptionItem key={option.id} {...option} />
                        ),
                    )}
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
