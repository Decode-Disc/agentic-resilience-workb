import type { DataModel, Doc, Id } from "@convex/_generated/dataModel";
import type { GenericDatabaseReader } from "convex/server";
import { type Infer, v } from "convex/values";
import { writesPhrase } from "./producerName";
import { findCaptureIndex } from "./sourceRetrievalPolicy";

/** The opening of a PDF checked for its own title; the rest of the document is never loaded here. */
const DOCUMENT_TITLE_OPENING_CHARACTERS = 8000;
const DOCUMENT_TITLE_MAX_CHARACTERS = 300;
const OPENING_PASSAGE_LIMIT = 256;

export const documentTitleSelectionValidator = v.union(
    v.object({
        title: v.union(v.string(), v.null()),
        caseName: v.union(v.string(), v.null()),
    }),
    v.null(),
);
export type DocumentTitleSelection = Infer<
    typeof documentTitleSelectionValidator
>;
export const documentTitleValidator = v.object({
    title: v.optional(v.string()),
    caseName: v.optional(v.string()),
});
export type DocumentTitle = Infer<typeof documentTitleValidator>;

const CASE_SEPARATOR = /\s+vs?\.?\s+/i;

const collapseWhitespace = (value: string) => value.replace(/\s+/g, " ").trim();

/** Ignores what a PDF's text conversion adds or varies: markdown marks, ligatures and typographic quotes. */
const plainText = (value: string) =>
    value
        .normalize("NFKC")
        .replace(/[“”]/g, '"')
        .replace(/[*_#|]/g, "");

/**
 * Joins indexed quotations in document order, without repeating what overlapping
 * passages share. The index keeps heading lines out of the quotations, so each
 * newly opened heading is put back before the passage it introduces.
 */
export function rebuildOpening(
    passages: readonly Pick<
        Doc<"sourceSearchPassages">,
        "startOffset" | "quotation" | "headingPath"
    >[],
): string {
    let opening = "";
    let openHeadings: string[] = [];
    for (const { startOffset, quotation, headingPath } of [...passages].sort(
        (a, b) => a.startOffset - b.startOffset,
    )) {
        if (startOffset > opening.length) {
            const opened = headingPath.findIndex(
                (heading, level) => heading !== openHeadings[level],
            );
            if (opened >= 0)
                opening += ` ${headingPath.slice(opened).join(" ")}`;
            opening = opening.padEnd(startOffset);
        }
        openHeadings = headingPath;
        opening += quotation.slice(Math.max(0, opening.length - startOffset));
    }
    return opening.slice(0, DOCUMENT_TITLE_OPENING_CHARACTERS);
}

/** Reads only the indexed passages that intersect the checked opening. */
export async function readOpeningPassages(
    db: GenericDatabaseReader<DataModel>,
    revision: {
        runId: Id<"researchRuns">;
        corpusRevisionId: Id<"corpusRevisions">;
    },
    captureId: Id<"sourceCaptures">,
) {
    const index = await findCaptureIndex(db, revision, captureId);
    if (!index) return [];
    return db
        .query("sourceSearchPassages")
        .withIndex("by_scope_capture_offset", (q) =>
            q
                .eq("scopeKey", index.scopeKey)
                .eq("captureId", captureId)
                .lt("startOffset", DOCUMENT_TITLE_OPENING_CHARACTERS),
        )
        .take(OPENING_PASSAGE_LIMIT);
}

/** The title the analyst sees for a document whose own title or case name is recorded. */
export const displayedDocumentTitle = ({ title, caseName }: DocumentTitle) =>
    [title, caseName]
        .filter((part): part is string => Boolean(part))
        .join(" · ");

export function documentTitleApplies(
    capture: Pick<Doc<"sourceCaptures">, "documentFormat">,
    source: Pick<Doc<"sources">, "secForm"> | null,
): boolean {
    return capture.documentFormat === "pdf" && !source?.secForm;
}

/** Accepts each stated part only when the opening writes it word for word. */
export function evaluateDocumentTitle(
    opening: string,
    selection: DocumentTitleSelection,
): {
    documentTitle?: DocumentTitle;
    issue?: { path: string; expected: string };
} {
    if (selection === null) return {};
    const text = plainText(opening);
    const documentTitle: DocumentTitle = {};
    let issue: { path: string; expected: string } | undefined;

    const title =
        selection.title === null ? "" : collapseWhitespace(selection.title);
    if (
        selection.title !== null &&
        ([...title].length > DOCUMENT_TITLE_MAX_CHARACTERS ||
            !writesPhrase(text, plainText(title)))
    )
        issue = {
            path: "documentTitle.title",
            expected: `This title was not saved; the contributions were examined without it. It does not appear word for word in the opening of this PDF (its first ${DOCUMENT_TITLE_OPENING_CHARACTERS} characters). Nothing more is needed if you do not know the document's own title.`,
        };
    else if (title) documentTitle.title = title;

    if (selection.caseName !== null) {
        const caseName = collapseWhitespace(selection.caseName);
        const separator = CASE_SEPARATOR.exec(caseName)?.[0] ?? " v. ";
        const sides = caseName.split(CASE_SEPARATOR);
        const firstParties = sides.map(
            (side) => side.split(";")[0]?.trim() ?? "",
        );
        const notWritten =
            sides.length === 2
                ? firstParties.flatMap((party, index) =>
                      writesPhrase(text, plainText(party))
                          ? []
                          : [index === 0 ? "first" : "second"],
                  )
                : [];
        if (
            [...caseName].length > DOCUMENT_TITLE_MAX_CHARACTERS ||
            sides.length !== 2 ||
            notWritten.length > 0
        ) {
            const problem =
                sides.length !== 2
                    ? 'it does not state two sides as "X v. Y"'
                    : notWritten.length === 0
                      ? `it is longer than ${DOCUMENT_TITLE_MAX_CHARACTERS} characters`
                      : `the ${notWritten.join(" and ")} side${notWritten.length === 1 ? " is" : "s are"} not written that way in the opening of this PDF`;
            const caseIssue = {
                path: "documentTitle.caseName",
                expected: `This case name was not saved; ${problem}. Resubmit one observed contribution unchanged with the first party of each side as "X v. Y". Nothing more is needed if you do not know it.`,
            };
            issue ??= caseIssue;
        } else documentTitle.caseName = firstParties.join(separator);
    }
    return {
        ...(Object.keys(documentTitle).length ? { documentTitle } : {}),
        ...(issue ? { issue } : {}),
    };
}
