import { MIN_HISTORY_SUMMARY_THRESHOLD_TOKENS } from "@convex/resourcePolicy";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const HELPER_COPY =
    "Older messages are replaced by a summary when a request grows past this size. Leave empty to summarize only when the model's window is nearly full.";
export const HISTORY_SUMMARY_WARNING_COPY =
    "Summarizing early can cost evidence: passages already read may be lost. About 50,000 to 70,000 tokens remain after a summary, so a size close to that range summarizes again every turn or two. A summary that reaches its own length limit stops the research.";
export const HISTORY_SUMMARY_TOO_HIGH_COPY =
    "This size is too close to the model's window. Enter a smaller number or leave it empty.";

/** The lowest long-request threshold among the tiers of a price quote, if any. */
export function firstLongRequestThreshold(
    tiers: ReadonlyArray<{ inputTokensAbove: number }> | undefined,
): number | null {
    if (!tiers?.length) return null;
    return Math.min(...tiers.map((tier) => tier.inputTokensAbove));
}

/** The message for an invalid draft, or null when the draft is empty or in range. */
export function historySummaryValidation(
    draft: string,
    maximum: number | null,
): string | null {
    const value = draft.trim();
    if (value === "") return null;
    const parsed = Number(value);
    const valid =
        /^\d+$/.test(value) &&
        Number.isSafeInteger(parsed) &&
        parsed >= MIN_HISTORY_SUMMARY_THRESHOLD_TOKENS &&
        (maximum === null || parsed <= maximum);
    if (valid) return null;
    const minimum =
        MIN_HISTORY_SUMMARY_THRESHOLD_TOKENS.toLocaleString("en-US");
    return maximum === null
        ? `Enter a whole number of at least ${minimum}, or leave empty.`
        : `Enter a whole number from ${minimum} to ${maximum.toLocaleString("en-US")}, or leave empty.`;
}

/** A number to send, null to restore automatic summarization, or undefined when unchanged. */
export function summarizeHistoryChange(
    draft: string,
    saved: number | null,
): number | null | undefined {
    const value = draft.trim();
    const parsed = value === "" ? null : Number(value);
    return parsed === saved ? undefined : parsed;
}

export function HistorySummaryField({
    value,
    error,
    longRequestsAbove,
    readOnly,
    onChange,
}: {
    value: string;
    error: string | null;
    longRequestsAbove: number | null;
    readOnly: boolean;
    onChange: (next: string) => void;
}) {
    const sizeChosen = value.trim() !== "";
    const describedBy = [
        error ? "catalog-summary-error" : null,
        "catalog-summary-help",
        sizeChosen ? "catalog-summary-warning" : null,
        longRequestsAbove !== null ? "catalog-summary-prices" : null,
    ]
        .filter(Boolean)
        .join(" ");
    return (
        <div className="space-y-2">
            <Label htmlFor="catalog-summary">Summarize history above</Label>
            <div className="flex items-center gap-2">
                <Input
                    id="catalog-summary"
                    inputMode="numeric"
                    value={value}
                    readOnly={readOnly}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={describedBy}
                    onChange={(event) => onChange(event.target.value)}
                />
                <span className="text-sm text-muted-foreground">tokens</span>
            </div>
            <p
                id="catalog-summary-help"
                className="text-xs text-muted-foreground">
                {HELPER_COPY}
            </p>
            {longRequestsAbove !== null ? (
                <p
                    id="catalog-summary-prices"
                    className="text-xs text-muted-foreground">
                    Prices rise from{" "}
                    {(longRequestsAbove + 1).toLocaleString("en-US")} tokens.
                </p>
            ) : null}
            {sizeChosen ? (
                <p
                    id="catalog-summary-warning"
                    className="text-xs text-foreground">
                    {HISTORY_SUMMARY_WARNING_COPY}
                </p>
            ) : null}
            {error ? (
                <p
                    id="catalog-summary-error"
                    role="alert"
                    className="text-xs text-destructive">
                    {error}
                </p>
            ) : null}
        </div>
    );
}
