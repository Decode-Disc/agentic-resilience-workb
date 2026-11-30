import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("native skill packaging is deterministic and excludes developer resources", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-skills-"));
    try {
        const output = join(dir, "packages.json");
        const run = () =>
            spawnSync(
                process.execPath,
                [
                    "--experimental-strip-types",
                    "scripts/sync-agent-skills.ts",
                    "--output",
                    output,
                ],
                { encoding: "utf8" },
            );
        const first = run();
        assert.equal(first.status, 0, first.stderr);
        const bytes = readFileSync(output, "utf8");
        assert.equal(run().status, 0);
        assert.equal(readFileSync(output, "utf8"), bytes);
        const { cpSync } = await import("node:fs");
        const otherRoot = join(dir, "other-checkout", "agent-skills");
        cpSync("agent-skills", otherRoot, { recursive: true });
        const otherOutput = join(dir, "other.json");
        const relocated = spawnSync(
            process.execPath,
            [
                "--experimental-strip-types",
                "scripts/sync-agent-skills.ts",
                "--root",
                otherRoot,
                "--output",
                otherOutput,
            ],
            { encoding: "utf8" },
        );
        assert.equal(relocated.status, 0, relocated.stderr);
        assert.equal(readFileSync(otherOutput, "utf8"), bytes);

        const data = JSON.parse(bytes);
        assert.equal(data.formatVersion, 1);
        assert.deepEqual(Object.keys(data.packages[0].skills), [
            "source-preparation",
            "workbench-framing",
        ]);
        assert.ok(!bytes.includes(".agents/skills"));
        assert.equal(data.packages[0].id, "research-methods-v5");
        assert.ok(bytes.includes("/agent-skills/research-methods-v5/"));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("packaging rejects metadata, resource escapes and immutable package replacement", async () => {
    const { cpSync, appendFileSync, unlinkSync, symlinkSync, writeFileSync } =
        await import("node:fs");
    for (const mutation of [
        "metadata",
        "duplicate",
        "missing",
        "escape",
        "symlink",
        "root-symlink",
        "immutable",
    ]) {
        const dir = mkdtempSync(join(tmpdir(), "agent-skills-invalid-"));
        try {
            const root = join(dir, "authored");
            cpSync("agent-skills", root, { recursive: true });
            const output = join(dir, "packages.json");
            const run = () =>
                spawnSync(
                    process.execPath,
                    [
                        "--experimental-strip-types",
                        "scripts/sync-agent-skills.ts",
                        "--root",
                        root,
                        "--output",
                        output,
                    ],
                    { encoding: "utf8" },
                );
            if (mutation === "immutable") assert.equal(run().status, 0);
            const skill = join(root, "workbench-framing/SKILL.md");
            if (mutation === "metadata")
                writeFileSync(
                    skill,
                    "---\nname: wrong\n---\nMissing description",
                );
            if (mutation === "duplicate")
                writeFileSync(
                    skill,
                    readFileSync(skill, "utf8").replace(
                        "name: workbench-framing",
                        "name: source-preparation",
                    ),
                );
            if (mutation === "missing")
                unlinkSync(
                    join(root, "workbench-framing/examples/worked-cases.md"),
                );
            if (mutation === "escape")
                appendFileSync(skill, "\n[host](../../../host.md)\n");
            if (mutation === "symlink") {
                unlinkSync(skill);
                symlinkSync("/etc/passwd", skill);
            }
            if (mutation === "root-symlink") {
                const outside = join(dir, "outside");
                cpSync(join(root, "workbench-framing"), outside, {
                    recursive: true,
                });
                rmSync(join(root, "workbench-framing"), { recursive: true });
                symlinkSync(outside, join(root, "workbench-framing"));
            }
            if (mutation === "immutable")
                appendFileSync(skill, "\nChanged immutable method.\n");
            assert.notEqual(run().status, 0, mutation);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
});

test("the committed catalog retains admitted packages and drops the unreferenced intermediate", () => {
    const data = JSON.parse(
        readFileSync("convex/integrations/agentSkillPackages.json", "utf8"),
    );
    const ids = data.packages.map((pkg) => pkg.id);
    assert.ok(ids.includes("research-methods-v1"));
    assert.ok(ids.includes("research-methods-v2"));
    assert.ok(ids.includes("research-methods-v3"));
    assert.ok(ids.includes("research-methods-v5"));
    assert.ok(!ids.includes("research-methods-v4"));
});

test("the drop flag refuses admitted packages and removes only an unreferenced one", () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-skills-drop-"));
    try {
        const catalog = JSON.parse(
            readFileSync("convex/integrations/agentSkillPackages.json", "utf8"),
        );
        catalog.packages.push({
            id: "research-methods-v4",
            skills: {},
            resources: [],
            hash: "unreferenced",
        });
        const output = join(dir, "packages.json");
        writeFileSync(output, JSON.stringify(catalog, null, 4));
        const run = (id) =>
            spawnSync(
                process.execPath,
                [
                    "--experimental-strip-types",
                    "scripts/sync-agent-skills.ts",
                    "--output",
                    output,
                    "--drop-package",
                    id,
                ],
                { encoding: "utf8" },
            );
        const refused = run("research-methods-v1");
        assert.notEqual(refused.status, 0);
        assert.match(refused.stderr, /Cannot drop admitted package/);
        const dropped = run("research-methods-v4");
        assert.equal(dropped.status, 0, dropped.stderr);
        const ids = JSON.parse(readFileSync(output, "utf8")).packages.map(
            (pkg) => pkg.id,
        );
        assert.ok(!ids.includes("research-methods-v4"));
        assert.ok(ids.includes("research-methods-v1"));
        assert.ok(ids.includes("research-methods-v5"));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
