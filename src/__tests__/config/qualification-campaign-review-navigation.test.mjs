import {
    assert,
    campaignReviewTemplate,
    join,
    mkdtempSync,
    readFileSync,
    test,
    tmpdir,
    writeFileSync,
} from "./qualification-campaign-setup.mjs";

async function navigationFixture(t, prefix) {
    const { rmSync } = await import("node:fs");
    const { configurableCampaign } = await import(
        "../setup/qualification-v2.ts"
    );
    const root = mkdtempSync(join(tmpdir(), prefix));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const manifest = {
        ...configurableCampaign(),
        version: 3,
        batteryHash: "a".repeat(64),
        analysis: {
            scope: "evidence_review",
            accounting: "native_subscription",
            routes: [{ provider: "openai-codex", model: "gpt-6.1-sol" }],
            perLot: { requests: 2 },
            total: { requests: 2 },
            timeoutMs: 10000,
        },
    };
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest,
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    return { root, manifest };
}

test("campaign review navigation classifies started and failure-artifact scenarios from frozen evidence", async (t) => {
    const { mkdirSync, rmSync } = await import("node:fs");
    const { campaignReviewNavigation } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const { root, manifest } = await navigationFixture(
        t,
        "qualification-navigation-",
    );
    const [first, second] = manifest.scenarios.map((s) => s.id);
    const third = "scenario-failed-artifact";
    const fourth = "scenario-unrun";
    mkdirSync(join(root, third), { recursive: true });
    writeFileSync(join(root, third, "failure.json"), '{"step":"start"}');
    writeFileSync(
        join(root, "progress.jsonl"),
        [
            JSON.stringify({ event: "started", scenario: first }),
            JSON.stringify({
                event: "finished",
                scenario: first,
                executionIntegrity: "passed",
            }),
            JSON.stringify({ event: "started", scenario: second }),
            JSON.stringify({ event: "started", scenario: third }),
        ].join("\n"),
    );
    mkdirSync(join(root, first));
    writeFileSync(
        join(root, first, "agent-saved-framing.json"),
        JSON.stringify({
            content: {
                scope: "Claims",
                questions: [{ id: "claims", text: "Who pays?" }],
            },
            eventBasis: { kind: "none" },
        }),
    );
    writeFileSync(
        join(root, first, "published-backend.json"),
        JSON.stringify({
            lastMessage: {
                role: "assistant",
                delivery: "reply",
                bodyTextId: "retained",
                contentHash: "abc",
            },
        }),
    );
    mkdirSync(join(root, second));
    const replyText = "The analyst retains the scope decision.";
    const { sha256 } = await import(
        "../../../scripts/evaluations/qualification/protocol.ts"
    );
    writeFileSync(
        join(root, second, "published-backend.json"),
        JSON.stringify({
            publishedReply: { text: replyText, contentHash: sha256(replyText) },
            lastMessage: {
                _id: "message-2",
                role: "assistant",
                delivery: "reply",
                contentHash: sha256(replyText),
            },
        }),
    );
    const template = campaignReviewTemplate(root);
    const navigation = campaignReviewNavigation(root, template.evidenceHash, [
        first,
        second,
        third,
        fourth,
    ]);
    assert.deepEqual(navigation.scenarioDigests[second].reply, {
        status: "available",
        excerpt: replyText,
        truncated: false,
    });
    assert.equal(
        navigation.scenarioDigests[first].framing.content.scope,
        "Claims",
    );
    assert.deepEqual(navigation.scenarioDigests[first].reply, {
        status: "published_text_not_retained",
        contentHash: "abc",
    });
    writeFileSync(join(root, first, "published-backend.json"), "{}");
    assert.throws(
        () => campaignReviewNavigation(root, template.evidenceHash, [first]),
        { code: "ERR_ASSERTION", message: /Stale review evidence/ },
    );
    const invalidRoot = mkdtempSync(
        join(tmpdir(), "qualification-invalid-reply-"),
    );
    t.after(() => rmSync(invalidRoot, { recursive: true, force: true }));
    mkdirSync(join(invalidRoot, second));
    writeFileSync(
        join(invalidRoot, "campaign-lot.json"),
        readFileSync(join(root, "campaign-lot.json")),
    );
    writeFileSync(
        join(invalidRoot, second, "published-backend.json"),
        JSON.stringify({
            publishedReply: {
                text: replyText,
                contentHash: sha256("different text"),
            },
        }),
    );
    const tampered = campaignReviewTemplate(invalidRoot);
    assert.throws(
        () =>
            campaignReviewNavigation(invalidRoot, tampered.evidenceHash, [
                second,
            ]),
        /Published reply hash changed/,
    );
    assert.deepEqual(navigation.scenarioStatuses, {
        [first]: "completed",
        [second]: "started",
        [third]: "failed",
        [fourth]: "not_run",
    });
});

