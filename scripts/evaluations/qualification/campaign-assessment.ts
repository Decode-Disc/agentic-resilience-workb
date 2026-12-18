import assert from "node:assert/strict";
import {
    closeSync,
    constants,
    existsSync,
    fstatSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    readSync,
    writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import {
    type CampaignManifest,
    campaignManifestSchema,
} from "../../../convex/qualificationCampaignPolicy.ts";
import {
    REVIEW_EVIDENCE_POLICY,
    REVIEW_REPORT_MAX_BYTES,
} from "../../../convex/resourcePolicy.ts";
import {
    readCampaignJson as read,
    saveCampaignJson as save,
} from "./campaign-artifacts.ts";
import { candidateHash, sha256 } from "./protocol.ts";

/** Binds each semantic judgment to preserved bytes, including Sources requests and captures. */
export function campaignReviewTemplate(
    root: string,
    options: { recovery?: boolean } = {},
) {
    const retained = read(join(root, "campaign-lot.json")) as {
        manifest: CampaignManifest;
        candidateHash: string;
        fingerprints: Record<string, string>;
    };
    const manifest = campaignManifestSchema.parse(retained.manifest);
    const files: Record<string, string> = {};
    const collect = (directory: string) => {
        for (const item of readdirSync(directory, { withFileTypes: true })) {
            const path = join(directory, item.name);
            if (directory === root && item.name.startsWith("automated-review-"))
                continue;
            if (item.isDirectory()) collect(path);
            else if (
                !item.name.startsWith("assessment-") &&
                !(
                    directory === root &&
                    /^(?:review-template|evidence-index)(?:-[a-f0-9]{64})?\.json$/.test(
                        item.name,
                    )
                )
            )
                files[relative(root, path)] = sha256(readFileSync(path));
        }
    };
    for (const [path, expected] of Object.entries(retained.fingerprints)) {
        if (expected !== "deleted")
            assert.equal(
                sha256(readFileSync(join(root, "code", path))),
                expected,
                "Preserved candidate changed",
            );
    }
    const freeze = (name: string, value: unknown) => {
        const path = join(root, `${name}.json`);
        if (existsSync(path))
            assert.deepEqual(
                read(path),
                value,
                "Frozen evidence revision changed",
            );
        else
            writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, {
                mode: 0o600,
                flag: "wx",
            });
    };
    const indexPath = join(root, "evidence-index.json");
    const templatePath = join(root, "review-template.json");
    const currentHash = existsSync(templatePath)
        ? (read(templatePath) as { evidenceHash: string }).evidenceHash
        : undefined;
    if (currentHash !== undefined)
        assert(/^[a-f0-9]{64}$/.test(currentHash), "Invalid evidence revision");
    const currentIndex = currentHash
        ? join(root, `evidence-index-${currentHash}.json`)
        : indexPath;
    if (options.recovery && currentHash) {
        const previous = read(
            existsSync(currentIndex) ? currentIndex : indexPath,
        ) as Record<string, string>;
        assert.equal(
            candidateHash(previous),
            currentHash,
            "Evidence revision unavailable",
        );
        freeze(`evidence-index-${currentHash}`, previous);
        freeze(`review-template-${currentHash}`, read(templatePath));
    }
    let evidence: Record<string, string>;
    if (!options.recovery && existsSync(currentIndex))
        evidence = read(currentIndex) as Record<string, string>;
    else if (!options.recovery && existsSync(indexPath))
        evidence = read(indexPath) as Record<string, string>;
    else {
        collect(root);
        evidence = files;
        if (!existsSync(indexPath)) save(root, "evidence-index", evidence);
    }
    const evidenceHash = candidateHash(evidence);
    if (!options.recovery && currentHash)
        assert.equal(
            evidenceHash,
            currentHash,
            "Evidence revision unavailable",
        );
    for (const [path, expected] of Object.entries(evidence))
        assert.equal(
            sha256(readFileSync(join(root, path))),
            expected,
            "Stale campaign evidence",
        );
    freeze(`evidence-index-${evidenceHash}`, evidence);
    const template = {
        candidateHash: retained.candidateHash,
        batteryHash: manifest.batteryHash,
        evidenceHash,
        cases: manifest.expectations.map((c) => ({
            id: c.id,
            checks: Object.fromEntries(
                c.checks.map((check) => [
                    typeof check === "string" ? check : check.id,
                    "inconclusive",
                ]),
            ),
            finding: "",
            evidence: [] as string[],
        })),
    };
    freeze(`review-template-${evidenceHash}`, template);
    return template;
}

