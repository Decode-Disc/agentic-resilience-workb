// Falsifies the campaign reasoning environment hook shared by the split suites.
import assert from "node:assert/strict";
import test, { after } from "node:test";

process.env.WORKBENCH_REVIEW_REASONING = "sentinel-previous-value";
await import("./qualification-campaign-setup.mjs");

test("campaign reasoning environment is applied and the previous value restored", (t) => {
    assert.equal(process.env.WORKBENCH_REVIEW_REASONING, "off");
    t.after(() => {
        assert.equal(
            process.env.WORKBENCH_REVIEW_REASONING,
            "sentinel-previous-value",
        );
    });
});

after(() => {
    delete process.env.WORKBENCH_REVIEW_REASONING;
});