async function digestFixture(t) {
    const { mkdirSync } = await import("node:fs");
    const { campaignReviewNavigation } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const { root, manifest } = await navigationFixture(
        t,
        "qualification-navigation-capture-",
    );
    const failed = "scenario-failed-late";
    const raw = (directory, name, text) => {
        mkdirSync(join(root, directory), { recursive: true });
        writeFileSync(join(root, directory, name), text);
    };
    const place = (directory, name, content) =>
        raw(directory, name, JSON.stringify(content));
    /** Writes the numbered pages the runner exports; an unfinished export ends on a page that is not done. */
    const exported = (directory, stem, pages, { finished = true } = {}) => {
        for (const [index, rows] of pages.entries())
            place(directory, `${stem}-${index + 1}.json`, {
                page: rows,
                isDone: finished && index === pages.length - 1,
            });
    };
    place(failed, "failure.json", { step: "handoff" });
    return {
        root,
        scenarios: manifest.scenarios.map((s) => s.id),
        failed,
        place,
        raw,
        exported,
        /**
         * Retains one cleanup observation. It is finished once its inspection records a completion time; each export
         * is a list of pages, each page a list of rows, and an absent export is omitted. Returns the scenario's directory in it.
         */
        retain(
            name,
            completedAt,
            {
                scenario = failed,
                startedAt = 1,
                invocations,
                captures,
                scope,
                lastMessage,
                finished,
            } = {},
        ) {
            const prefix = `observations/${name}`;
            const directory = `${prefix}/${scenario}`;
            place(prefix, "inspection.json", { startedAt, completedAt });
            if (invocations)
                exported(directory, "invocations", invocations, { finished });
            if (captures)
                exported(directory, "captures", captures, { finished });
            if (scope || lastMessage)
                place(directory, "snapshot.json", {
                    ...(scope && {
                        framing: { content: { scope }, revision: 1 },
                    }),
                    lastMessage,
                });
            return directory;
        },
        digests(ids, includeDigests = true) {
            const template = campaignReviewTemplate(root);
            return campaignReviewNavigation(
                root,
                template.evidenceHash,
                ids,
                includeDigests,
            ).scenarioDigests;
        },
    };
}

test("campaign review digest counts every exported page of a finished scenario", async (t) => {
    const fixture = await digestFixture(t);
    const [finished] = fixture.scenarios;
    // The export writes one numbered file per page; the last page is empty.
    fixture.exported(finished, "invocations", [
        [{ id: "a" }],
        [{ id: "b" }],
        [],
    ]);
    fixture.exported(finished, "captures", [[{ id: "c" }, { id: "d" }]]);
    const digest = fixture.digests([finished])[finished];
    assert.deepEqual(digest.invocationExport, { rows: 2, complete: true });
    assert.deepEqual(digest.captureExport, { rows: 2, complete: true });
    assert.deepEqual(digest.files.toSorted(), [
        `${finished}/captures-1.json`,
        `${finished}/invocations-1.json`,
    ]);
});