function readIndexedEvidence(
    root: string,
    evidenceIndex: Record<string, string>,
    path: string,
    maxBytes: number,
) {
    assert(
        typeof path === "string" &&
            !isAbsolute(path) &&
            path
                .split(sep)
                .every(
                    (part) => part !== "" && part !== "." && part !== "..",
                ) &&
            Object.hasOwn(evidenceIndex, path),
        "Invalid indexed review evidence reference",
    );
    assert(
        process.platform === "linux",
        "Race-safe evidence reading requires Linux",
    );
    const descriptors: number[] = [];
    let fd: number;
    try {
        let directory = openSync(
            sep,
            constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        );
        descriptors.push(directory);
        for (const part of resolve(root).split(sep).filter(Boolean)) {
            directory = openSync(
                `/proc/self/fd/${directory}/${part}`,
                constants.O_RDONLY |
                    constants.O_DIRECTORY |
                    constants.O_NOFOLLOW,
            );
            descriptors.push(directory);
        }
        const parts = path.split(sep);
        for (const part of parts.slice(0, -1)) {
            directory = openSync(
                `/proc/self/fd/${directory}/${part}`,
                constants.O_RDONLY |
                    constants.O_DIRECTORY |
                    constants.O_NOFOLLOW,
            );
            descriptors.push(directory);
        }
        fd = openSync(
            `/proc/self/fd/${directory}/${parts.at(-1)}`,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        descriptors.push(fd);
        const stat = fstatSync(fd);
        assert(stat.isFile(), "Invalid review evidence file");
        assert(stat.size <= maxBytes, "Review evidence byte limit exceeded");
        const buffer = Buffer.allocUnsafe(stat.size + 1);
        let length = 0;
        while (length < buffer.length) {
            const count = readSync(
                fd,
                buffer,
                length,
                buffer.length - length,
                null,
            );
            if (count === 0) break;
            length += count;
        }
        assert(length <= maxBytes, "Review evidence byte limit exceeded");
        const content = buffer.subarray(0, length);
        assert.equal(
            sha256(content),
            evidenceIndex[path],
            "Stale review evidence",
        );
        return content;
    } catch (error) {
        if (
            error instanceof Error &&
            "code" in error &&
            (error.code === "ELOOP" || error.code === "ENOTDIR")
        )
            throw new Error("Invalid review evidence path or symlink", {
                cause: error,
            });
        throw error;
    } finally {
        for (let i = descriptors.length - 1; i >= 0; i--) {
            const descriptor = descriptors[i];
            if (descriptor !== undefined) closeSync(descriptor);
        }
    }
}

function writeSnapshotFile(root: string, path: string, content: Buffer) {
    assert(
        process.platform === "linux",
        "Race-safe evidence snapshots require Linux",
    );
    const descriptors: number[] = [];
    try {
        let directory = openSync(
            sep,
            constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        );
        descriptors.push(directory);
        for (const part of resolve(root).split(sep).filter(Boolean)) {
            directory = openSync(
                `/proc/self/fd/${directory}/${part}`,
                constants.O_RDONLY |
                    constants.O_DIRECTORY |
                    constants.O_NOFOLLOW,
            );
            descriptors.push(directory);
        }
        const parts = path.split(sep);
        for (const part of parts.slice(0, -1)) {
            const next = `/proc/self/fd/${directory}/${part}`;
            try {
                mkdirSync(next, { mode: 0o700 });
            } catch (error) {
                if (
                    !(
                        error instanceof Error &&
                        "code" in error &&
                        error.code === "EEXIST"
                    )
                )
                    throw error;
            }
            directory = openSync(
                next,
                constants.O_RDONLY |
                    constants.O_DIRECTORY |
                    constants.O_NOFOLLOW,
            );
            descriptors.push(directory);
        }
        const destination = `/proc/self/fd/${directory}/${parts.at(-1)}`;
        let fd: number;
        try {
            fd = openSync(
                destination,
                constants.O_WRONLY |
                    constants.O_CREAT |
                    constants.O_EXCL |
                    constants.O_NOFOLLOW,
                0o600,
            );
        } catch (error) {
            if (
                !(
                    error instanceof Error &&
                    "code" in error &&
                    error.code === "EEXIST"
                )
            )
                throw error;
            const existing = readIndexedEvidence(
                root,
                { [path]: sha256(content) },
                path,
                content.length,
            );
            assert.deepEqual(
                existing,
                content,
                "Incomplete evidence snapshot changed",
            );
            return;
        }
        descriptors.push(fd);
        writeFileSync(fd, content, { flush: true });
    } catch (error) {
        if (
            error instanceof Error &&
            "code" in error &&
            (error.code === "ELOOP" || error.code === "ENOTDIR")
        )
            throw new Error("Invalid review evidence path or symlink", {
                cause: error,
            });
        throw error;
    } finally {
        for (let i = descriptors.length - 1; i >= 0; i--) {
            const fd = descriptors[i];
            if (fd !== undefined) closeSync(fd);
        }
    }
}

function reviewEvidenceIndex(root: string, evidenceHash: string) {
    assert(/^[a-f0-9]{64}$/.test(evidenceHash), "Invalid evidence revision");
    const index = read(
        join(root, `evidence-index-${evidenceHash}.json`),
    ) as Record<string, string>;
    assert.equal(candidateHash(index), evidenceHash, "Stale evidence index");
    return index;
}
/** Derives reviewer navigation from frozen inventory and verified scenario evidence. */
export function campaignReviewNavigation(
    root: string,
    evidenceHash: string,
    scenarioIds: string[],
    includeDigests = true,
) {
    const evidence = reviewEvidenceIndex(root, evidenceHash);
    const observationPrefixes = [
        ...new Set(
            Object.keys(evidence).flatMap((path) => {
                const prefix = /^observations\/[^/]+\//.exec(path)?.[0];
                return prefix ? [prefix] : [];
            }),
        ),
    ].sort();
    /** Reads an indexed JSON file; an unreadable one fails naming the file instead of a bare parse error. */
    const readJson = (path: string) => {
        try {
            return JSON.parse(
                readIndexedEvidence(
                    root,
                    evidence,
                    path,
                    REVIEW_EVIDENCE_POLICY.maxFileBytes,
                ).toString("utf8"),
            );
        } catch (error) {
            if (error instanceof SyntaxError)
                assert.fail(`Evidence file ${path} is not valid JSON`);
            throw error;
        }
    };
    // Rerun cleanups leave several observations whose directory names are random, so they are ordered by the time their inspection records: finished ones first, newest first, then interrupted ones, which still hold real if partial evidence. One without an inspection counts as interrupted.
    const observations = includeDigests
        ? observationPrefixes
              .map((prefix) => {
                  const path = `${prefix}inspection.json`;
                  const inspection = Object.hasOwn(evidence, path)
                      ? readJson(path)
                      : {};
                  assert(
                      inspection !== null && typeof inspection === "object",
                      `Evidence file ${path} holds no inspection`,
                  );
                  const finished = typeof inspection.completedAt === "number";
                  return {
                      prefix,
                      finished,
                      at: finished
                          ? inspection.completedAt
                          : typeof inspection.startedAt === "number"
                            ? inspection.startedAt
                            : 0,
                  };
              })
              .sort(
                  (a, b) =>
                      Number(b.finished) - Number(a.finished) || b.at - a.at,
              )
        : [];
    const evidencePaths = Object.keys(evidence);
    const scenarioStatuses: Record<
        string,
        "completed" | "failed" | "started" | "not_run"
    > = {};
    if (Object.hasOwn(evidence, "progress.jsonl")) {
        const journal = readCampaignReviewEvidence(
            root,
            evidenceHash,
            "progress.jsonl",
            REVIEW_EVIDENCE_POLICY.maxFileBytes,
        );
        for (const id of scenarioIds) scenarioStatuses[id] = "not_run";
        for (const line of journal.split("\n").filter(Boolean)) {
            const entry = z
                .object({
                    scenario: z.string().optional(),
                    event: z.string(),
                    executionIntegrity: z.string().optional(),
                })
                .parse(JSON.parse(line));
            if (
                !entry.scenario ||
                !Object.hasOwn(scenarioStatuses, entry.scenario)
            )
                continue;
            if (entry.event === "started")
                scenarioStatuses[entry.scenario] = "started";
            if (entry.event === "finished")
                scenarioStatuses[entry.scenario] =
                    entry.executionIntegrity === "failed"
                        ? "failed"
                        : "completed";
        }
        for (const id of scenarioIds) {
            const path = `${id}/failure.json`;
            if (Object.hasOwn(evidence, path)) {
                readCampaignReviewEvidence(
                    root,
                    evidenceHash,
                    path,
                    REVIEW_EVIDENCE_POLICY.maxFileBytes,
                );
                scenarioStatuses[id] = "failed";
            }
        }
    }
    // Each relayed model call: the dispatched request, the model's raw response and what the application received.
    const modelExchanges = Object.keys(evidence)
        .flatMap((path) => {
            const match = /^upstream-(\d+)\.sse$/.exec(path);
            if (!match) return [];
            const call = Number(match[1]);
            const indexed = (candidate: string) =>
                Object.hasOwn(evidence, candidate) ? candidate : null;
            return [
                {
                    call,
                    request: indexed(`request-${call}.json`),
                    response: path,
                    delivered: indexed(`delivered-${call}.sse`),
                },
            ];
        })
        .sort((a, b) => a.call - b.call);
    const scenarioDigests = Object.fromEntries(
        (includeDigests ? scenarioIds : []).map((id) => {
            const files: string[] = [];
            // A finished scenario keeps its artifacts in its own directory; a failed or interrupted one leaves them only in the cleanup observations.
            const places = [
                { path: `${id}/`, state: "scenario" },
                ...observations.map(({ prefix, finished }) => ({
                    path: `${prefix}${id}/`,
                    state: finished
                        ? "finished_observation"
                        : "unfinished_observation",
                })),
            ].filter(({ path }) =>
                evidencePaths.some((candidate) => candidate.startsWith(path)),
            );
            const located = (file: string) =>
                places
                    .map(({ path }) => `${path}${file}`)
                    .find((path) => Object.hasOwn(evidence, path));
            function verified(name: string) {
                const path = located(`${name}.json`);
                if (!path) return;
                files.push(path);
                return readJson(path);
            }
            /**
             * Reads an export the runner writes as one numbered file per page, from the first place that holds it to its last page.
             * A complete export wins over a partial one, however recent; with no complete export the first partial one is reported as incomplete.
             * `null` means no place retains its first page.
             */
            function exported(stem: string) {
                let partial: { rows: number; first: string } | undefined;
                for (const { path: place } of places) {
                    const first = `${place}${stem}-1.json`;
                    if (!Object.hasOwn(evidence, first)) continue;
                    let rows = 0;
                    let complete = false;
                    for (
                        let page = 1;
                        Object.hasOwn(evidence, `${place}${stem}-${page}.json`);
                        page++
                    ) {
                        const path = `${place}${stem}-${page}.json`;
                        const body = readJson(path);
                        assert(
                            Array.isArray(body?.page),
                            `Exported evidence page ${path} holds no rows`,
                        );
                        rows += body.page.length;
                        complete = body.isDone === true;
                    }
                    if (complete) {
                        files.push(first);
                        return { rows, complete };
                    }
                    partial ??= { rows, first };
                }
                if (!partial) return null;
                files.push(partial.first);
                return { rows: partial.rows, complete: false };
            }
            const saved = verified("agent-saved-framing");
            const published = verified("published-backend");
            let snapshotRead = false;
            let snapshotValue: ReturnType<typeof verified>;
            const snapshot = () => {
                if (!snapshotRead) {
                    snapshotValue = verified("snapshot");
                    snapshotRead = true;
                }
                return snapshotValue;
            };
            const framing = saved ?? published?.framing ?? snapshot()?.framing;
            const captureExport = exported("captures");
            const invocationExport = exported("invocations");
            const text = published?.publishedReply?.text;
            if (typeof text === "string")
                assert.equal(
                    sha256(text),
                    published.publishedReply.contentHash,
                    "Published reply hash changed",
                );
            const lastMessage =
                published?.lastMessage ?? snapshot()?.lastMessage;
            // An unprepared run exports an empty, complete captures page, so the run says whether one exists.
            const run = published?.run ?? snapshot()?.run;
            const characters = Array.from(typeof text === "string" ? text : "");
            const reply =
                typeof text === "string"
                    ? {
                          status: "available",
                          excerpt: characters
                              .slice(
                                  0,
                                  REVIEW_EVIDENCE_POLICY.searchPreviewCharacters,
                              )
                              .join(""),
                          truncated:
                              characters.length >
                              REVIEW_EVIDENCE_POLICY.searchPreviewCharacters,
                      }
                    : lastMessage?.role === "assistant" &&
                        lastMessage.delivery === "reply" &&
                        typeof lastMessage.contentHash === "string"
                      ? {
                            // A reply was published, but its text is in no file the review holds.
                            status: "published_text_not_retained",
                            ...(typeof lastMessage._id === "string" && {
                                messageId: lastMessage._id,
                            }),
                            contentHash: lastMessage.contentHash,
                        }
                      : { status: "unavailable" };
            return [
                id,
                {
                    framing: framing
                        ? {
                              ...Object.fromEntries(
                                  [
                                      "content",
                                      "eventBasis",
                                      "origin",
                                      "revision",
                                      "eventChoice",
                                  ]
                                      .filter((key) =>
                                          Object.hasOwn(framing, key),
                                      )
                                      .map((key) => [key, framing[key]]),
                              ),
                          }
                        : null,
                    reply,
                    files,
                    places,
                    sourcePreparation: run
                        ? typeof run.sourcePreparationId === "string"
                        : null,
                    captureExport,
                    invocationExport,
                },
            ];
        }),
    );
    const indexed = (path: string) =>
        Object.hasOwn(evidence, path) ? path : null;
    const milestoneEvidence = Object.fromEntries(
        scenarioIds.map((id) => [
            id,
            {
                savedFraming: indexed(`${id}/agent-saved-framing.json`),
                firstSourcesInput: indexed(`${id}/actual-start-input.json`),
                sourcesPrepared: indexed(
                    `${id}/sources-prepared-observation.json`,
                ),
            },
        ]),
    );
    return {
        observationPrefixes,
        scenarioStatuses,
        modelExchanges,
        scenarioDigests,
        milestoneEvidence,
    };
}

/** Lists a bounded page of paths in a frozen evidence index. */
export function listCampaignReviewEvidence(
    root: string,
    evidenceHash: string,
    cursor = 0,
    limit: number = REVIEW_EVIDENCE_POLICY.inventoryPageSize,
) {
    assert(
        Number.isSafeInteger(cursor) &&
            cursor >= 0 &&
            Number.isSafeInteger(limit) &&
            limit > 0 &&
            limit <= REVIEW_EVIDENCE_POLICY.maxInventoryPageSize,
        "Invalid evidence inventory range",
    );
    const paths = Object.keys(reviewEvidenceIndex(root, evidenceHash)).sort();
    assert(cursor <= paths.length, "Invalid evidence inventory range");
    const end = Math.min(paths.length, cursor + limit);
    return {
        paths: paths.slice(cursor, end),
        nextCursor: end < paths.length ? end : null,
    };
}

/** Searches verified indexed bytes, with explicit continuation rather than an implied whole-corpus absence. */
export function searchCampaignReviewEvidence(
    root: string,
    evidenceHash: string,
    options: {
        pattern: string;
        path?: string;
        ignoreCase?: boolean;
        limit?: number;
        cursor?: string | null;
        signal?: AbortSignal;
    },
) {
    const { pattern, signal } = options;
    const limit = options.limit ?? REVIEW_EVIDENCE_POLICY.searchPageSize;
    const scope = options.path === "." ? "" : (options.path ?? "");
    assert(
        typeof pattern === "string" &&
            pattern.length > 0 &&
            Buffer.byteLength(pattern) <=
                REVIEW_EVIDENCE_POLICY.maxSearchPatternBytes,
        "Invalid evidence search pattern",
    );
    assert(
        Number.isSafeInteger(limit) &&
            limit > 0 &&
            limit <= REVIEW_EVIDENCE_POLICY.maxSearchResults,
        "Invalid evidence search limit",
    );
    assert(
        !isAbsolute(scope) &&
            !scope.includes("\\") &&
            (scope === "" ||
                scope
                    .split("/")
                    .every(
                        (part) => part !== ".." && part !== "." && part !== "",
                    )),
        "Invalid evidence search scope",
    );
    signal?.throwIfAborted();
    const index = reviewEvidenceIndex(root, evidenceHash);
    const paths = Object.keys(index)
        .filter(
            (path) => !scope || path === scope || path.startsWith(`${scope}/`),
        )
        .sort();
    assert(!scope || paths.length > 0, "Evidence search scope is not indexed");
    const query = sha256(
        JSON.stringify({
            evidenceHash,
            pattern,
            scope,
            ignoreCase: Boolean(options.ignoreCase),
        }),
    );
    let file = 0;
    let line = 0;
    if (options.cursor) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(
                Buffer.from(options.cursor, "base64url").toString("utf8"),
            );
        } catch {
            throw new Error("Invalid evidence search cursor");
        }
        assert(
            parsed &&
                typeof parsed === "object" &&
                "query" in parsed &&
                parsed.query === query &&
                "file" in parsed &&
                typeof parsed.file === "number" &&
                Number.isSafeInteger(parsed.file) &&
                parsed.file >= 0 &&
                parsed.file < paths.length &&
                "line" in parsed &&
                typeof parsed.line === "number" &&
                Number.isSafeInteger(parsed.line) &&
                parsed.line >= 0,
            "Invalid evidence search cursor",
        );
        file = parsed.file;
        line = parsed.line;
    }
    const matches: Array<{
        path: string;
        line: number;
        offset: number;
        content: string;
        truncated: boolean;
    }> = [];
    assert(
        "escape" in RegExp && typeof RegExp.escape === "function",
        "Literal search requires native RegExp.escape support",
    );
    const escaped: unknown = RegExp.escape(pattern);
    assert(typeof escaped === "string");
    const matcher = new RegExp(escaped, options.ignoreCase ? "iu" : "u");
    let bytes = 0;
    let scanned = 0;
    const continuation = () =>
        Buffer.from(JSON.stringify({ query, file, line })).toString(
            "base64url",
        );
    for (
        ;
        file < paths.length && scanned < REVIEW_EVIDENCE_POLICY.maxSearchFiles;
        file++, scanned++
    ) {
        signal?.throwIfAborted();
        const path = paths[file];
        assert(path);
        const content = new TextDecoder("utf-8", { fatal: true }).decode(
            readIndexedEvidence(
                root,
                index,
                path,
                REVIEW_EVIDENCE_POLICY.maxFileBytes,
            ),
        );
        let position = 0;
        let offset = 0;
        let currentLine = 0;
        for (;;) {
            signal?.throwIfAborted();
            const newline = content.indexOf("\n", position);
            const text = content.slice(
                position,
                newline < 0 ? content.length : newline,
            );
            if (currentLine >= line) {
                line = currentLine;
                const at = matcher.exec(text)?.index ?? -1;
                if (at >= 0) {
                    const start = Math.max(
                        0,
                        at - REVIEW_EVIDENCE_POLICY.searchLeadingCharacters,
                    );
                    const preview = text.slice(
                        start,
                        start + REVIEW_EVIDENCE_POLICY.searchPreviewCharacters,
                    );
                    const match = {
                        path,
                        line: line + 1,
                        offset:
                            offset + Buffer.byteLength(text.slice(0, at)) + 1,
                        content: preview,
                        truncated:
                            start > 0 || start + preview.length < text.length,
                    };
                    const size = Buffer.byteLength(JSON.stringify(match));
                    if (bytes + size > REVIEW_EVIDENCE_POLICY.maxPageBytes)
                        return {
                            matches,
                            nextCursor: continuation(),
                            truncated: true,
                        };
                    matches.push(match);
                    bytes += size;
                    if (matches.length === limit) {
                        line++;
                        return {
                            matches,
                            nextCursor: continuation(),
                            truncated: true,
                        };
                    }
                }
            }
            offset += Buffer.byteLength(text) + 1;
            currentLine++;
            if (newline < 0) break;
            position = newline + 1;
        }
        assert(line <= currentLine, "Invalid evidence search cursor");
        line = 0;
    }
    return {
        matches,
        nextCursor: file < paths.length ? continuation() : null,
        truncated: file < paths.length,
    };
}

