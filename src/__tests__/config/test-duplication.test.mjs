import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
    new URL("../../../scripts/review-test-duplication.mjs", import.meta.url),
);

test("only newly duplicated test setup is reported, including working tree files", (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "test-duplication-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", args, { cwd });
    const review = () =>
        execFileSync(process.execPath, [script, "HEAD"], {
            cwd,
            encoding: "utf8",
        });
    git("init", "-q");
    mkdirSync(join(cwd, "e2e"));
    const setup =
        '    await workspace.openResearchContext();\n    await workspace.question.fill("Original input");\n    await workspace.submitResearchProgram();\n';
    const source = (name) => `async function ${name}() {\n${setup}}\n`;
    const write = (path, body) => writeFileSync(join(cwd, path), body);
    write("e2e/a.spec.ts", source("original"));
    write("e2e/b.spec.ts", source("existingCopy"));
    git("add", ".");
    git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-qm",
        "baseline",
    );
    write("e2e/a.spec.ts", `// unrelated edit\n${source("original")}`);
    write("unrelated.ts", source("outsideTests"));
    assert.equal(review().trim(), "");
    write(
        "e2e/c.spec.ts",
        source("newCopy").replace("Original input", "Another question"),
    );
    assert.match(review(), /e2e\/c\.spec\.ts:2.*e2e\/[ab]\.spec\.ts:\d+/);
    rmSync(join(cwd, "e2e/c.spec.ts"));
    write("e2e/a.spec.ts", source("original") + source("sameFileCopy"));
    assert.match(review(), /e2e\/a\.spec\.ts:7/);
    rmSync(join(cwd, "e2e/b.spec.ts"));
    assert.equal(review().trim(), "");
    const fresh = (name) => source(name).replaceAll("workspace.", "calendar.");
    write("e2e/d.spec.ts", fresh("one"));
    write("e2e/e.spec.ts", fresh("two"));
    assert.equal(review().trim().split("\n").length, 1);
});
