import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { TEST_TEMP_ROOT_PREFIX } from "../setup/test-temp-root.ts";

test("the protocol run owns one temp root resolved by tmpdir()", () => {
    assert.ok(basename(tmpdir()).startsWith(TEST_TEMP_ROOT_PREFIX));
    assert.equal(process.env.TMPDIR, tmpdir());
    assert.equal(process.env.TEMP, tmpdir());
    assert.equal(process.env.TMP, tmpdir());
    assert.equal(existsSync(tmpdir()), true);
    const probe = mkdtempSync(join(tmpdir(), "protocol-temp-root-probe-"));
    assert.ok(probe.startsWith(`${tmpdir()}/`));
    rmSync(probe, { recursive: true, force: true });
});
