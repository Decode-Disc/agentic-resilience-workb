import type { Id } from "@convex/_generated/dataModel";
import {
    confirmProducer,
    findSameTitleOnSite,
    hasSearchableTitle,
} from "@convex/domain/producerConfirmation";
import { describe, expect, test } from "vitest";

type Input = Parameters<typeof confirmProducer>[0];

const company = {
    websiteUrl: "https://www.acme-widgets.example/",
    additionalWebsiteHosts: ["acme-widgets.test"],
    investorRelationsUrl: "https://investors.acme-ir.example/overview",
};

const stated: NonNullable<Input["producer"]> = {
    state: "stated",
    name: "Harbor Ledger",
    nature: "news_organization",
    officialWebsite: "https://proposed-ledger.example/",
    evidence: {
        captureId: "capture" as Id<"sourceCaptures">,
        passageOrder: 0,
        quotation: "(Harbor Ledger) -",
    },
};

const ledger = "https://www.harbor-ledger.example/";

/** Sites of one organization unless an item is given. */
function listed(url: string, itemId = "Q1") {
    return { itemId, url };
}

function confirm(overrides: Partial<Input>) {
    return confirmProducer({
        documentUrl: "https://aggregator.example/story",
        company,
        producer: stated,
        officialSites: [listed(ledger)],
        declarations: [],
        ...overrides,
    });
}

function confirmed(check: string, address: string) {
    return { state: "confirmed", check, address };
}

function notOnSite(...officialSites: string[]) {
    return {
        state: "not_confirmed",
        reason: "not_on_official_site",
        officialSites,
    };
}

function declaration(
    kind: "canonical_url" | "based_on" | "publisher",
    value: string,
) {
    return { kind, value, origin: "test" };
}

describe("official hosts", () => {
    test.each([
        "https://www.sec.gov/Archives/edgar/data/1/filing.htm",
        "https://news.acme-widgets.example/release",
        "https://acme-widgets.test/release",
        "https://investors.acme-ir.example/q1",
    ])("confirms %s without a producer statement or a lookup", (documentUrl) => {
        for (const producer of [
            undefined,
            { state: "not_established" as const },
        ])
            expect(
                confirm({ documentUrl, producer, officialSites: [] }),
            ).toEqual(confirmed("official_host", documentUrl));
    });

    test("leaves a shared investor relations platform to the producer checks", () => {
        expect(
            confirm({
                documentUrl: "https://acme.q4cdn.com/doc.pdf",
                company: {
                    investorRelationsUrl: "https://acme.q4cdn.com/home",
                },
                officialSites: [],
            }),
        ).toEqual({
            state: "not_confirmed",
            reason: "no_known_official_site",
        });
    });
});

describe("producer checks", () => {
    test.each([
        undefined,
        { state: "not_established" as const },
    ])("is not established without a stated producer (%o)", (producer) => {
        expect(confirm({ documentUrl: `${ledger}a`, producer })).toEqual({
            state: "not_established",
        });
    });

    test("reports that no official site is known for the name", () => {
        expect(confirm({ officialSites: [] })).toEqual({
            state: "not_confirmed",
            reason: "no_known_official_site",
        });
    });

    test.each([
        "https://harbor-ledger.example/story",
        "https://wire.harbor-ledger.example/story",
    ])("confirms an address on the official site: %s", (documentUrl) => {
        expect(confirm({ documentUrl })).toEqual(confirmed("address", ledger));
    });

    test.each([
        "https://harbor-ledger.example.other.test/story",
        "https://notharbor-ledger.example/story",
    ])("refuses a lookalike host: %s", (documentUrl) => {
        expect(confirm({ documentUrl })).toEqual(notOnSite(ledger));
    });

    test.each([
        ["https://platform.example/harbor/post", true],
        ["https://platform.example/harbor", true],
        ["https://platform.example/harbor-fans/post", false],
        ["https://platform.example/other/harbor", false],
    ])("holds a page on a shared platform to its path: %s", (url, accepted) => {
        const site = "https://platform.example/harbor/";
        expect(
            confirm({ documentUrl: url, officialSites: [listed(site)] }),
        ).toEqual(accepted ? confirmed("address", site) : notOnSite(site));
    });

    test("holds a site identified by a query to that query", () => {
        const site = "https://platform.example/profile?id=7";
        expect(
            confirm({
                documentUrl: "https://platform.example/profile?id=8",
                officialSites: [listed(site)],
            }),
        ).toEqual(notOnSite(site));
    });

    test("lets the document host select among the sites of an ambiguous name", () => {
        expect(
            confirm({
                documentUrl: "https://ledger-wire.example/story",
                officialSites: [
                    listed(ledger),
                    listed("https://ledger-wire.example/", "Q2"),
                ],
            }),
        ).toEqual(confirmed("address", "https://ledger-wire.example/"));
    });

    test.each([
        "https://proposed-ledger.example/",
        null,
    ])("cannot tell several organizations of one name apart (proposed %s)", (officialWebsite) => {
        expect(
            confirm({
                producer: { ...stated, officialWebsite },
                officialSites: [
                    listed(ledger),
                    listed("https://ledger-wire.example/", "Q2"),
                ],
            }),
        ).toEqual({ state: "not_confirmed", reason: "ambiguous_name" });
    });

    test("keeps the organization that lists the proposed website, without confirming from it", () => {
        const ledgerWire = "https://ledger-wire.example/";
        expect(
            confirm({
                producer: {
                    ...stated,
                    officialWebsite: "https://www.ledger-wire.example/about",
                },
                officialSites: [
                    listed(ledger),
                    listed(ledgerWire, "Q2"),
                    listed("https://ledger-wire.test/", "Q2"),
                ],
            }),
        ).toEqual(notOnSite(ledgerWire, "https://ledger-wire.test/"));
    });

    test("never confirms from the website the model proposed", () => {
        expect(
            confirm({ documentUrl: "https://proposed-ledger.example/story" }),
        ).toEqual(notOnSite(ledger));
    });

    test.each([
        "canonical_url",
        "based_on",
    ] as const)("confirms a declared original: %s", (kind) => {
        const original = "https://harbor-ledger.example/original";
        expect(
            confirm({ declarations: [declaration(kind, original)] }),
        ).toEqual(confirmed("declared_original", original));
    });

    test.each([
        ["itself", [declaration("canonical_url", "/story")]],
        [
            "itself by full address",
            [declaration("canonical_url", "https://aggregator.example/story")],
        ],
        ["a publisher", [declaration("publisher", ledger)]],
        ["an unreadable address", [declaration("based_on", "https://[")]],
        ["a non-web address", [declaration("based_on", "urn:harbor:1")]],
        ["nothing", []],
    ])("is not confirmed by a republished page declaring %s", (_l, declarations) => {
        expect(confirm({ declarations })).toEqual(notOnSite(ledger));
    });
});