/** Reads a bounded UTF-8 window after verifying the entire frozen file. */
export function readCampaignReviewEvidenceWindow(
    root: string,
    evidenceHash: string,
    path: string,
    offset = 0,
    maxBytes: number = REVIEW_EVIDENCE_POLICY.defaultReadBytes,
) {
    assert(
        Number.isSafeInteger(offset) &&
            offset >= 0 &&
            Number.isSafeInteger(maxBytes) &&
            maxBytes >= 4 &&
            maxBytes <= REVIEW_EVIDENCE_POLICY.maxPageBytes,
        "Invalid evidence window",
    );
    const content = readIndexedEvidence(
        root,
        reviewEvidenceIndex(root, evidenceHash),
        path,
        REVIEW_EVIDENCE_POLICY.maxFileBytes,
    );
    assert(
        offset <= content.length &&
            (offset === content.length ||
                (content.readUInt8(offset) & 0xc0) !== 0x80),
        "Invalid evidence window offset",
    );
    let end = Math.min(content.length, offset + maxBytes);
    while (end < content.length && (content.readUInt8(end) & 0xc0) === 0x80)
        end--;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
        content.subarray(offset, end),
    );
    return { content: text, nextOffset: end, totalBytes: content.length };
}

/** Reads only bytes retained in the selected, hash-bound evidence revision. */
export function readCampaignReviewEvidence(
    root: string,
    evidenceHash: string,
    path: string,
    maxBytes: number,
) {
    assert(
        Number.isSafeInteger(maxBytes) && maxBytes > 0,
        "Invalid evidence byte limit",
    );
    return readIndexedEvidence(
        root,
        reviewEvidenceIndex(root, evidenceHash),
        path,
        maxBytes,
    ).toString("utf8");
}

