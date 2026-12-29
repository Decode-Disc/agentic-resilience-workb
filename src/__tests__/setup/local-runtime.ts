import { spawn, spawnSync } from "node:child_process";
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { syncResourcePolicy } from "@scripts/sync-resource-policy";
import { afterEach, beforeEach, expect, vi } from "vitest";

const roots: string[] = [];
const servers: Server[] = [];
export const testProcesses: ReturnType<typeof spawn>[] = [];
export const fixtureBackendPids: number[] = [];
const allocatedFixturePorts = new Set<number>();

export const runtimeModule = await import(
    pathToFileURL(resolve(process.cwd(), "scripts/local-runtime.ts")).href
);

/** Registers file-level environment cleanup for the local runtime suite. */
export function installLocalRuntimeHooks() {
    beforeEach(() => {
        vi.stubEnv("CONVEX_DEPLOYMENT", undefined);
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        for (const child of testProcesses.splice(0)) {
            if (child.exitCode === null && child.signalCode === null)
                child.kill("SIGTERM");
            if (child.exitCode === null && child.signalCode === null)
                await Promise.race([
                    processExit(child),
                    new Promise((done) => setTimeout(done, 3_000)),
                ]);
        }
        for (const pid of fixtureBackendPids.splice(0)) {
            try {
                process.kill(pid, "SIGTERM");
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ESRCH")
                    throw error;
            }
        }
        await Promise.all(
            servers
                .splice(0)
                .filter((server) => server.listening)
                .map(
                    (server) =>
                        new Promise<void>((done, fail) =>
                            server.close((error) =>
                                error ? fail(error) : done(),
                            ),
                        ),
                ),
        );
        for (const root of roots.splice(0))
            rmSync(root, { recursive: true, force: true });
        allocatedFixturePorts.clear();
    });
}

export function createProjectRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "local-runtime-test-"));
    roots.push(root);
    const git = spawnSync("git", ["init", "--quiet", root], {
        encoding: "utf8",
    });
    if (git.status !== 0) throw new Error(git.stderr);
    mkdirSync(join(root, ".convex/local/default"), { recursive: true });
    writeFileSync(join(root, "package.json"), '{"type":"module"}\n');
    writeFileSync(
        join(root, ".env.local"),
        "CONVEX_DEPLOYMENT=local:runtime-fixture\nVITE_CONVEX_URL=preserve-me\n",
    );
    return root;
}

