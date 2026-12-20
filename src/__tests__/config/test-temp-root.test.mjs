import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";

test("the protocol run owns one temp root resolved by tmpdir()", () => {
    assert.match(basename(tmpdir()), /^workbench-test-tmp-/);
    assert.equal(process.env.TMPDIR, tmpdir());
    assert.equal(process.env.TEMP, tmpdir());
    assert.equal(process.env.TMP, tmpdir());
    assert.equal(existsSync(tmpdir()), true);
    const probe = mkdtempSync(join(tmpdir(), "protocol-temp-root-probe-"));
    assert.ok(probe.startsWith(`${tmpdir()}/`));
    rmSync(probe, { recursive: true, force: true });
});