export const campaignReviewVerdicts = [
    "passed",
    "failed",
    "inconclusive",
] as const;

/** Correctable model-output errors, distinct from evidence or filesystem failures. */
export class CampaignReviewFormatError extends Error {}

const campaignReviewShape = z.object({
    candidateHash: z.string(),
    batteryHash: z.string(),
    evidenceHash: z.string(),
    cases: z.array(
        z.object({
            id: z.string(),
            checks: z.record(z.string(), z.string()),
            finding: z.string(),
            evidence: z.array(z.string()),
        }),
    ),
});

/** Returns the completed frozen snapshot for a claimed revision, when one exists under the lot root. */
function frozenReviewSnapshotRoot(root: string, evidenceHash: unknown) {
    if (
        typeof evidenceHash !== "string" ||
        !/^[a-f0-9]{64}$/.test(evidenceHash)
    )
        return undefined;
    const snapshotRoot = join(
        root,
        `automated-review-evidence-${evidenceHash}`,
    );
    const completePath = join(snapshotRoot, ".complete");
    if (!existsSync(completePath)) return undefined;
    assert.equal(
        readFileSync(completePath, "utf8"),
        evidenceHash,
        "Invalid review evidence snapshot",
    );
    return snapshotRoot;
}

/**
 * Validates review judgments against the selected evidence revision.
 * A complete frozen snapshot for the claimed revision is authoritative over
 * mutable live lot files, so post-freeze journal appends cannot invalidate
 * a review of that revision; snapshot contents remain hash-verified.
 */