test("campaign review digest reads a failed scenario from the newest finished observation by completion time", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    // A rerun cleanup leaves several observations; random directory names do not order them.
    fixture.retain("after-cleanup-11111111", 100, {
        invocations: [[{}], []],
        captures: [[{}]],
        scope: "Older capture",
    });
    const newer = fixture.retain("after-cleanup-99999999", 200, {
        invocations: [[{}], [{}], []],
        captures: [[{}], [{}, {}]],
        scope: "Newer capture",
    });
    const digest = fixture.digests([failed])[failed];
    assert.deepEqual(digest.invocationExport, { rows: 2, complete: true });
    assert.deepEqual(digest.captureExport, { rows: 3, complete: true });
    assert.equal(digest.framing.content.scope, "Newer capture");
    assert.deepEqual(digest.reply, { status: "unavailable" });
    assert.deepEqual(digest.files.toSorted(), [
        `${newer}/captures-1.json`,
        `${newer}/invocations-1.json`,
        `${newer}/snapshot.json`,
    ]);
});

test("campaign review digest lists finished observations before interrupted ones even when an interrupted one started later", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    fixture.retain("before-cleanup-11111111", 100, {
        invocations: [[{}], [{}], []],
        captures: [[{}, {}]],
    });
    // The interrupted observation started after the finished one completed, as in a real failed lot, and keeps more rows.
    fixture.retain("after-cleanup-22222222", null, {
        startedAt: 500,
        invocations: [[{}], [{}], [{}]],
        scope: "Interrupted capture",
        finished: false,
    });
    fixture.retain("after-cleanup-33333333", 300, {
        captures: [[{}]],
        finished: false,
    });
    const digest = fixture.digests([failed])[failed];
    assert.deepEqual(digest.invocationExport, { rows: 2, complete: true });
    assert.deepEqual(digest.captureExport, { rows: 2, complete: true });
    assert.equal(digest.framing.content.scope, "Interrupted capture");
    assert.deepEqual(digest.files.toSorted(), [
        `observations/after-cleanup-22222222/${failed}/snapshot.json`,
        `observations/before-cleanup-11111111/${failed}/captures-1.json`,
        `observations/before-cleanup-11111111/${failed}/invocations-1.json`,
    ]);
    assert.deepEqual(
        digest.places.map(({ path, state }) => [path, state]),
        [
            [`${failed}/`, "scenario"],
            [
                `observations/after-cleanup-33333333/${failed}/`,
                "finished_observation",
            ],
            [
                `observations/before-cleanup-11111111/${failed}/`,
                "finished_observation",
            ],
            [
                `observations/after-cleanup-22222222/${failed}/`,
                "unfinished_observation",
            ],
        ],
    );
});

test("campaign review digest reports the first partial export as incomplete rather than hiding it", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    fixture.retain("after-cleanup-11111111", null, {
        startedAt: 10,
        invocations: [[{}]],
        finished: false,
    });
    const newest = fixture.retain("after-cleanup-22222222", null, {
        startedAt: 20,
        invocations: [[{}], [{}], [{}]],
        finished: false,
    });
    fixture.retain("after-cleanup-33333333", 300, {
        captures: [[{}]],
        finished: false,
    });
    const digest = fixture.digests([failed])[failed];
    // Interrupted observations are read newest start first, and the first partial export wins.
    assert.deepEqual(digest.invocationExport, { rows: 3, complete: false });
    assert.deepEqual(digest.captureExport, { rows: 1, complete: false });
    assert(digest.files.includes(`${newest}/invocations-1.json`));
    assert(
        digest.files.includes(
            `observations/after-cleanup-33333333/${failed}/captures-1.json`,
        ),
    );
});