describe("title found on the producer's site", () => {
    const title = "Workflow tool described";
    const page = "https://harbor-ledger.example/story";

    function find(
        documentTitle: string,
        found: { title: string; url?: string },
        sites = [ledger],
    ) {
        return findSameTitleOnSite({
            title: documentTitle,
            documentUrl: "https://aggregator.example/story",
            producerName: "Harbor Ledger",
            officialSites: sites,
            results: [{ url: found.url ?? page, title: found.title }],
        });
    }

    test.each([
        [title, title],
        [title, "workflow TOOL described!"],
        [
            "Ledger's \u201cworkflow\u201d tool \u2014 described",
            'Ledger\u2019s "workflow" tool - described',
        ],
        [`${title} | Aggregator`, title],
        [`${title} - Aggregator.example`, title],
        [title, `${title} | Harbor Ledger`],
        [title, `${title} \u2013 harbor-ledger`],
        [`${title} \u2014 Harbor Ledger`, `${title} | Harbor Ledger`],
        [`${title} By Harbor Ledger`, title],
        [`${title}|Aggregator`, title],
    ])("confirms %s against %s", (documentTitle, foundTitle) => {
        expect(find(documentTitle, { title: foundTitle })).toBe(page);
    });

    test.each([
        [title, "Workflow tool criticised"],
        [title, `${title} and then withdrawn`],
        [`${title} and then withdrawn`, title],
        [`${title} - part two`, title],
        [title, `${title} | Markets`],
        [`${title} approved by Harbor Ledger`, `${title} approved`],
        [`${title} - Aggregator - Harbor Ledger`, title],
    ])("refuses %s against %s", (documentTitle, foundTitle) => {
        expect(find(documentTitle, { title: foundTitle })).toBeUndefined();
    });

    test.each([
        "https://elsewhere.example/story",
        "https://harbor-ledger.example/",
        "https://harbor-ledger.example",
    ])("refuses the same title at %s", (url) => {
        expect(find(title, { title, url })).toBeUndefined();
    });

    test("refuses the root address of a site with a path, not a page under it", () => {
        const site = "https://platform.example/harbor/";
        expect(find(title, { title, url: site }, [site])).toBeUndefined();
        expect(find(title, { title, url: `${site}post` }, [site])).toBe(
            `${site}post`,
        );
    });

    test.each([
        ["", false],
        ["   ", false],
        ["aggregator.example", false],
        ["www.aggregator.example", false],
        ["https://aggregator.example/story", false],
        ["Harbor Ledger", false],
        [title, true],
    ])("decides whether %j can be searched", (documentTitle, expected) => {
        expect(
            hasSearchableTitle({
                title: documentTitle,
                documentUrl: "https://aggregator.example/story",
                producerName: "Harbor Ledger",
                officialSites: [ledger],
            }),
        ).toBe(expected);
    });
});