export function validateCampaignReview(root: string, review: unknown) {
    const claimedEvidenceHash =
        review !== null && typeof review === "object"
            ? (review as { evidenceHash?: unknown }).evidenceHash
            : undefined;
    const evidenceRoot =
        frozenReviewSnapshotRoot(root, claimedEvidenceHash) ?? root;
    const expected = campaignReviewTemplate(evidenceRoot);
    const evidenceIndex = reviewEvidenceIndex(
        evidenceRoot,
        expected.evidenceHash,
    );
    const parsed = campaignReviewShape.safeParse(review);
    if (!parsed.success)
        throw new CampaignReviewFormatError(
            `Invalid review format: ${parsed.error.issues
                .slice(0, 3)
                .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
                .join("; ")
                .slice(0, 500)}`,
        );
    const input = parsed.data;
    for (const key of ["candidateHash", "batteryHash", "evidenceHash"] as const)
        assert.equal(input[key], expected[key], "Stale campaign review");
    assert(Array.isArray(input.cases));
    if (
        JSON.stringify(input.cases.map((c) => c.id).sort()) !==
        JSON.stringify(expected.cases.map((c) => c.id).sort())
    )
        throw new CampaignReviewFormatError(
            "Review must cover every mandatory case exactly once",
        );
    for (const item of input.cases) {
        const required = expected.cases.find((c) => c.id === item.id);
        assert(required);
        if (
            JSON.stringify(Object.keys(item.checks).sort()) !==
            JSON.stringify(Object.keys(required.checks).sort())
        )
            throw new CampaignReviewFormatError("Review expectations changed");
        if (item.finding.trim().length < 10)
            throw new CampaignReviewFormatError(
                "Evidence-backed finding required",
            );
        if (item.evidence.length === 0)
            throw new CampaignReviewFormatError("Evidence references required");
        for (const path of item.evidence) {
            if (!Object.hasOwn(evidenceIndex, path))
                throw new CampaignReviewFormatError(
                    "Invalid review evidence reference: use an exact indexed relative filename; put passage or record locators in the finding, not the filename",
                );
            readIndexedEvidence(
                evidenceRoot,
                evidenceIndex,
                path,
                Number.MAX_SAFE_INTEGER,
            );
        }
        if (
            !Object.values(item.checks).every((value) =>
                (campaignReviewVerdicts as readonly string[]).includes(value),
            )
        )
            throw new CampaignReviewFormatError("Invalid review verdict");
    }
    // Historical assessment identities include property order and accepted extra fields.
    return review as typeof input;
}