test("campaign review digest takes each export from the newest observation that holds it complete", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    // A post-cleanup capture exports captures but no invocations.
    fixture.retain("before-cleanup-11111111", 100, {
        invocations: [[{}], []],
        captures: [[{}]],
    });
    fixture.retain("after-cleanup-22222222", 200, {
        captures: [[{}, {}, {}]],
    });
    const digest = fixture.digests([failed])[failed];
    assert.deepEqual(digest.invocationExport, { rows: 1, complete: true });
    assert.deepEqual(digest.captureExport, { rows: 3, complete: true });
});

test("campaign review digest lists only the observations that hold the scenario, matched by exact id", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    // A neighbouring scenario whose id extends this one, and an observation that holds nothing for this scenario.
    fixture.retain("after-cleanup-11111111", 100, {
        scenario: `${failed}-repeat-2`,
        captures: [[{}]],
    });
    fixture.retain("after-cleanup-22222222", null);
    const own = fixture.retain("after-cleanup-33333333", 200, {
        captures: [[{}]],
    });
    const digest = fixture.digests([failed])[failed];
    assert.deepEqual(
        digest.places.map(({ path }) => path),
        [`${failed}/`, `${own}/`],
    );
});

test("campaign review digest keeps an observation without an inspection as an interrupted one", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    const directory = `observations/after-cleanup-11111111/${failed}`;
    fixture.exported(directory, "captures", [[{}, {}]]);
    const digest = fixture.digests([failed])[failed];
    assert.deepEqual(digest.places, [
        { path: `${failed}/`, state: "scenario" },
        { path: `${directory}/`, state: "unfinished_observation" },
    ]);
    assert.deepEqual(digest.captureExport, { rows: 2, complete: true });
});

test("campaign review digest orders interrupted observations whose start time is not a number last", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    for (const [name, startedAt] of [
        ["after-cleanup-aaaaaaaa", "unknown"],
        ["after-cleanup-bbbbbbbb", 9],
        ["after-cleanup-cccccccc", 5],
    ])
        fixture.retain(name, null, {
            startedAt,
            captures: [[{}]],
            finished: false,
        });
    const digest = fixture.digests([failed])[failed];
    assert.deepEqual(
        digest.places.map(({ path }) => path.split("/")[1]),
        [
            "",
            "after-cleanup-bbbbbbbb",
            "after-cleanup-cccccccc",
            "after-cleanup-aaaaaaaa",
        ],
    );
});

test("campaign review digest keeps the framing origin and the saved, published, snapshot precedence", async (t) => {
    const fixture = await digestFixture(t);
    const [saved, published, snapshot] = fixture.scenarios;
    const framing = (scope, origin) => ({
        content: { scope },
        eventBasis: { kind: "none" },
        origin,
        revision: 1,
        eventChoice: { kind: "none" },
    });
    fixture.place(saved, "agent-saved-framing.json", {
        ...framing("Saved", "agent"),
        unprojected: "not for the digest",
    });
    fixture.place(saved, "published-backend.json", {
        framing: framing("Published", "agent"),
    });
    fixture.place(saved, "snapshot.json", {
        framing: framing("Snapshot", "agent"),
    });
    fixture.place(published, "published-backend.json", {
        framing: framing("Published", "agent"),
    });
    fixture.place(published, "snapshot.json", {
        framing: framing("Snapshot", "agent"),
    });
    fixture.place(snapshot, "snapshot.json", {
        framing: framing("Snapshot", "initial"),
    });
    const digests = fixture.digests([saved, published, snapshot]);
    assert.deepEqual(digests[saved].framing, framing("Saved", "agent"));
    assert.deepEqual(digests[saved].files.toSorted(), [
        `${saved}/agent-saved-framing.json`,
        `${saved}/published-backend.json`,
        `${saved}/snapshot.json`,
    ]);
    assert.equal(digests[published].framing.content.scope, "Published");
    assert.equal(digests[snapshot].framing.content.scope, "Snapshot");
    assert.equal(digests[snapshot].framing.origin, "initial");
});

