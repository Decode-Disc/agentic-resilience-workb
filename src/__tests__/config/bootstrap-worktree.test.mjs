import assert from "node:assert/strict";
import {
    existsSync,
    mkdtempSync,
    readFileSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bootstrapWorktree } from "../../../scripts/bootstrap-worktree.ts";

const MAIN_SECRETS = {
    OPENROUTER_API_KEY: "sk-main-openrouter-secret",
    EXA_API_KEY: "exa-main-secret",
    SEC_USER_AGENT: "Main Analyst main-secret@example.com",
};

function checkouts({ mainEnv = MAIN_SECRETS } = {}) {
    const root = mkdtempSync(join(tmpdir(), "bootstrap-worktree-"));
    const mainRoot = mkdtempSync(join(tmpdir(), "bootstrap-main-"));
    writeFileSync(
        join(mainRoot, ".env.local"),
        `${Object.entries(mainEnv)
            .map(([name, value]) => `${name}="${value}"`)
            .join("\n")}\n`,
    );
    return { root, mainRoot };
}

/** Fakes only the local backend and Convex CLI; files and secret generation stay real. */
function deployment({
    mainRoot,
    configured = true,
    reachable = true,
    env = {},
}) {
    const calls = { created: [], set: [], seeded: 0 };
    return {
        calls,
        env,
        boundaries: {
            mainRoot,
            reservedPorts: () => ({ convex: 4310, site: 4311 }),
            configured: () => configured,
            createDeployment: async (ports) => {
                calls.created.push(ports);
                configured = true;
            },
            backendReachable: async () => reachable,
            readEnvironment: async () => ({ ...env }),
            setEnvironment: async (values) => {
                calls.set.push(...Object.keys(values));
                Object.assign(env, values);
            },
            seedInvitations: async () => {
                calls.seeded++;
            },
        },
    };
}

test("bootstrap refuses to run in the main checkout", async () => {
    const { mainRoot } = checkouts();
    const fake = deployment({ mainRoot, configured: false });
    await assert.rejects(
        bootstrapWorktree(mainRoot, fake.boundaries),
        /main checkout/,
    );
    assert.deepEqual(fake.calls.created, []);
});

test("bootstrap creates the native deployment on the reserved ports and names the next step", async () => {
    const { root, mainRoot } = checkouts();
    const fake = deployment({ mainRoot, configured: false });
    const report = await bootstrapWorktree(root, fake.boundaries);
    assert.deepEqual(fake.calls.created, [{ convex: 4310, site: 4311 }]);
    assert.equal(report.status, "deployment_created");
    assert.match(report.next, /pnpm convex:dev/);
    assert.match(report.next, /pnpm dev:bootstrap/);
    assert.deepEqual(fake.calls.set, []);
    assert.equal(existsSync(join(root, "invitation-otp-codes.local")), false);
});

test("bootstrap changes nothing while the worktree backend is stopped", async () => {
    const { root, mainRoot } = checkouts();
    const fake = deployment({ mainRoot, reachable: false });
    const report = await bootstrapWorktree(root, fake.boundaries);
    assert.equal(report.status, "backend_not_running");
    assert.match(report.next, /pnpm convex:dev/);
    assert.deepEqual(fake.calls.set, []);
    assert.equal(fake.calls.seeded, 0);
});

test("bootstrap installs auth keys, worktree invitations and main provider keys without reporting values", async () => {
    const { root, mainRoot } = checkouts();
    const fake = deployment({ mainRoot });
    const report = await bootstrapWorktree(root, fake.boundaries);
    assert.equal(report.status, "ready");
    assert.deepEqual(new Set(fake.calls.set), new Set(report.installed));
    assert.deepEqual(
        new Set(report.installed),
        new Set([
            "JWT_PRIVATE_KEY",
            "JWKS",
            "INVITATION_CODE_PEPPER",
            "INVITATION_SEED_CONFIG",
            "OPENROUTER_API_KEY",
            "EXA_API_KEY",
            "SEC_USER_AGENT",
        ]),
    );
    assert.deepEqual(report.missing, []);
    for (const [name, value] of Object.entries(MAIN_SECRETS))
        assert.equal(fake.env[name], value);
    assert.match(fake.env.JWT_PRIVATE_KEY, /^-----BEGIN PRIVATE KEY-----/);
    assert.equal(JSON.parse(fake.env.JWKS).keys[0].kty, "RSA");
    const invitationPath = join(root, "invitation-otp-codes.local");
    assert.equal(statSync(invitationPath).mode & 0o777, 0o600);
    const material = JSON.parse(readFileSync(invitationPath, "utf8"));
    assert.equal(
        fake.env.INVITATION_CODE_PEPPER,
        material.invitationCodePepper,
    );
    assert.equal(
        fake.env.INVITATION_SEED_CONFIG,
        material.invitationSeedConfig,
    );
    assert.ok(material.invitations.some((entry) => entry.slotKey === "admin"));
    assert.equal(fake.calls.seeded, 1);
    const printed = JSON.stringify(report);
    for (const value of [
        ...Object.values(MAIN_SECRETS),
        fake.env.JWT_PRIVATE_KEY,
        material.invitationCodePepper,
    ])
        assert.equal(printed.includes(value), false);
});

test("a repeated bootstrap keeps existing deployment values and invitation material", async () => {
    const { root, mainRoot } = checkouts();
    const fake = deployment({
        mainRoot,
        env: { OPENROUTER_API_KEY: "sk-worktree-own-key" },
    });
    await bootstrapWorktree(root, fake.boundaries);
    assert.equal(fake.env.OPENROUTER_API_KEY, "sk-worktree-own-key");
    const invitationPath = join(root, "invitation-otp-codes.local");
    const material = readFileSync(invitationPath, "utf8");
    fake.calls.set.length = 0;
    const report = await bootstrapWorktree(root, fake.boundaries);
    assert.deepEqual(fake.calls.set, []);
    assert.deepEqual(report.installed, []);
    assert.equal(readFileSync(invitationPath, "utf8"), material);
});

test("invitation material that no longer matches the deployment is regenerated with it", async () => {
    const { root, mainRoot } = checkouts();
    writeFileSync(
        join(root, "invitation-otp-codes.local"),
        JSON.stringify({
            invitationCodePepper: "copied-from-another-deployment",
            invitationSeedConfig: "[]",
            invitations: [],
        }),
    );
    const fake = deployment({ mainRoot });
    await bootstrapWorktree(root, fake.boundaries);
    const material = JSON.parse(
        readFileSync(join(root, "invitation-otp-codes.local"), "utf8"),
    );
    assert.notEqual(
        material.invitationCodePepper,
        "copied-from-another-deployment",
    );
    assert.equal(
        fake.env.INVITATION_CODE_PEPPER,
        material.invitationCodePepper,
    );
});

test("bootstrap reports provider keys absent from both the deployment and the main checkout", async () => {
    const { root, mainRoot } = checkouts({
        mainEnv: { OPENROUTER_API_KEY: MAIN_SECRETS.OPENROUTER_API_KEY },
    });
    const fake = deployment({ mainRoot });
    const report = await bootstrapWorktree(root, fake.boundaries);
    assert.equal(report.status, "ready");
    assert.deepEqual(report.missing.sort(), ["EXA_API_KEY", "SEC_USER_AGENT"]);
});
