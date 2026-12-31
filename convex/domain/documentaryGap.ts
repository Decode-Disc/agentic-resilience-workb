import type { Infer } from "convex/values";
import type { recordedGapDeclarationValidator } from "./sourcesContracts";

type RecordedGap = Infer<typeof recordedGapDeclarationValidator>;

/** What a need still lacks: a list of points, or the paragraph of a preparation recorded before points existed. */
export type StatedGap =
    | { points: { missing: string; detail: string | null }[] }
    | { statement: string };

export function statedGap(gap: RecordedGap | undefined): StatedGap | undefined {
    if (gap?.kind !== "stated") return undefined;
    return "points" in gap
        ? { points: gap.points }
        : { statement: gap.statement };
}

function asSentence(text: string) {
    const trimmed = text.trim();
    return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** The gap as the analyst reads it, each part closed as a sentence whether or not the agent did. */
export function readableGap(gap: StatedGap | undefined): StatedGap | undefined {
    if (!gap) return undefined;
    if ("points" in gap)
        return {
            points: gap.points.map(({ missing, detail }) => ({
                missing: asSentence(missing),
                detail: detail === null ? null : asSentence(detail),
            })),
        };
    const statement = gap.statement.trim();
    return statement ? { statement } : undefined;
}

/** The whole gap for a reader that shows plain text only. */
export function gapText(gap: StatedGap) {
    if ("statement" in gap) return gap.statement;
    return gap.points
        .flatMap(({ missing, detail }) =>
            detail === null ? [missing] : [missing, detail],
        )
        .map(asSentence)
        .join(" ");
}

/** What is missing, without the details, for the Research partner's first view of a need. */
export function gapPreview(gap: StatedGap | undefined, limit: number) {
    if (!gap) return { gapPreview: null, gapPreviewComplete: true };
    const missing =
        "statement" in gap
            ? gap.statement
            : gap.points
                  .map((point) => point.missing.trim().replace(/\.$/, ""))
                  .join("; ");
    const characters = Array.from(missing);
    return {
        gapPreview: characters.slice(0, limit).join(""),
        ...("points" in gap ? { gapPointsTotal: gap.points.length } : {}),
        gapPreviewComplete:
            characters.length <= limit &&
            ("statement" in gap ||
                gap.points.every(({ detail }) => detail === null)),
    };
}

/** Fields of a submitted gap that say nothing, with what each one must hold. */
export function blankGapFields(gap: RecordedGap | undefined) {
    if (gap?.kind !== "stated" || !("points" in gap)) return [];
    if (!gap.points.length)
        return [
            {
                path: "points",
                expected:
                    "At least one missing point, or declare none_identified.",
            },
        ];
    return gap.points.flatMap(({ missing, detail }, index) => [
        ...(missing.trim()
            ? []
            : [
                  {
                      path: `points[${index}].missing`,
                      expected:
                          "The missing information in a few words; omit an empty point.",
                  },
              ]),
        ...(detail === null || detail.trim()
            ? []
            : [
                  {
                      path: `points[${index}].detail`,
                      expected:
                          "What the examined material shows instead, or null.",
                  },
              ]),
    ]);
}