test("campaign review digest says a published reply exists when only its identity is retained", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    const [userOnly] = fixture.scenarios;
    // A failed scenario writes no published-backend.json; its snapshot still names the last message.
    fixture.retain("after-cleanup-11111111", 100, {
        lastMessage: {
            _id: "message-1",
            role: "assistant",
            delivery: "reply",
            bodyTextId: "text-1",
            contentHash: "hash-1",
        },
    });
    fixture.place(userOnly, "snapshot.json", {
        lastMessage: { role: "user", contentHash: "hash-2" },
    });
    const noHash = fixture.scenarios[1];
    fixture.place(noHash, "snapshot.json", {
        lastMessage: { role: "assistant", delivery: "reply" },
    });
    // The published message wins over the snapshot's when both name one.
    const both = fixture.scenarios[2];
    fixture.place(both, "published-backend.json", {
        lastMessage: {
            role: "assistant",
            delivery: "reply",
            contentHash: "published-hash",
        },
    });
    fixture.place(both, "snapshot.json", {
        lastMessage: {
            role: "assistant",
            delivery: "reply",
            contentHash: "snapshot-hash",
        },
    });
    // An approval notice is an assistant message but not a reply to the analyst.
    const notice = "scenario-notice";
    fixture.place(notice, "snapshot.json", {
        lastMessage: {
            _id: "notice-1",
            role: "assistant",
            delivery: "notice",
            contentHash: "notice-hash",
        },
    });
    const digests = fixture.digests([failed, userOnly, noHash, both, notice]);
    assert.deepEqual(digests[notice].reply, { status: "unavailable" });
    assert.deepEqual(digests[failed].reply, {
        status: "published_text_not_retained",
        messageId: "message-1",
        contentHash: "hash-1",
    });
    assert.deepEqual(digests[userOnly].reply, { status: "unavailable" });
    assert.deepEqual(digests[noHash].reply, { status: "unavailable" });
    assert.deepEqual(digests[both].reply, {
        status: "published_text_not_retained",
        contentHash: "published-hash",
    });
});

test("campaign review digest flags a reply excerpt cut at the preview limit without splitting a character", async (t) => {
    const { sha256 } = await import(
        "../../../scripts/evaluations/qualification/protocol.ts"
    );
    const { REVIEW_EVIDENCE_POLICY } = await import(
        "../../../convex/resourcePolicy.ts"
    );
    const limit = REVIEW_EVIDENCE_POLICY.searchPreviewCharacters;
    const fixture = await digestFixture(t);
    const [exact, longer] = fixture.scenarios;
    const reply = (text) => ({
        publishedReply: { text, contentHash: sha256(text) },
    });
    const fits = "a".repeat(limit);
    // The emoji is one character made of two UTF-16 units, straddling the limit.
    const cut = `${"a".repeat(limit - 1)}😀b`;
    fixture.place(exact, "published-backend.json", reply(fits));
    fixture.place(longer, "published-backend.json", reply(cut));
    const digests = fixture.digests([exact, longer]);
    assert.deepEqual(digests[exact].reply, {
        status: "available",
        excerpt: fits,
        truncated: false,
    });
    assert.equal(digests[longer].reply.truncated, true);
    assert(digests[longer].reply.excerpt.isWellFormed());
    assert(digests[longer].reply.excerpt.endsWith("😀"));
});

test("campaign review digest tells an empty complete export from an absent one", async (t) => {
    const fixture = await digestFixture(t);
    const [empty] = fixture.scenarios;
    const { failed } = fixture;
    fixture.exported(empty, "captures", [[]]);
    const digests = fixture.digests([empty, failed]);
    assert.deepEqual(digests[empty].captureExport, { rows: 0, complete: true });
    assert.equal(digests[empty].invocationExport, null);
    assert.equal(digests[empty].framing, null);
    assert.equal(digests[failed].captureExport, null);
    assert.equal(digests[failed].invocationExport, null);
});