export const CAMPAIGN_REVIEW_REPORT_PATH = "automated-review-report.md";

const campaignReportSchema = z.object({
    path: z.literal(CAMPAIGN_REVIEW_REPORT_PATH),
    candidateHash: z.string(),
    batteryHash: z.string(),
    evidenceHash: z.string(),
    reportHash: z.string(),
    attempt: z.number().int().positive(),
    summary: z.string(),
    assessment: z.enum(["pending", "assessed"]),
    complete: z.boolean().default(true),
    verdict: z.enum(campaignReviewVerdicts).optional(),
});

/** Preserves the model's diagnostic output before any assessment parsing or reconciliation. */
export function retainCampaignReviewReport(
    root: string,
    template: ReturnType<typeof campaignReviewTemplate>,
    text: string,
    attempt: number,
    options: { complete?: boolean; contentAddressed?: boolean } = {},
) {
    assert(
        Number.isSafeInteger(attempt) &&
            attempt > 0 &&
            Buffer.byteLength(text) <= REVIEW_REPORT_MAX_BYTES,
        "Invalid review report",
    );
    const reportHash = sha256(text);
    const retained = join(
        root,
        options.contentAddressed
            ? `automated-review-report-${attempt}-${reportHash}.md`
            : `automated-review-report-${attempt}.md`,
    );
    if (existsSync(retained))
        assert.equal(
            readFileSync(retained, "utf8"),
            text,
            "Retained review report changed",
        );
    else
        writeFileSync(retained, text, { flag: "wx", mode: 0o600, flush: true });
    const report = {
        path: CAMPAIGN_REVIEW_REPORT_PATH,
        candidateHash: template.candidateHash,
        batteryHash: template.batteryHash,
        evidenceHash: template.evidenceHash,
        reportHash,
        attempt,
        complete: options.complete ?? true,
        summary: text.trim().startsWith("{")
            ? "Structured diagnostic output retained; assessment pending."
            : (
                  text
                      .split(/\n/)
                      .find((line) => line.trim() && !line.startsWith("#")) ??
                  "Diagnostic output retained."
              ).slice(0, 500),
        assessment: "pending" as const,
    };
    writeFileSync(join(root, report.path), text, { mode: 0o600, flush: true });
    save(root, "automated-review-report", report);
    return report;
}