export async function backend(instanceName: string, port = 0) {
    const state = { requests: 0 };
    const server = createServer((request, response) => {
        state.requests++;
        if (request.url !== "/instance_name") {
            response.writeHead(404).end();
            return;
        }
        response.end(instanceName);
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string")
        throw new Error("Missing fixture backend address");
    return {
        origin: `http://127.0.0.1:${address.port}`,
        state,
        server,
    };
}

export async function freePort(): Promise<number> {
    // Closed listeners can still be reserved in the fixture's worktree registry.
    // Retain rejected sockets until allocation finishes so the OS must pick another port.
    const listeners: Server[] = [];
    try {
        while (true) {
            const server = createServer();
            listeners.push(server);
            await new Promise<void>((done) =>
                server.listen(0, "127.0.0.1", done),
            );
            const address = server.address();
            if (!address || typeof address === "string")
                throw new Error("Missing fixture port address");
            if (allocatedFixturePorts.has(address.port)) continue;
            allocatedFixturePorts.add(address.port);
            return address.port;
        }
    } finally {
        await Promise.all(
            listeners.map(
                (server) =>
                    new Promise<void>((done, fail) =>
                        server.close((error) => (error ? fail(error) : done())),
                    ),
            ),
        );
    }
}

export function writeNativeConfig(
    root: string,
    deploymentName: string,
    origin: string,
) {
    const cloud = Number(new URL(origin).port);
    allocatedFixturePorts.add(cloud);
    allocatedFixturePorts.add(cloud + 1);
    writeFileSync(
        join(root, ".convex/local/default/config.json"),
        JSON.stringify({
            deploymentName,
            backendVersion: "precompiled-fixture",
            ports: { cloud, site: cloud + 1 },
            adminKey: "fixture-secret-must-never-be-projected",
        }),
    );
}

export function runGit(root: string, args: string[]) {
    const result = spawnSync("git", ["-C", root, ...args], {
        encoding: "utf8",
        timeout: 10_000,
    });
    if (result.error || result.status !== 0)
        throw new Error(result.stderr || "Git fixture setup failed.");
    return result.stdout.trim();
}

export function initializeRuntimeFixture(root: string, selector: string) {
    mkdirSync(join(root, ".convex/local/default"), { recursive: true });
    mkdirSync(join(root, "scripts"), { recursive: true });
    mkdirSync(join(root, "convex"), { recursive: true });
    copyFileSync(
        resolve(process.cwd(), "scripts/sync-resource-policy.ts"),
        join(root, "scripts/sync-resource-policy.ts"),
    );
    copyFileSync(
        resolve(process.cwd(), "convex/resourcePolicy.ts"),
        join(root, "convex/resourcePolicy.ts"),
    );
    mkdirSync(join(root, "node_modules/convex/bin"), { recursive: true });
    writeFileSync(join(root, "package.json"), '{"type":"module"}\n');
    writeFileSync(
        join(root, ".env.local"),
        `CONVEX_DEPLOYMENT=${selector}\nVITE_CONVEX_URL=fixture\n`,
    );
    copyFileSync(
        resolve(process.cwd(), "scripts/local-runtime.ts"),
        join(root, "scripts/local-runtime.ts"),
    );
    copyFileSync(
        resolve(process.cwd(), "scripts/local-dev.ts"),
        join(root, "scripts/local-dev.ts"),
    );
    copyFileSync(
        resolve(process.cwd(), "scripts/e2e-shards.ts"),
        join(root, "scripts/e2e-shards.ts"),
    );
    copyFileSync(
        resolve(process.cwd(), "scripts/local-processes.ts"),
        join(root, "scripts/local-processes.ts"),
    );
    writeFileSync(
        join(root, "node_modules/convex/bin/main.js"),
        `import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, unlinkSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";

if (process.env.LOCAL_RUNTIME_FIXTURE_FAIL === "yes") process.exit(17);
if (process.env.LOCAL_RUNTIME_FIXTURE_PID_FILE) writeFileSync(process.env.LOCAL_RUNTIME_FIXTURE_PID_FILE, String(process.pid));
if (process.env.LOCAL_RUNTIME_CONVEX_ARGS_FILE) {
    writeFileSync(process.env.LOCAL_RUNTIME_CONVEX_ARGS_FILE, JSON.stringify(process.argv.slice(2)));
}
if (process.env.LOCAL_RUNTIME_CONVEX_ENV_FILE) {
    writeFileSync(process.env.LOCAL_RUNTIME_CONVEX_ENV_FILE, JSON.stringify({ activeThreads: process.env.FUNRUN_ISOLATE_ACTIVE_THREADS ?? null, queueIdleMs: process.env.ISOLATE_QUEUE_IDLE_TIMEOUT_MS ?? null, queueCongestedMs: process.env.ISOLATE_QUEUE_CONGESTED_TIMEOUT_MS ?? null, userTimeout: process.env.DATABASE_UDF_USER_TIMEOUT_SECONDS ?? null }));
}
if (process.env.LOCAL_RUNTIME_FIXTURE_TEMP_FILE) {
    // The real backend leaves its search indexes behind in read-only directories.
    const index = join(mkdtempSync(join(tmpdir(), ".tmp")), "index");
    mkdirSync(index);
    writeFileSync(join(index, "segment"), "index");
    chmodSync(index, 0o555);
    writeFileSync(process.env.LOCAL_RUNTIME_FIXTURE_TEMP_FILE, index);
}
const root = process.cwd();
const deploymentName = parseEnv(readFileSync(".env.local", "utf8")).CONVEX_DEPLOYMENT.split(":")[1];
const commonDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
const marker = join(commonDir, "local-runtime-fixture-starting");
const overlap = join(commonDir, "local-runtime-fixture-overlap");
try {
    writeFileSync(marker, String(process.pid), { flag: "wx" });
} catch {
    writeFileSync(overlap, "concurrent native startup");
    process.exit(51);
}
await new Promise((done) => setTimeout(done, 120));
const server = createServer((request, response) => {
    response.end(request.url === "/instance_name" ? deploymentName : "not found");
});
let webProcess;
if (process.argv.includes("--start")) {
    webProcess = spawn("pnpm", ["exec", "vite", "dev"], { cwd: root, env: process.env, stdio: "inherit" });
}
const cloudIndex = process.argv.indexOf("--local-cloud-port");
const siteIndex = process.argv.indexOf("--local-site-port");
const selectedPort = cloudIndex < 0 ? 0 : Number(process.argv[cloudIndex + 1]);
if (process.env.LOCAL_RUNTIME_FIXTURE_KEEP_CONFIG === "yes") {
    unlinkSync(marker);
    setInterval(() => {}, 1000);
} else server.listen(selectedPort, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") process.exit(52);
    const directory = join(root, ".convex/local/default");
    mkdirSync(directory, { recursive: true });
    const configPath = join(directory, "config.json");
    const writeConfig = () => writeFileSync(configPath, JSON.stringify({
        deploymentName: process.env.LOCAL_RUNTIME_FIXTURE_CONFIG_DEPLOYMENT ?? deploymentName,
        backendVersion: process.argv.includes("--local-backend-version") ? process.argv[process.argv.indexOf("--local-backend-version") + 1] : "precompiled-fixture",
        ports: { cloud: address.port, site: siteIndex < 0 ? address.port + 1 : Number(process.argv[siteIndex + 1]) },
        adminKey: "fixture-secret",
    }));
    const configGapMs = process.env.LOCAL_RUNTIME_FIXTURE_CONFIG_GAP_MS;
    if (configGapMs) {
        // Mimic the CLI's non-atomic rewrite: truncate first, then restore the content.
        writeFileSync(configPath, "");
        if (configGapMs !== "hold") setTimeout(writeConfig, Number(configGapMs));
    } else writeConfig();
    unlinkSync(marker);
});
const shutdown = () => {
    if (webProcess && webProcess.exitCode === null && webProcess.signalCode === null) webProcess.kill("SIGTERM");
    if (server.listening) server.close(() => process.exit(0));
    else process.exit(0);
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
if (process.env.LOCAL_RUNTIME_CRASH_AFTER_WEB_FILE) {
    const timer = setInterval(() => {
        const path = join(root, '.local-runtime/manifest.json');
        if (!existsSync(path)) return;
        const manifest = JSON.parse(readFileSync(path, 'utf8'));
        if (!manifest.origins.web) return;
        writeFileSync(process.env.LOCAL_RUNTIME_CRASH_AFTER_WEB_FILE, String(webProcess.pid));
        clearInterval(timer);
        process.exit(17);
    }, 10);
}
`,
    );
}

export async function createWorktreePair() {
    const parent = mkdtempSync(join(tmpdir(), "local-runtime-worktrees-"));
    roots.push(parent);
    const first = join(parent, "first");
    const second = join(parent, "second");
    mkdirSync(first);
    runGit(first, ["init", "--quiet"]);
    writeFileSync(join(first, "README.md"), "runtime fixture\n");
    runGit(first, ["add", "README.md"]);
    const commit = spawnSync(
        "git",
        [
            "-C",
            first,
            "-c",
            "user.name=Runtime Fixture",
            "-c",
            "user.email=runtime-fixture@example.test",
            "commit",
            "--quiet",
            "-m",
            "runtime fixture",
        ],
        { encoding: "utf8", timeout: 10_000 },
    );
    if (commit.error || commit.status !== 0)
        throw new Error(commit.stderr || "Git fixture commit failed.");
    runGit(first, ["worktree", "add", "--quiet", "--detach", second, "HEAD"]);
    initializeRuntimeFixture(first, "local:runtime-first");
    initializeRuntimeFixture(second, "local:runtime-second");
    const firstPort = await freePort();
    let secondPort = await freePort();
    while (Math.abs(firstPort - secondPort) < 2) secondPort = await freePort();
    writeNativeConfig(first, "runtime-first", `http://127.0.0.1:${firstPort}`);
    writeNativeConfig(
        second,
        "runtime-second",
        `http://127.0.0.1:${secondPort}`,
    );
    return { first, second };
}

function fixtureEnvironment(
    root: string,
    mode: string,
    overrides: NodeJS.ProcessEnv,
) {
    if (
        ["dev", "dev:web", "dev:restart", "dev:all", "test:e2e"].includes(
            mode,
        ) &&
        overrides.LOCAL_RUNTIME_WEB_ENTRY !==
            join(root, "fixture-bin", "fake-web.mjs")
    ) {
        throw new Error(
            "Prepare the web fixture with fakeWebPnpm(root) before launching " +
                mode,
        );
    }
    const env = { ...process.env, ...overrides };
    if (Object.hasOwn(overrides, "PORT") && overrides.PORT === undefined)
        delete env.PORT;
    delete env.CONVEX_DEPLOYMENT;
    delete env.CONVEX_DEPLOY_KEY;
    delete env.CONVEX_SELF_HOSTED_URL;
    delete env.CONVEX_SELF_HOSTED_ADMIN_KEY;
    return env;
}

export function spawnLocalDev(
    root: string,
    mode: string,
    overrides: NodeJS.ProcessEnv = {},
    args: string[] = [],
    stdio: "ignore" | "pipe" = "ignore",
) {
    const child = spawn(
        process.execPath,
        [
            "--experimental-strip-types",
            join(root, "scripts/local-dev.ts"),
            mode,
            ...args,
        ],
        { cwd: root, env: fixtureEnvironment(root, mode, overrides), stdio },
    );
    testProcesses.push(child);
    return child;
}

export async function waitForRuntimeManifest(root: string) {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
        const path = join(root, ".local-runtime/manifest.json");
        if (existsSync(path)) {
            const manifest = JSON.parse(readFileSync(path, "utf8"));
            if (
                manifest.ownedPids.some(
                    (entry: { role: string }) => entry.role === "convex",
                )
            )
                return manifest;
        }
        await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error("Timed out waiting for owned runtime readiness.");
}

export function processExit(
    child: ReturnType<typeof spawn>,
): Promise<number | null> {
    return new Promise((done) => {
        if (child.exitCode !== null) return done(child.exitCode);
        child.once("exit", (code) => done(code));
    });
}

export async function portProcess(root: string, port = 0) {
    const child = spawn(
        process.execPath,
        [
            "--input-type=module",
            "-e",
            `
        import { createServer } from 'node:http';
        const server = createServer((request, response) => response.end('disposable listener'));
        server.listen(${port}, '127.0.0.1', () => console.log(server.address().port));
        const stop = () => { server.close(() => process.exit(0)); server.closeAllConnections(); };
        process.on('SIGINT', stop);
        process.on('SIGTERM', stop);
    `,
        ],
        {
            cwd: root,
            env: {
                ...process.env,
                LOCAL_RUNTIME_ROOT: "",
                LOCAL_RUNTIME_RUN_ID: "",
            },
            stdio: ["ignore", "pipe", "pipe"],
        },
    );
    testProcesses.push(child);
    const boundPort = await new Promise<number>((done, fail) => {
        child.stdout.once("data", (chunk: Buffer) =>
            done(Number(chunk.toString().trim())),
        );
        child.once("error", fail);
        child.once("exit", () =>
            fail(new Error("Disposable listener exited before readiness.")),
        );
    });
    if (!child.pid) throw new Error("Missing disposable listener PID.");
    return { child, port: boundPort, pid: child.pid };
}

export function terminalLocalDev(
    root: string,
    mode: string,
    overrides: NodeJS.ProcessEnv,
) {
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const command = [
        process.execPath,
        "--experimental-strip-types",
        join(root, "scripts/local-dev.ts"),
        mode,
    ]
        .map(quote)
        .join(" ");
    const child = spawn("script", ["-qefc", command, "/dev/null"], {
        cwd: root,
        env: fixtureEnvironment(root, mode, overrides),
        stdio: "pipe",
    });
    testProcesses.push(child);
    return child;
}

export async function stoppedPid(): Promise<number> {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    if (!child.pid) throw new Error("The dead-process fixture did not start");
    const pid = child.pid;
    await processExit(child);
    expect(() => process.kill(pid, 0)).toThrow();
    return pid;
}

export async function waitForManifest(
    root: string,
    role: "web" | "preview",
    ignoredRunId?: string,
    signal = AbortSignal.timeout(10_000),
) {
    while (!signal.aborted) {
        const path = join(root, ".local-runtime/manifest.json");
        if (existsSync(path)) {
            const manifest = JSON.parse(readFileSync(path, "utf8"));
            if (
                manifest.origins[role] &&
                manifest.originOwners[role] &&
                manifest.originOwners[role].runId !== ignoredRunId
            )
                return manifest;
        }
        await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error("Timed out waiting for local listener readiness.");
}

export function configureNativeRuntime(
    root: string,
    name: string,
    origin: string,
) {
    writeFileSync(
        join(root, ".env.local"),
        `CONVEX_DEPLOYMENT=local:${name}\nVITE_CONVEX_URL=fixture\n`,
    );
    writeNativeConfig(root, name, origin);
}

export async function fakeWebPnpm(root: string, port?: number) {
    runtimeModule.getLocalRuntimePorts(root, {
        web: port ?? (await freePort()),
    });
    const bin = join(root, "fixture-bin");
    mkdirSync(bin, { recursive: true });
    const runtimeUrl = pathToFileURL(
        resolve(process.cwd(), "scripts/local-runtime.ts"),
    ).href;
    const entry = join(bin, "fake-web.mjs");
    writeFileSync(
        entry,
        `import { createServer } from "node:http";
if (process.argv[2] === "exec" && process.argv[3] === "playwright" && process.argv[4] === "test") {
    writeFileSync(process.env.LOCAL_RUNTIME_PLAYWRIGHT_ARGS_FILE, JSON.stringify(process.argv.slice(5)));
    if (process.env.LOCAL_RUNTIME_PLAYWRIGHT_PID_FILE) {
        writeFileSync(process.env.LOCAL_RUNTIME_PLAYWRIGHT_PID_FILE, String(process.pid));
        process.on('SIGINT', () => process.exit(0));
        process.on('SIGTERM', () => process.exit(0));
        setInterval(() => {}, 1000);
        await new Promise(() => {});
    }
    process.exit(0);
}
import { writeFileSync } from "node:fs";
if (process.argv[2] === "exec" && process.argv[3] === "vite" && process.argv[4] === "dev" && process.env.LOCAL_RUNTIME_VITE_ARGS_FILE) {
    writeFileSync(process.env.LOCAL_RUNTIME_VITE_ARGS_FILE, JSON.stringify(process.argv.slice(5)));
}
import { getLocalRuntimeIdentity, getLocalRuntimePorts, publishRuntimeOrigin } from ${JSON.stringify(runtimeUrl)};
if (process.env.LOCAL_RUNTIME_WEB_STAYS_UNREADY === "yes") {
    setInterval(() => {}, 1000);
    await new Promise(() => {});
}
const root = process.env.LOCAL_RUNTIME_ROOT;
const runId = process.env.LOCAL_RUNTIME_RUN_ID;
const identity = getLocalRuntimeIdentity(root);
const server = createServer((request, response) => {
    if (request.url?.startsWith("/__local_runtime")) {
        if (process.env.LOCAL_RUNTIME_HOLD_WEB_IDENTITY === "yes") return;
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ worktreeId: identity.worktreeId, runId }));
        return;
    }
    response.end("fixture web");
});
server.listen(getLocalRuntimePorts(root).web, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") process.exit(52);
    void publishRuntimeOrigin(root, "web", "http://127.0.0.1:" + address.port, process.pid, runId)
        .catch(() => process.exit(53));
});
const shutdown = () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
`,
    );
    writeFileSync(
        join(bin, "pnpm"),
        '#!/bin/sh\nexec "$LOCAL_RUNTIME_NODE" --experimental-strip-types "$LOCAL_RUNTIME_WEB_ENTRY" "$@"\n',
        { mode: 0o755 },
    );
    return {
        PATH: `${bin}:${process.env.PATH}`,
        LOCAL_RUNTIME_NODE: process.execPath,
        LOCAL_RUNTIME_WEB_ENTRY: entry,
    };
}

export function fakePreviewNpm(root: string) {
    syncResourcePolicy(root);
    const serviceRoot = join(root, "services/playwright-browser");
    mkdirSync(serviceRoot, { recursive: true });
    writeFileSync(
        join(serviceRoot, "package.json"),
        '{"name":"preview-fixture"}\n',
    );
    const bin = join(root, "fixture-preview-bin");
    mkdirSync(bin, { recursive: true });
    const entry = join(bin, "fake-preview.mjs");
    writeFileSync(
        entry,
        `import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
if (process.env.LOCAL_RUNTIME_PREVIEW_CALLS_FILE) {
    appendFileSync(process.env.LOCAL_RUNTIME_PREVIEW_CALLS_FILE, JSON.stringify(process.argv.slice(2)) + "\\n");
}
if (process.argv[2] === "run" && process.argv[3] === "build") process.exit(0);
const port = Number(process.env.PORT);
const server = createServer((request, response) => {
    if (request.url === "/health") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ status: "ok" }));
        return;
    }
    response.writeHead(404).end();
});
server.once("error", (error) => { process.stderr.write(String(error) + "\\n"); process.exit(1); });
server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") process.exit(52);
    process.stderr.write(JSON.stringify({ event: "server_started", origin: "http://127.0.0.1:" + address.port, port: address.port }) + "\\n");
});
const shutdown = () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
`,
    );
    writeFileSync(
        join(bin, "npm"),
        '#!/bin/sh\nexec "$LOCAL_RUNTIME_NODE" "$LOCAL_RUNTIME_PREVIEW_ENTRY" "$@"\n',
        { mode: 0o755 },
    );
    return {
        PATH: `${bin}:${process.env.PATH}`,
        LOCAL_RUNTIME_NODE: process.execPath,
        LOCAL_RUNTIME_PREVIEW_ENTRY: entry,
        PREVIEW_SERVICE_SECRET: "fixture-secret",
    };
}
