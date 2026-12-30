import { courtDecisionDate, courtFilingDate } from "@convex/domain/courtFiling";
import { expect, test } from "vitest";

const url = "https://courts.example.org/recap/doc.pdf";
const caption = "# IN THE UNITED STATES DISTRICT COURT\n\nThe parties state:";

test.each([
    [
        "a cover heading, case line and rule precede the stamp",
        `# Document 135, Alpha Inc v. Beta Inc.\n\n1:18-cv-07246\n\n---\n\nCase: 1:18-cv-07246 Document #: 135 Filed: 06/13/23 Page 1 of 14 PageID #:1062\n\n${caption}`,
        "2023-06-13",
        "Case: 1:18-cv-07246 Document #: 135 Filed: 06/13/23 Page 1 of 14 PageID #:1062",
    ],
    [
        "a filing that opens with its stamp and no colons",
        "Case 2:26-cv-11794 Document 1 Filed 10/08/26 Page 1 of 76 Page ID #:1\n\n1\n2\n3\n\nLaw Office of A. Counsel",
        "2026-10-08",
        "Case 2:26-cv-11794 Document 1 Filed 10/08/26 Page 1 of 76 Page ID #:1",
    ],
    [
        "an attachment keeps its own number and a judge's initials",
        `Case 2:24-cv-01124-SJB-ARL Document 174-2 Filed 02/13/24 Page 1 of 43 PageID #: 1\n\n${caption}`,
        "2024-02-13",
        "Case 2:24-cv-01124-SJB-ARL Document 174-2 Filed 02/13/24 Page 1 of 43 PageID #: 1",
    ],
    [
        "a four-digit year and a Document number with only a hash",
        "Case 1:18-cv-07246 Document #135 Filed 06/13/2023 Page 1 of 14",
        "2023-06-13",
        "Case 1:18-cv-07246 Document #135 Filed 06/13/2023 Page 1 of 14",
    ],
    [
        "a stamp from the first years of electronic filing keeps its century",
        `Case 1:98-cv-01232 Document 9 Filed 11/05/99 Page 1 of 3\n\n${caption}`,
        "1999-11-05",
        "Case 1:98-cv-01232 Document 9 Filed 11/05/99 Page 1 of 3",
    ],
])("%s", (_case, text, value, raw) => {
    expect(courtFilingDate(text, url)).toEqual({
        kind: "filing",
        value,
        precision: "day",
        origin: { kind: "metadata", label: "Court filing stamp", raw },
    });
});

const stamp =
    "Case 2:26-cv-11794 Document 1 Filed 10/08/26 Page 1 of 76 Page ID #:1";

test.each([
    [
        "an article that reproduces a filing after its own text",
        `# Shops sue supplier\n\nA complaint was filed on Thursday.\n\n${stamp}\n\n${caption}`,
        url,
    ],
    ["a sentence quoting a stamp", `The header reads ${stamp}.`, url],
    ["a later page of a filing", stamp.replace("Page 1 of", "Page 2 of"), url],
    ["an impossible day", stamp.replace("10/08/26", "02/30/26"), url],
    ["a cover line naming another case", `1:18-cv-99999\n\n${stamp}`, url],
    [
        "a filing exhibit held by the SEC",
        `${stamp}\n\n${caption}`,
        "https://www.sec.gov/Archives/edgar/data/1818201/000119312526026659/ex99.pdf",
    ],
])("%s gives no court filing date", (_case, text, address) => {
    expect(courtFilingDate(text, address)).toBeUndefined();
});

const opinion = `In the

## United States Court of Appeals For the Seventh Circuit ____________________

No. 19-1997 CCC INTELLIGENT SOLUTIONS INC.,

Plaintiff-Appellee,

v.

TRACTABLE INC.,

Defendant-Appellant.

____________________
Appeal from the United States District Court for the
Northern District of Illinois, Eastern Division.
No. 18 C 7246 — Robert W. Gettleman, Judge.
____________________
ARGUED MAY 16, 2022 — DECIDED JUNE 6, 2022
____________________

Before EASTERBROOK, BRENNAN, and ST.EVE, Circuit Judges.`;

test.each([
    [
        "a Seventh Circuit opinion with an argued and decided line",
        opinion,
        "2022-06-06",
        "ARGUED MAY 16, 2022 — DECIDED JUNE 6, 2022",
    ],
    [
        "a Supreme Court opinion with Nos., a dash and Decided and Filed",
        "IN THE SUPREME COURT OF THE UNITED STATES\n\nNos. 21-1 and 21-2 ALPHA INC.,\n\nPetitioner,\n\nv. BETA INC.\n\nSubmitted October 3, 2022 - Decided and Filed Dec. 15, 2022",
        "2022-12-15",
        "Submitted October 3, 2022 - Decided and Filed Dec. 15, 2022",
    ],
    [
        "a caption with six opening lines and space separators, taking the first decision line",
        "In the\nUnited States Court of Appeals\nFor the Ninth Circuit\nNo. 21-12345 Alpha Inc.,\nPlaintiff-Appellee,\nv. Beta Inc.\nArgued March 1, 2022 Decided September 6, 2022\nDecided October 6, 2022",
        "2022-09-06",
        "Argued March 1, 2022 Decided September 6, 2022",
    ],
    [
        "a decision line without an argued part",
        "# United States Court of Appeals For the Second Circuit\n\nNo. 20-100 Alpha v. Beta\n\ndecided march 3, 2021",
        "2021-03-03",
        "decided march 3, 2021",
    ],
])("%s yields a court decision date", (_case, text, value, raw) => {
    expect(courtDecisionDate(text, url)).toEqual({
        kind: "publication",
        value,
        precision: "day",
        origin: { kind: "metadata", label: "Court decision date", raw },
    });
});

test.each([
    [
        "an impossible day",
        opinion.replace("DECIDED JUNE 6, 2022", "DECIDED FEBRUARY 30, 2022"),
        url,
    ],
    [
        "a sentence of prose",
        opinion.replace(
            "ARGUED MAY 16, 2022 — DECIDED JUNE 6, 2022",
            "The case was decided June 6, 2022 by a panel.",
        ),
        url,
    ],
    [
        "a sentence of prose ending in the date",
        opinion.replace(
            "ARGUED MAY 16, 2022 — DECIDED JUNE 6, 2022",
            "The panel decided June 6, 2022",
        ),
        url,
    ],
    [
        "a news article that quotes the line after its own text",
        `# Shops sue supplier\n\nThe panel issued its ruling today.\n\n${"Market analysis continued through the term. ".repeat(90)}\n\n${opinion}`,
        url,
    ],
    [
        "a quoted decision line without a caption",
        "# Market brief\n\nThe panel issued its ruling today.\n\nARGUED MAY 16, 2022 — DECIDED JUNE 6, 2022",
        url,
    ],
    [
        "a caption with no docket number line",
        opinion.replace(/^No\..*$/gmu, "Party Name"),
        url,
    ],
    [
        "a court line after the sixth non-empty line",
        `In the\n\nOne\nTwo\nThree\nFour\nFive\nSix\n${opinion}`,
        url,
    ],
    [
        "an appellate opinion held by the SEC",
        opinion,
        "https://www.sec.gov/Archives/edgar/data/1818201/000119312526026659/ex99.pdf",
    ],
])("%s gives no court decision date", (_case, text, address) => {
    expect(courtDecisionDate(text, address)).toBeUndefined();
});
