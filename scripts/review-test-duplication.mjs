import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { parseSync } from "vite";

const git = (...args) =>
    execFileSync("git", args, {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
    });
const paths = (...args) =>
    git(...args)
        .split("\0")
        .filter(Boolean);
const base = git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${process.argv[2] ?? "HEAD"}^{commit}`,
).trim();
const scope = ["src/__tests__", "e2e", "services"];
const isTest = (path) =>
    /\.[cm]?[jt]sx?$/.test(path) &&
    (/^(src\/__tests__|e2e)\//.test(path) ||
        path.includes("/__tests__/") ||
        /\.(spec|test)\.[^.]+$/.test(path));
const trackedAtBase = new Set(
    paths("ls-tree", "-rz", "--name-only", base, "--", ...scope).filter(isTest),
);
const changed = new Set(
    [
        ...paths(
            "diff",
            "--no-renames",
            "--name-only",
            "-z",
            base,
            "--",
            ...scope,
        ),
        ...paths(
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            ...scope,
        ),
    ].filter(isTest),
);

function checkout(path) {
    return lstatSync(path, { throwIfNoEntry: false })?.isFile()
        ? readFileSync(path, "utf8")
        : "";
}

// Preserve locator names and assertion values. A literal typed into a field
// varies between scenarios even when the setup interaction is identical.
function statementKey(statement, text) {
    const call = statement.expression?.argument;
    const input = call?.arguments?.[0];
    if (
        call?.callee?.property?.name === "fill" &&
        input?.type === "Literal" &&
        typeof input.value === "string"
    ) {
        return (
            text.slice(statement.start, input.start) +
            "<fill input>" +
            text.slice(input.end, statement.end)
        );
    }
    return text.slice(statement.start, statement.end);
}

function windows(path, text) {
    const { program, errors } = parseSync(path, text);
    if (errors.length)
        throw new Error(`Cannot parse ${path}: ${errors[0].message}`);
    const result = [];
    const lineStarts = [0];
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1))
        lineStarts.push(i + 1);
    function visit(node) {
        if (!node?.type) return;
        if (node.type === "BlockStatement") {
            for (let i = 2; i < node.body.length; i++) {
                const first = node.body[i - 2],
                    last = node.body[i];
                const key = node.body
                    .slice(i - 2, i + 1)
                    .map((statement) => statementKey(statement, text))
                    .join("\n");
                if (key.length >= 100)
                    result.push({ key, start: first.start, end: last.end });
            }
        }
        for (const value of Object.values(node)) {
            if (Array.isArray(value)) for (const item of value) visit(item);
            else visit(value);
        }
    }
    visit(program);
    return { result, lineStarts };
}

const growth = new Map();
const candidates = new Map();
for (const path of changed) {
    const before = trackedAtBase.has(path)
        ? git("show", `${base}:${path}`)
        : "";
    for (const [text, sign] of [
        [before, -1],
        [checkout(path), 1],
    ]) {
        const { result, lineStarts } = windows(path, text);
        for (const { key } of result)
            growth.set(key, (growth.get(key) ?? 0) + sign);
        if (sign < 0 || !result.length) continue;
        const added = before
            ? [
                  ...git(
                      "diff",
                      "--no-ext-diff",
                      "--no-color",
                      "--unified=0",
                      base,
                      "--",
                      path,
                  ).matchAll(/^@@ -[\d,]+ \+(\d+)(?:,(\d+))? @@/gm),
              ]
                  .filter((m) => m[2] !== "0")
                  .map((m) => [
                      lineStarts[Number(m[1]) - 1],
                      lineStarts[Number(m[1]) - 1 + Number(m[2] ?? 1)] ??
                          text.length,
                  ])
            : [[0, text.length]];
        for (const { key, start, end } of result) {
            if (!added.some(([a, b]) => start < b && end > a)) continue;
            const line =
                lineStarts.findLastIndex((offset) => offset <= start) + 1;
            const hits = candidates.get(key) ?? [];
            hits.push({ path, line, start, end });
            candidates.set(key, hits);
        }
    }
}
for (const key of candidates.keys())
    if (growth.get(key) <= 0) candidates.delete(key);
if (candidates.size) {
    for (const path of new Set([...trackedAtBase, ...changed])) {
        const { result, lineStarts } = windows(path, checkout(path));
        for (const { key, start, end } of result) {
            for (const hit of candidates.get(key) ?? []) {
                if (hit.peer) continue;
                if (hit.path === path && hit.start < end && start < hit.end)
                    continue;
                hit.peer = path;
                hit.peerLine =
                    lineStarts.findLastIndex((offset) => offset <= start) + 1;
            }
        }
    }
    // One peer per new block is enough to locate the shared setup.
    const findings = [...candidates.values()].flat().filter((hit) => hit.peer);
    const reportedPairs = new Set();
    let previous;
    for (const hit of findings.sort(
        (a, b) => a.path.localeCompare(b.path) || a.start - b.start,
    )) {
        if (previous?.path === hit.path && hit.start < previous.end) {
            previous.end = Math.max(previous.end, hit.end);
            continue;
        }
        const pair = JSON.stringify(
            [`${hit.path}:${hit.line}`, `${hit.peer}:${hit.peerLine}`].sort(),
        );
        if (reportedPairs.has(pair)) continue;
        reportedPairs.add(pair);
        const message = `${hit.path}:${hit.line} repeats test code at ${hit.peer}:${hit.peerLine}. Review whether the shared steps establish the same prerequisite.`;
        if (process.env.GITHUB_ACTIONS === "true") {
            const escapeAnnotation = (value) =>
                value
                    .replaceAll("%", "%25")
                    .replaceAll("\r", "%0D")
                    .replaceAll("\n", "%0A");
            const file = escapeAnnotation(hit.path)
                .replaceAll(",", "%2C")
                .replaceAll(":", "%3A");
            console.log(
                `::warning file=${file},line=${hit.line}::${escapeAnnotation(message)}`,
            );
        } else console.log(message);
        previous = hit;
    }
}