/** Verifies the handoff and repairs its projection from a matching acknowledged assessment. */
export function campaignReviewReport(root: string) {
    const path = join(root, "automated-review-report.json");
    if (!existsSync(path)) return null;
    const report = campaignReportSchema.parse(read(path));
    assert.equal(
        sha256(readFileSync(join(root, report.path))),
        report.reportHash,
        "Retained review report changed",
    );
    const receiptPath = join(root, "automated-review-assessment.json");
    if (report.assessment === "assessed" || !existsSync(receiptPath))
        return report;
    const receipt = z
        .object({
            assessmentHash: z.string().regex(/^[a-f0-9]{64}$/),
            verdict: z.enum(campaignReviewVerdicts),
        })
        .parse(read(receiptPath));
    const assessment = read(
        join(root, `assessment-${receipt.assessmentHash}.json`),
    );
    assert.equal(
        sha256(JSON.stringify(assessment)),
        receipt.assessmentHash,
        "Acknowledged assessment changed",
    );
    const accepted = campaignReviewShape
        .extend({
            verdict: z.enum(campaignReviewVerdicts),
            reviewer: z.literal("automated"),
        })
        .parse(assessment);
    for (const key of ["candidateHash", "batteryHash", "evidenceHash"] as const)
        assert.equal(
            accepted[key],
            report[key],
            "Diagnostic report assessment identity changed",
        );
    assert.equal(
        accepted.verdict,
        receipt.verdict,
        "Diagnostic assessment verdict changed",
    );
    const retained = z
        .object({
            kind: z.literal("automated"),
            evidenceHash: z.string(),
            review: campaignReviewShape,
        })
        .parse(read(join(root, "automated-review-result.json")));
    assert.equal(
        retained.evidenceHash,
        report.evidenceHash,
        "Diagnostic report evidence changed",
    );
    assert.deepEqual(
        retained.review,
        campaignReviewShape.parse(assessment),
        "Diagnostic assessment differs from retained review",
    );
    const restored = {
        ...report,
        assessment: "assessed" as const,
        verdict: receipt.verdict,
        summary: accepted.cases[0]?.finding ?? report.summary,
    };
    save(root, "automated-review-report", restored);
    return restored;
}

/** Appends an assessment; a mechanical success cannot fill missing semantic judgments. */
export function assessCampaignLot(
    root: string,
    review: unknown,
    options: { reviewer?: "automated"; evidenceRoot?: string } = {},
) {
    const input = validateCampaignReview(options.evidenceRoot ?? root, review);
    const mechanical = read(join(root, "campaign-result.json")) as {
        completed: boolean;
        cleanupCompleted: boolean;
        failure?: unknown;
    };
    const verdict =
        mechanical.failure ||
        !mechanical.completed ||
        !mechanical.cleanupCompleted ||
        input.cases.some((c) => Object.values(c.checks).includes("failed"))
            ? ("failed" as const)
            : input.cases.every((c) =>
                    Object.values(c.checks).every((v) => v === "passed"),
                )
              ? ("passed" as const)
              : ("inconclusive" as const);
    const assessment = {
        ...input,
        verdict,
        reviewer: options.reviewer ?? "development_agent",
        modelTaskQuality: "limited_to_declared_expectations",
    };
    const assessmentHash = sha256(JSON.stringify(assessment));
    const path = join(root, `assessment-${assessmentHash}.json`);
    if (!existsSync(path))
        writeFileSync(path, `${JSON.stringify(assessment, null, 2)}\n`, {
            flag: "wx",
            mode: 0o600,
        });
    return { assessmentHash, verdict, path };
}

