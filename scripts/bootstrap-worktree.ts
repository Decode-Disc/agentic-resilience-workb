import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import {
    runConvexJson,
    setConvexEnvironment,
} from "../e2e/support/convex-admin.ts";
import {
    generateInvitationMaterial,
    type InvitationSeedDocument,
} from "./generate-invitations.ts";
import {
    getLocalRuntimeIdentity,
    getLocalRuntimePorts,
    mainCheckoutDirectory,
    resolveLocalRuntime,
} from "./local-runtime.ts";

const INVITATION_FILE = "invitation-otp-codes.local";
/** Provider settings a live qualification reads from the deployment; the main checkout's `.env.local` holds the developer's values. */
const PROVIDER_VARIABLES = [
    "OPENROUTER_API_KEY",
    "EXA_API_KEY",
    "SEC_USER_AGENT",
] as const;

export type BootstrapBoundaries = {
    mainRoot: string;
    reservedPorts(): { convex: number; site: number };
    configured(): boolean;
    createDeployment(ports: { convex: number; site: number }): Promise<void>;
    backendReachable(): Promise<boolean>;
    readEnvironment(): Promise<Record<string, string>>;
    setEnvironment(values: Record<string, string>): Promise<void>;
    seedInvitations(): Promise<void>;
};

export type BootstrapReport =
    | { status: "deployment_created" | "backend_not_running"; next: string }
    | { status: "ready"; installed: string[]; missing: string[] };

/** Disposable RS256 keys for Convex Auth on a loopback deployment, in the environment format it reads. */
export function generateLocalAuthKeys() {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
    });
    return {
        JWT_PRIVATE_KEY: privateKey
            .export({ type: "pkcs8", format: "pem" })
            .toString()
            .trimEnd()
            .replace(/\n/g, " "),
        JWKS: JSON.stringify({
            keys: [{ use: "sig", ...publicKey.export({ format: "jwk" }) }],
        }),
    };
}

function readInvitationMaterial(root: string) {
    try {
        return JSON.parse(
            readFileSync(join(root, INVITATION_FILE), "utf8"),
        ) as InvitationSeedDocument;
    } catch {
        return undefined;
    }
}

/**
 * Converges this worktree's isolated local deployment toward what a qualification needs, in the
 * order the backend lifecycle allows: create the native deployment on the reserved ports, then,
 * once `pnpm convex:dev` serves it, install only the missing settings. Values are never reported.
 */
export async function bootstrapWorktree(
    root: string,
    boundaries: BootstrapBoundaries = defaultBoundaries(root),
): Promise<BootstrapReport> {
    if (resolve(root) === resolve(boundaries.mainRoot))
        throw new Error(
            "The main checkout keeps its own deployment; run pnpm dev:bootstrap from a linked worktree.",
        );
    const restart =
        "Start pnpm convex:dev in this worktree, then rerun pnpm dev:bootstrap.";
    if (!boundaries.configured()) {
        await boundaries.createDeployment(boundaries.reservedPorts());
        return { status: "deployment_created", next: restart };
    }
    if (!(await boundaries.backendReachable()))
        return { status: "backend_not_running", next: restart };
    const current = await boundaries.readEnvironment();
    const changes: Record<string, string> = {};
    if (!current.JWT_PRIVATE_KEY?.trim() || !current.JWKS?.trim())
        Object.assign(changes, generateLocalAuthKeys());
    const invitations = readInvitationMaterial(root);
    const invitationsMatch =
        invitations !== undefined &&
        current.INVITATION_CODE_PEPPER === invitations.invitationCodePepper &&
        current.INVITATION_SEED_CONFIG === invitations.invitationSeedConfig;
    if (!invitationsMatch) {
        const material = generateInvitationMaterial();
        writeFileSync(
            join(root, INVITATION_FILE),
            `${JSON.stringify(material, null, 2)}\n`,
            { encoding: "utf8", mode: 0o600 },
        );
        changes.INVITATION_CODE_PEPPER = material.invitationCodePepper;
        changes.INVITATION_SEED_CONFIG = material.invitationSeedConfig;
    }
    const mainPath = join(boundaries.mainRoot, ".env.local");
    const main = existsSync(mainPath)
        ? (parseEnv(readFileSync(mainPath, "utf8")) as Record<string, string>)
        : {};
    const missing: string[] = [];
    for (const name of PROVIDER_VARIABLES) {
        if (current[name]?.trim()) continue;
        const value = main[name]?.trim();
        if (value) changes[name] = value;
        else missing.push(name);
    }
    if (Object.keys(changes).length) await boundaries.setEnvironment(changes);
    if (!invitationsMatch) await boundaries.seedInvitations();
    return { status: "ready", installed: Object.keys(changes), missing };
}

function defaultBoundaries(root: string): BootstrapBoundaries {
    const convexCli = (args: string[], env: NodeJS.ProcessEnv) =>
        spawnSync(
            process.execPath,
            ["node_modules/convex/bin/main.js", ...args],
            { cwd: root, encoding: "utf8", env },
        );
    return {
        mainRoot: mainCheckoutDirectory(root),
        reservedPorts: () => {
            const ports = getLocalRuntimePorts(root);
            return { convex: ports.convex, site: ports.site };
        },
        configured: () =>
            existsSync(join(root, ".env.local")) &&
            existsSync(join(root, ".convex/local/default/config.json")),
        createDeployment: async (ports) => {
            getLocalRuntimeIdentity(root);
            const env: NodeJS.ProcessEnv = {
                ...process.env,
                CONVEX_AGENT_MODE: "anonymous",
            };
            for (const key of [
                "CONVEX_DEPLOYMENT",
                "CONVEX_DEPLOY_KEY",
                "CONVEX_SELF_HOSTED_URL",
                "CONVEX_SELF_HOSTED_ADMIN_KEY",
            ])
                delete env[key];
            const result = spawnSync(
                process.execPath,
                [
                    "node_modules/convex/bin/main.js",
                    "dev",
                    "--once",
                    "--typecheck",
                    "disable",
                    "--local-cloud-port",
                    String(ports.convex),
                    "--local-site-port",
                    String(ports.site),
                ],
                { cwd: root, env, stdio: "inherit" },
            );
            if (result.error || result.status !== 0)
                throw new Error(
                    "Creating the native local deployment failed; inspect the Convex output above.",
                );
        },
        backendReachable: async () => {
            try {
                await resolveLocalRuntime(root, {
                    requiredOrigins: ["convex"],
                    verificationScope: "required",
                });
                return true;
            } catch {
                return false;
            }
        },
        readEnvironment: async () => {
            const result = convexCli(
                ["env", "list", "--include-values"],
                process.env,
            );
            if (result.error || result.status !== 0)
                throw new Error(
                    "Reading the local deployment environment failed; values are withheld.",
                );
            return parseEnv(result.stdout) as Record<string, string>;
        },
        setEnvironment: (values) => setConvexEnvironment(values),
        seedInvitations: async () => {
            await runConvexJson("invitations:bootstrapConfigured", {});
        },
    };
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
    try {
        const report = await bootstrapWorktree(process.cwd());
        if (report.status === "ready") {
            console.log(
                report.installed.length
                    ? `Installed in the worktree deployment: ${report.installed.join(", ")}.`
                    : "The worktree deployment already has its settings.",
            );
            if (report.missing.length)
                console.log(
                    `Not configured here or in the main checkout's .env.local: ${report.missing.join(", ")}. Deterministic campaigns do not need them; live ones do.`,
                );
        } else {
            console.log(report.next);
            if (report.status === "backend_not_running") process.exitCode = 1;
        }
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}
