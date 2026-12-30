import {
    type DateEvidence,
    type DocumentDates,
    pageDateEvidence,
    providerDateEvidence,
} from "./documentDates";
import { filingDocumentIdentity } from "./framingUrls";

/**
 * The line a US district court's electronic filing system (CM/ECF) prints on a
 * filing's first page: `Case 2:26-cv-11794 Document 1 Filed 10/08/26 Page 1 of 76`.
 */
const firstPageStamp =
    /^Case:?\s+((?:\d+:)?\d{2}-[a-z]{2}-\d+\S*)\s+Document\s+(?:#:?\s*)?\d+(?:-\d+)?\s+Filed:?\s+(\d{2})\/(\d{2})\/(\d{4}|\d{2})\s+Page 1 of \d+\b/iu;
const heading = /^#{1,6}\s+\S/u;
const rule = /^-{3,}$/u;
const caseNumber = /\d{2}-[a-z]{2}-\d+/iu;

const courtFilingStampLabel = "Court filing stamp";
const courtDecisionDateLabel = "Court decision date";
const appellateCourt = /court of appeals|supreme court/iu;
const docketNumberLine = /^Nos?\.\s+\S/u;
const decisionLine =
    /^(?:(?:argued|submitted)(?:\s+and\s+(?:argued|submitted))?\s+[a-z]+\.?\s+\d{1,2},\s*\d{4}(?:\s*[—–-]\s*|\s+))?decided:?\s+(?:and\s+filed\s+)?([a-z]+\.?\s+\d{1,2},\s*\d{4})(?:\s+and\s+filed\s+[a-z]+\.?\s+\d{1,2},\s*\d{4})?$/iu;
const opinionPrefixCharacters = 3_000;

/** Two-digit years: electronic filing began in the 1990s. */
function filedYear(written: string) {
    if (written.length === 4) return written;
    return `${Number(written) >= 90 ? "19" : "20"}${written}`;
}

/** Whether a document's filing date came from a court's first-page stamp. */
export function hasCourtFilingStamp(dates: DocumentDates): boolean {
    return dates.filing.evidence.some(
        (item) =>
            item.kind === "filing" &&
            item.origin.kind === "metadata" &&
            item.origin.label === courtFilingStampLabel,
    );
}

/**
 * The filing date of a document that opens with a court's stamp, or nothing.
 * Only headings, rules and lines naming the same case may precede the stamp, so
 * a page that reproduces a filing after its own text is not taken for one. An
 * SEC filing keeps its own form and date, even when it is a court exhibit.
 */
export function courtFilingDate(
    text: string,
    url: string,
): DateEvidence | undefined {
    if (filingDocumentIdentity(url)) return;
    const caseLines: string[] = [];
    for (const written of text.matchAll(/[^\n]+/gu)) {
        const line = written[0].trim();
        if (!line || heading.test(line) || rule.test(line)) continue;
        const stamp = firstPageStamp.exec(line);
        if (!stamp) {
            if (!caseNumber.test(line)) return;
            caseLines.push(line);
            continue;
        }
        const [, docket = "", month = "", day = "", year = ""] = stamp;
        const number = caseNumber.exec(docket)?.[0] ?? docket;
        if (caseLines.some((item) => !item.includes(number))) return;
        return providerDateEvidence(
            `${filedYear(year)}-${month}-${day}`,
            "filing",
            {
                kind: "metadata",
                label: courtFilingStampLabel,
                raw: line,
            },
        );
    }
    return;
}

/**
 * The publication date of a document that opens as a US appellate opinion, or nothing.
 * A court caption and docket line must open the text, and the decision line must
 * stand alone near the top; an SEC filing keeps its own form and date.
 */
export function courtDecisionDate(
    text: string,
    url: string,
): DateEvidence | undefined {
    if (filingDocumentIdentity(url)) return;
    const lines = text
        .slice(0, opinionPrefixCharacters)
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    const court = lines
        .slice(0, 6)
        .findIndex((line) => appellateCourt.test(line));
    if (court < 0) return;
    const docket = lines.findIndex(
        (line, index) => index > court && docketNumberLine.test(line),
    );
    if (docket < 0) return;
    for (const line of lines.slice(docket + 1)) {
        const decision = decisionLine.exec(line);
        if (!decision) continue;
        const origin = {
            kind: "metadata" as const,
            label: courtDecisionDateLabel,
            raw: line,
        };
        const written = pageDateEvidence(
            (decision[1] ?? "").replace(/\s+/gu, " "),
            "publication",
            origin,
        );
        return (
            written &&
            providerDateEvidence(written.value, "publication", written.origin)
        );
    }
    return;
}