test("campaign review digest names the file of an exported page it cannot read", async (t) => {
    const noRows = await digestFixture(t);
    const [first] = noRows.scenarios;
    noRows.place(first, "invocations-1.json", { isDone: true });
    assert.throws(() => noRows.digests([first]), {
        code: "ERR_ASSERTION",
        message: new RegExp(`${first}/invocations-1.json`),
    });
    const truncated = await digestFixture(t);
    truncated.raw(first, "captures-1.json", '{"page":[{}');
    assert.throws(() => truncated.digests([first]), {
        code: "ERR_ASSERTION",
        message: new RegExp(`${first}/captures-1.json`),
    });
    const inspection = await digestFixture(t);
    inspection.raw(
        "observations/after-cleanup-11111111",
        "inspection.json",
        "{",
    );
    assert.throws(() => inspection.digests([first]), {
        code: "ERR_ASSERTION",
        message: /observations\/after-cleanup-11111111\/inspection\.json/,
    });
    const notAnObject = await digestFixture(t);
    notAnObject.raw(
        "observations/after-cleanup-11111111",
        "inspection.json",
        "null",
    );
    assert.throws(() => notAnObject.digests([first]), {
        code: "ERR_ASSERTION",
        message:
            /observations\/after-cleanup-11111111\/inspection\.json holds no inspection/,
    });
});

test("campaign review navigation without digests does not read observation inspections", async (t) => {
    const fixture = await digestFixture(t);
    fixture.raw("observations/after-cleanup-11111111", "inspection.json", "{");
    assert.deepEqual(fixture.digests(fixture.scenarios, false), {});
});

test("campaign review digest tells a run without source preparation from one whose preparation captured nothing", async (t) => {
    const fixture = await digestFixture(t);
    const [none, prepared, unknown] = fixture.scenarios;
    // An unprepared run exports an empty, complete captures page just like a preparation without captures.
    for (const scenario of [none, prepared])
        fixture.exported(scenario, "captures", [[]]);
    fixture.place(none, "snapshot.json", { run: { _id: "run-1" } });
    // A successful scenario's published-backend.json carries the run too, and is read first.
    fixture.place(prepared, "published-backend.json", {
        run: { _id: "run-2", sourcePreparationId: "preparation-2" },
    });
    fixture.place(prepared, "snapshot.json", { run: { _id: "run-2" } });
    const digests = fixture.digests([none, prepared, unknown]);
    assert.equal(digests[none].sourcePreparation, false);
    assert.equal(digests[prepared].sourcePreparation, true);
    assert.equal(digests[unknown].sourcePreparation, null);
    assert.deepEqual(
        digests[none].captureExport,
        digests[prepared].captureExport,
    );
});

test("campaign review milestones name only evidence in the frozen index", async (t) => {
    const { campaignReviewNavigation } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const fixture = await digestFixture(t);
    const [frozen, later] = fixture.scenarios;
    fixture.place(frozen, "agent-saved-framing.json", { content: {} });
    fixture.place(frozen, "actual-start-input.json", {});
    fixture.place(frozen, "sources-prepared-observation.json", {});
    const template = campaignReviewTemplate(fixture.root);
    // Written after the evidence revision was frozen, so the reviewer cannot read it.
    fixture.place(later, "agent-saved-framing.json", { content: {} });
    const { milestoneEvidence } = campaignReviewNavigation(
        fixture.root,
        template.evidenceHash,
        [frozen, later],
    );
    assert.deepEqual(milestoneEvidence, {
        [frozen]: {
            savedFraming: `${frozen}/agent-saved-framing.json`,
            firstSourcesInput: `${frozen}/actual-start-input.json`,
            sourcesPrepared: `${frozen}/sources-prepared-observation.json`,
        },
        [later]: {
            savedFraming: null,
            firstSourcesInput: null,
            sourcesPrepared: null,
        },
    });
});
