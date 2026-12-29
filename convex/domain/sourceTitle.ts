/** The title of a source whose address is all that is known about it. */
export function addressTitle(url: string): string {
    return new URL(url).hostname;
}

function siteName(value: string): string {
    return value.toLowerCase().replace(/^www\./, "");
}

/**
 * The page's own title when it can replace the source's address title; a title
 * from a search, a filing or an earlier reading stays.
 */
export function replacementTitle(
    source: { title: string; canonicalUrl: string },
    pageTitle: string | undefined,
): string | undefined {
    if (!pageTitle) return;
    const host = addressTitle(source.canonicalUrl);
    if (source.title !== host) return;
    if (siteName(pageTitle) === siteName(host) || URL.canParse(pageTitle))
        return;
    return pageTitle;
}

/**
 * Short names of the events a current report states, by SEC item code
 * (https://www.sec.gov/files/form8-k.pdf). A code without a name is not shown:
 * 9.01 only says that exhibits accompany another event, and 6.01 to 6.06 apply
 * to asset-backed issuers only.
 */
const REPORTED_EVENTS = new Map([
    ["1.01", "Material agreement"],
    ["1.02", "Agreement terminated"],
    ["1.03", "Bankruptcy or receivership"],
    ["1.04", "Mine safety"],
    ["1.05", "Cybersecurity incident"],
    ["2.01", "Acquisition or disposal completed"],
    ["2.02", "Results of operations"],
    ["2.03", "New financial obligation"],
    ["2.04", "Financial obligation accelerated"],
    ["2.05", "Exit or disposal costs"],
    ["2.06", "Material impairment"],
    ["3.01", "Delisting notice or listing transfer"],
    ["3.02", "Unregistered share sale"],
    ["3.03", "Shareholder rights change"],
    ["4.01", "Auditor change"],
    ["4.02", "Past financial statements unreliable"],
    ["5.01", "Change in control"],
    ["5.02", "Director or officer changes"],
    ["5.03", "Bylaws or fiscal year change"],
    ["5.04", "Benefit plan trading suspension"],
    ["5.05", "Code of ethics change or waiver"],
    ["5.06", "Shell company status change"],
    ["5.07", "Shareholder vote"],
    ["5.08", "Shareholder director nominations"],
    ["7.01", "Regulation FD disclosure"],
    ["8.01", "Other events"],
]);

/** The events named in SEC's comma-separated codes, in SEC's order. */
function reportedEvents(form: string | undefined, items: string | undefined) {
    if (form !== "8-K" && form !== "8-K/A") return;
    return items
        ?.split(",")
        .flatMap((code) => REPORTED_EVENTS.get(code) ?? [])
        .join(", ");
}

/**
 * A filing's title, whether it was listed or read at its address. A current
 * report names its events. A file other than the main document is named,
 * because one accession covers several.
 */
export function filingTitle(filing: {
    form: string | undefined;
    day: string | undefined;
    accessionNumber: string;
    items?: string;
    otherFile?: string;
}): string {
    return [
        filing.form ?? "SEC filing",
        filing.day ?? filing.accessionNumber,
        reportedEvents(filing.form, filing.items),
        filing.otherFile,
    ]
        .filter(Boolean)
        .join(" · ");
}