/** Retains one evidence-bound review and hands it off only after reconciliation. */
export async function runCampaignReviewStage(options: {
    root: string;
    evidenceHash: string;
    reconciled: boolean;
    review?: (
        evidenceRoot: string,
    ) => Promise<
        | { status: "pending"; reason: string }
        | { status: "completed"; review: unknown }
    >;
    assess: (assessment: ReturnType<typeof assessCampaignLot>) => Promise<void>;
}) {
    const { root, evidenceHash } = options;
    assert(/^[a-f0-9]{64}$/.test(evidenceHash), "Invalid evidence revision");
    const path = join(root, "automated-review-result.json");
    const receiptPath = join(root, "automated-review-assessment.json");
    assert(
        !existsSync(receiptPath) || existsSync(path),
        "Automated assessment receipt without review",
    );
    if (!existsSync(path) && !options.review) {
        const result = {
            status: "pending" as const,
            reason: "transport_unqualified",
        };
        save(root, "automated-review-status", result);
        return result;
    }
    const evidenceRoot = join(
        root,
        `automated-review-evidence-${evidenceHash}`,
    );
    const complete = join(evidenceRoot, ".complete");
    if (!existsSync(complete)) {
        const index = read(
            join(root, `evidence-index-${evidenceHash}.json`),
        ) as Record<string, string>;
        assert.equal(
            candidateHash(index),
            evidenceHash,
            "Stale evidence index",
        );
        mkdirSync(evidenceRoot, { recursive: true, mode: 0o700 });
        let total = 0;
        for (const file of Object.keys(index)) {
            const bytes = readIndexedEvidence(
                root,
                index,
                file,
                REVIEW_EVIDENCE_POLICY.maxFileBytes,
            );
            total += bytes.length;
            assert(
                total <= REVIEW_EVIDENCE_POLICY.maxSnapshotBytes,
                "Review evidence snapshot limit exceeded",
            );
            writeSnapshotFile(evidenceRoot, file, bytes);
        }
        const template = read(
            join(root, `review-template-${evidenceHash}.json`),
        );
        for (const [name, value] of [
            [`evidence-index-${evidenceHash}.json`, index],
            ["review-template.json", template],
        ] as const) {
            writeSnapshotFile(
                evidenceRoot,
                name,
                Buffer.from(JSON.stringify(value)),
            );
        }
        writeSnapshotFile(evidenceRoot, ".complete", Buffer.from(evidenceHash));
    }
    assert.equal(
        readFileSync(complete, "utf8"),
        evidenceHash,
        "Invalid review evidence snapshot",
    );
    let review: unknown;
    if (existsSync(path)) {
        const retained = read(path) as {
            kind: string;
            evidenceHash: string;
            review: unknown;
        };
        assert.equal(
            retained.kind,
            "automated",
            "Automated review result conflict",
        );
        assert.equal(
            retained.evidenceHash,
            evidenceHash,
            "Automated review evidence changed",
        );
        review = retained.review;
    } else {
        const result = options.review
            ? await options.review(evidenceRoot)
            : { status: "pending" as const, reason: "transport_unqualified" };
        if (result.status === "pending") {
            save(root, "automated-review-status", result);
            return result;
        }
        const validatedReview = validateCampaignReview(
            evidenceRoot,
            result.review,
        );
        assert.equal(
            validatedReview.evidenceHash,
            evidenceHash,
            "Automated review evidence changed",
        );
        review = validatedReview;
        writeFileSync(
            path,
            `${JSON.stringify({ kind: "automated", evidenceHash, review }, null, 2)}\n`,
            { flag: "wx", mode: 0o600, flush: true },
        );
    }
    const validated = validateCampaignReview(evidenceRoot, review);
    assert.equal(
        validated.evidenceHash,
        evidenceHash,
        "Automated review evidence changed",
    );
    const report = campaignReviewReport(root);
    if (report)
        for (const key of [
            "candidateHash",
            "batteryHash",
            "evidenceHash",
        ] as const)
            assert.equal(
                report[key],
                validated[key],
                "Diagnostic report identity changed",
            );
    if (!options.reconciled)
        return { status: "awaiting_reconciliation" as const };
    const assessment = assessCampaignLot(root, validated, {
        reviewer: "automated",
        evidenceRoot,
    });
    if (existsSync(receiptPath)) {
        assert.deepEqual(
            read(receiptPath),
            {
                assessmentHash: assessment.assessmentHash,
                verdict: assessment.verdict,
            },
            "Automated assessment conflict",
        );
    } else {
        await options.assess(assessment);
        writeFileSync(
            receiptPath,
            `${JSON.stringify({ assessmentHash: assessment.assessmentHash, verdict: assessment.verdict })}\n`,
            { flag: "wx", mode: 0o600, flush: true },
        );
    }
    if (report) campaignReviewReport(root);
    return { status: "assessed" as const, assessment };
}

/** Closes the fenced context completely; inspection page size cannot limit campaign cleanup. */
