// @vitest-environment node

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
import { createServer, Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { syncResourcePolicy } from "@scripts/sync-resource-policy";
import type { UserConfig } from "vite";
import { createServer as createViteServer } from "vite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const roots: string[] = [];
const servers: Server[] = [];
const testProcesses: ReturnType<typeof spawn>[] = [];
const fixtureBackendPids: number[] = [];
const allocatedFixturePorts = new Set<number>();
const runtimeModule = await import(
    pathToFileURL(resolve(process.cwd(), "scripts/local-runtime.ts")).href
);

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
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
    }
    await Promise.all(
        servers
            .splice(0)
            .filter((server) => server.listening)
            .map(
                (server) =>
                    new Promise<void>((done, fail) =>
                        server.close((error) => (error ? fail(error) : done())),
                    ),
            ),
    );
    for (const root of roots.splice(0))
        rmSync(root, { recursive: true, force: true });
    allocatedFixturePorts.clear();
});

function createProjectRoot(): string {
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

async function backend(instanceName: string, port = 0) {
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

async function freePort(): Promise<number> {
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

function writeNativeConfig(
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

it("resolves only the worktree's selected native local deployment and projects verified readiness", async () => {
    const root = createProjectRoot();
    const server = await backend("runtime-fixture");
    writeNativeConfig(root, "runtime-fixture", server.origin);

    const runtime = await runtimeModule.resolveLocalRuntime(root);

    expect(runtime.deploymentName).toBe("runtime-fixture");
    expect(runtime.origins.convex).toBe(server.origin);
    expect(server.state.requests).toBe(1);
    const manifestPath = join(root, ".local-runtime/manifest.json");
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = readFileSync(manifestPath, "utf8");
    expect(manifest).toContain(root);
    expect(manifest).toContain("runtime-fixture");
    expect(manifest).not.toContain("fixture-secret-must-never-be-projected");
});

it("preserves the assigned web port after its owning service stops", async () => {
    const root = createProjectRoot();
    const native = await backend("runtime-fixture");
    writeNativeConfig(root, "runtime-fixture", native.origin);
    const port = await freePort();
    runtimeModule.getLocalRuntimePorts(root, { web: port });
    await runtimeModule.publishRuntimeProcess(root, {
        role: "web",
        pid: process.pid,
        runId: "persistent-web",
    });
    await runtimeModule.publishRuntimeOrigin(
        root,
        "web",
        `http://127.0.0.1:${port}`,
        process.pid,
        "persistent-web",
    );
    await runtimeModule.removeRuntimeRun(root, "persistent-web");
    expect(runtimeModule.getLocalRuntimePorts(root).web).toBe(port);
    const manifest = JSON.parse(
        readFileSync(runtimeModule.getRuntimeManifestPath(root), "utf8"),
    );
    expect(manifest.origins.web).toBeUndefined();
    expect(manifest.ownedPids).toEqual([]);
});

it("keeps disjoint worktree reservations after a fresh process and deleted readiness state", async () => {
    const { first, second } = await createWorktreePair();
    const a = runtimeModule.getLocalRuntimePorts(first);
    const b = runtimeModule.getLocalRuntimePorts(second);
    expect(new Set([...Object.values(a), ...Object.values(b)]).size).toBe(10);
    rmSync(join(first, ".local-runtime"), { recursive: true, force: true });
    const moduleUrl = pathToFileURL(
        resolve(process.cwd(), "scripts/local-runtime.ts"),
    ).href;
    const child = spawnSync(
        process.execPath,
        [
            "--experimental-strip-types",
            "--input-type=module",
            "-e",
            `import {getLocalRuntimePorts} from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify(getLocalRuntimePorts(${JSON.stringify(first)})));`,
        ],
        { encoding: "utf8" },
    );
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual(a);
    expect(runtimeModule.getLocalRuntimePorts(second)).toEqual(b);
    const registry = readFileSync(
        join(
            runtimeModule.getLocalRuntimeIdentity(first).gitCommonDir,
            "local-runtime-ports.json",
        ),
        "utf8",
    );
    expect(registry).not.toContain("fixture-secret");
});

it("reserves ports atomically when two worktrees start configuration concurrently", async () => {
    const { first, second } = await createWorktreePair();
    const moduleUrl = pathToFileURL(
        resolve(process.cwd(), "scripts/local-runtime.ts"),
    ).href;
    const read = (root: string) =>
        new Promise<Record<string, number>>((done, fail) => {
            const child = spawn(
                process.execPath,
                [
                    "--experimental-strip-types",
                    "--input-type=module",
                    "-e",
                    `import {getLocalRuntimePorts} from ${JSON.stringify(moduleUrl)};console.log(JSON.stringify(getLocalRuntimePorts(${JSON.stringify(root)})));`,
                ],
                { stdio: ["ignore", "pipe", "pipe"] },
            );
            testProcesses.push(child);
            let output = "",
                errors = "";
            child.stdout.on(
                "data",
                (chunk: Buffer) => (output += chunk.toString()),
            );
            child.stderr.on(
                "data",
                (chunk: Buffer) => (errors += chunk.toString()),
            );
            child.once("error", fail);
            child.once("close", (code) =>
                code === 0 ? done(JSON.parse(output)) : fail(new Error(errors)),
            );
        });
    const [a, b] = await Promise.all([read(first), read(second)]);
    expect(new Set([...Object.values(a), ...Object.values(b)]).size).toBe(10);
    expect(runtimeModule.getLocalRuntimePorts(first)).toEqual(a);
    expect(runtimeModule.getLocalRuntimePorts(second)).toEqual(b);
}, 20_000);

it("refuses an explicit reservation conflict without changing either worktree", async () => {
    const { first, second } = await createWorktreePair();
    const a = runtimeModule.getLocalRuntimePorts(first);
    const b = runtimeModule.getLocalRuntimePorts(second);
    expect(() =>
        runtimeModule.getLocalRuntimePorts(second, { web: a.web }),
    ).toThrow(`Fixed port ${a.web} conflicts`);
    expect(runtimeModule.getLocalRuntimePorts(first)).toEqual(a);
    expect(runtimeModule.getLocalRuntimePorts(second)).toEqual(b);
});

it("reports a corrupt reservation registry without replacing its contents", () => {
    const root = createProjectRoot();
    const path = join(
        runtimeModule.getLocalRuntimeIdentity(root).gitCommonDir,
        "local-runtime-ports.json",
    );
    writeFileSync(path, "{");
    expect(() => runtimeModule.getLocalRuntimePorts(root)).toThrow(
        /registry is unreadable/,
    );
    expect(readFileSync(path, "utf8")).toBe("{");
});

it.each([
    "web",
    "appPreview",
] as const)("the real Vite %s configuration uses a fixed port and refuses an occupied listener", async (role) => {
    const root = createProjectRoot();
    const native = await backend("runtime-fixture");
    writeNativeConfig(root, "runtime-fixture", native.origin);
    const occupied = await backend("occupied-vite-port");
    const port = Number(new URL(occupied.origin).port);
    runtimeModule.getLocalRuntimePorts(root, { [role]: port });
    const script = `import { loadConfigFromFile } from "vite";
const loaded = await loadConfigFromFile({ command: "serve", mode: "development" }, ${JSON.stringify(resolve(process.cwd(), "vite.config.ts"))});
console.log(JSON.stringify({server: loaded.config.server, preview: loaded.config.preview}));`;
    const loaded = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", script],
        {
            cwd: process.cwd(),
            encoding: "utf8",
            env: { ...process.env, LOCAL_RUNTIME_ROOT: root },
        },
    );
    expect(loaded.status, loaded.stderr).toBe(0);
    const config = JSON.parse(loaded.stdout.trim()) as Pick<
        UserConfig,
        "server" | "preview"
    >;
    const options = role === "web" ? config.server : config.preview;
    expect(options?.port).toBe(port);
    expect(options?.strictPort).toBe(true);
    const server = await createViteServer({
        configFile: false,
        root,
        server: options,
        logLevel: "silent",
    });
    try {
        await expect(server.listen()).rejects.toThrow(
            `Port ${port} is already in use`,
        );
    } finally {
        await server.close();
    }
}, 20_000);

it("rejects a stale manifest identity instead of trusting its saved origins", async () => {
    const root = createProjectRoot();
    const server = await backend("runtime-fixture");
    writeNativeConfig(root, "runtime-fixture", server.origin);
    mkdirSync(join(root, ".local-runtime"), { recursive: true });
    const identity = runtimeModule.getLocalRuntimeIdentity(root);
    writeFileSync(
        join(root, ".local-runtime/manifest.json"),
        JSON.stringify({
            version: 1,
            identity: {
                ...identity,
                root: "/a-different-worktree",
                deploymentName: "runtime-fixture",
                deploymentSelector: "local:runtime-fixture",
            },
            ownedPids: [],
            origins: { convex: server.origin, site: server.origin },
            originOwners: {},
            updatedAt: new Date().toISOString(),
        }),
    );

    await expect(runtimeModule.resolveLocalRuntime(root)).rejects.toThrow(
        /manifest.*worktree|worktree.*manifest/i,
    );
    expect(server.state.requests).toBe(0);
});

it("rejects a deployment identity mismatch before probing the configured port", async () => {
    const root = createProjectRoot();
    const server = await backend("foreign-deployment");
    writeNativeConfig(root, "foreign-deployment", server.origin);

    await expect(runtimeModule.resolveLocalRuntime(root)).rejects.toThrow(
        /deployment.*selection|selection.*deployment/i,
    );
    expect(server.state.requests).toBe(0);
});

function runGit(root: string, args: string[]) {
    const result = spawnSync("git", ["-C", root, ...args], {
        encoding: "utf8",
        timeout: 10_000,
    });
    if (result.error || result.status !== 0)
        throw new Error(result.stderr || "Git fixture setup failed.");
    return result.stdout.trim();
}

function initializeRuntimeFixture(root: string, selector: string) {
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
import { existsSync, mkdirSync, unlinkSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

if (process.env.LOCAL_RUNTIME_FIXTURE_FAIL === "yes") process.exit(17);
if (process.env.LOCAL_RUNTIME_CONVEX_ARGS_FILE) {
    writeFileSync(process.env.LOCAL_RUNTIME_CONVEX_ARGS_FILE, JSON.stringify(process.argv.slice(2)));
}
if (process.env.LOCAL_RUNTIME_CONVEX_ENV_FILE) {
    writeFileSync(process.env.LOCAL_RUNTIME_CONVEX_ENV_FILE, JSON.stringify({ activeThreads: process.env.FUNRUN_ISOLATE_ACTIVE_THREADS ?? null, queueIdleMs: process.env.ISOLATE_QUEUE_IDLE_TIMEOUT_MS ?? null, queueCongestedMs: process.env.ISOLATE_QUEUE_CONGESTED_TIMEOUT_MS ?? null, userTimeout: process.env.DATABASE_UDF_USER_TIMEOUT_SECONDS ?? null }));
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
    if (process.env.LOCAL_RUNTIME_FIXTURE_KEEP_CONFIG !== "yes") {
        const directory = join(root, ".convex/local/default");
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, "config.json"), JSON.stringify({
            deploymentName,
            backendVersion: process.argv.includes("--local-backend-version") ? process.argv[process.argv.indexOf("--local-backend-version") + 1] : "precompiled-fixture",
            ports: { cloud: address.port, site: siteIndex < 0 ? address.port + 1 : Number(process.argv[siteIndex + 1]) },
            adminKey: "fixture-secret",
        }));
    }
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

async function createWorktreePair() {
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

function spawnLocalDev(
    root: string,
    mode: string,
    overrides: NodeJS.ProcessEnv = {},
    args: string[] = [],
    stdio: "ignore" | "pipe" = "ignore",
) {
    const env = { ...process.env, ...overrides };
    if (Object.hasOwn(overrides, "PORT") && overrides.PORT === undefined)
        delete env.PORT;
    delete env.CONVEX_DEPLOYMENT;
    delete env.CONVEX_DEPLOY_KEY;
    delete env.CONVEX_SELF_HOSTED_URL;
    delete env.CONVEX_SELF_HOSTED_ADMIN_KEY;
    const child = spawn(
        process.execPath,
        [
            "--experimental-strip-types",
            join(root, "scripts/local-dev.ts"),
            mode,
            ...args,
        ],
        { cwd: root, env, stdio },
    );
    testProcesses.push(child);
    return child;
}

async function waitForRuntimeManifest(root: string) {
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

function processExit(child: ReturnType<typeof spawn>): Promise<number | null> {
    return new Promise((done) => {
        if (child.exitCode !== null) return done(child.exitCode);
        child.once("exit", (code) => done(code));
    });
}

async function portProcess(root: string, port = 0) {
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

function terminalLocalDev(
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
    const env = { ...process.env, ...overrides };
    delete env.CONVEX_DEPLOYMENT;
    const child = spawn("script", ["-qefc", command, "/dev/null"], {
        cwd: root,
        env,
        stdio: "pipe",
    });
    testProcesses.push(child);
    return child;
}

async function stoppedPid(): Promise<number> {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    if (!child.pid) throw new Error("The dead-process fixture did not start");
    const pid = child.pid;
    await processExit(child);
    expect(() => process.kill(pid, 0)).toThrow();
    return pid;
}

async function waitForManifest(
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

function configureNativeRuntime(root: string, name: string, origin: string) {
    writeFileSync(
        join(root, ".env.local"),
        `CONVEX_DEPLOYMENT=local:${name}\nVITE_CONVEX_URL=fixture\n`,
    );
    writeNativeConfig(root, name, origin);
}

async function fakeWebPnpm(root: string, port?: number) {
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

function fakePreviewNpm(root: string) {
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

it("forwards e2e arguments through the startup lock to Playwright", async () => {
    const { first } = await createWorktreePair();
    const argsPath = join(first, "playwright-args.json");
    const convexArgsPath = join(first, "convex-args.json");
    const child = spawnLocalDev(
        first,
        "test:e2e",
        {
            ...(await fakeWebPnpm(first)),
            LOCAL_RUNTIME_PLAYWRIGHT_ARGS_FILE: argsPath,
            LOCAL_RUNTIME_CONVEX_ARGS_FILE: convexArgsPath,
            LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
        },
        ["--config", "playwright.harness.config.ts", "--list"],
        "pipe",
    );
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));

    expect(await processExit(child)).toBe(0);
    expect(JSON.parse(readFileSync(argsPath, "utf8"))).toEqual([
        "--config",
        "playwright.harness.config.ts",
        "--list",
    ]);
    expect(JSON.parse(readFileSync(convexArgsPath, "utf8"))).toEqual([
        "dev",
        "--typecheck",
        "disable",
        "--local-backend-version",
        "precompiled-fixture",
        "--local-cloud-port",
        String(runtimeModule.readNativeLocalDeployment(first).cloudPort),
        "--local-site-port",
        String(runtimeModule.readNativeLocalDeployment(first).sitePort),
        "--start",
        "pnpm exec vite dev",
    ]);
    expect(output).not.toMatch(/startup-lock-held/);
}, 20_000);

it("fails e2e startup at the dedicated web budget when the watcher never starts Vite", async () => {
    const { first } = await createWorktreePair();
    const backendServer = await backend("runtime-first");
    configureNativeRuntime(first, "runtime-first", backendServer.origin);
    const policyPath = join(first, "convex/resourcePolicy.ts");
    const policy = readFileSync(policyPath, "utf8");
    writeFileSync(
        policyPath,
        policy.replace(
            /e2eWebStartupTimeoutMs:\s*[\d_]+,/,
            "e2eWebStartupTimeoutMs: 800,",
        ),
    );
    const child = spawnLocalDev(
        first,
        "test:e2e",
        { LOCAL_RUNTIME_FIXTURE_KEEP_CONFIG: "yes" },
        [],
        "pipe",
    );
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));

    expect(await processExit(child), output).toBe(1);
    expect(output).toMatch(
        /web listener did not become ready before the startup timeout/,
    );
}, 20_000);

it("bounds web readiness at the e2e budget when Convex is already running", async () => {
    const { first } = await createWorktreePair();
    const policyPath = join(first, "convex/resourcePolicy.ts");
    writeFileSync(
        policyPath,
        readFileSync(policyPath, "utf8").replace(
            /e2eWebStartupTimeoutMs:\s*[\d_]+,/,
            "e2eWebStartupTimeoutMs: 800,",
        ),
    );
    const convex = spawnLocalDev(first, "convex:dev");
    await waitForRuntimeManifest(first);

    const child = spawnLocalDev(first, "test:e2e", {}, [], "pipe");
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));

    expect(await processExit(child), output).toBe(1);
    expect(output).toMatch(
        /web listener did not become ready before the startup timeout/,
    );
    convex.kill("SIGTERM");
    expect(await processExit(convex)).toBe(0);
}, 20_000);

it("expands a round-robin shard into anchored Playwright spec patterns", async () => {
    const { first } = await createWorktreePair();
    for (const relative of ["e2e/a.spec.ts", "src/__tests__/e2e/b.spec.ts"]) {
        const path = join(first, relative);
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, "");
    }
    const argsPath = join(first, "playwright-args.json");
    const child = spawnLocalDev(
        first,
        "test:e2e",
        {
            ...(await fakeWebPnpm(first)),
            LOCAL_RUNTIME_PLAYWRIGHT_ARGS_FILE: argsPath,
            LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
        },
        ["--round-robin-shard=1/2"],
        "pipe",
    );

    expect(await processExit(child)).toBe(0);
    const playwrightArgs: string[] = JSON.parse(readFileSync(argsPath, "utf8"));
    expect(playwrightArgs[0]).toBe("--pass-with-no-tests");
    expect(playwrightArgs).toHaveLength(2);
    expect(
        new RegExp(playwrightArgs[1] ?? "").test(join(first, "e2e/a.spec.ts")),
    ).toBe(true);
}, 20_000);

it.each([
    undefined,
    "0",
    "3",
])("uses native isolate concurrency while preserving explicit override %s", async (override) => {
    const { first } = await createWorktreePair();
    const envPath = join(first, "convex-env.json");
    const child = spawnLocalDev(first, "convex:dev", {
        FUNRUN_ISOLATE_ACTIVE_THREADS: override,
        ISOLATE_QUEUE_IDLE_TIMEOUT_MS: undefined,
        ISOLATE_QUEUE_CONGESTED_TIMEOUT_MS: undefined,
        DATABASE_UDF_USER_TIMEOUT_SECONDS: undefined,
        LOCAL_RUNTIME_CONVEX_ENV_FILE: envPath,
        LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
    });
    await waitForRuntimeManifest(first);
    expect(JSON.parse(readFileSync(envPath, "utf8"))).toEqual({
        activeThreads: override ?? null,
        queueIdleMs: "10000",
        queueCongestedMs: "10000",
        userTimeout: "10",
    });
    child.kill("SIGTERM");
    expect(await processExit(child)).toBe(0);
});

it.each([
    undefined,
    "3000",
])("preserves the configured local queue wait with congested override %s", async (congested) => {
    const { first } = await createWorktreePair();
    const envPath = join(first, "convex-env.json");
    const child = spawnLocalDev(first, "convex:dev", {
        FUNRUN_ISOLATE_ACTIVE_THREADS: undefined,
        ISOLATE_QUEUE_IDLE_TIMEOUT_MS: "6000",
        ISOLATE_QUEUE_CONGESTED_TIMEOUT_MS: congested,
        DATABASE_UDF_USER_TIMEOUT_SECONDS: undefined,
        LOCAL_RUNTIME_CONVEX_ENV_FILE: envPath,
        LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
    });
    await waitForRuntimeManifest(first);
    expect(JSON.parse(readFileSync(envPath, "utf8"))).toEqual({
        activeThreads: null,
        queueIdleMs: "6000",
        queueCongestedMs: congested ?? "6000",
        userTimeout: "10",
    });
    child.kill("SIGTERM");
    expect(await processExit(child)).toBe(0);
});

it("preserves an explicit local execution deadline", async () => {
    const { first } = await createWorktreePair();
    const envPath = join(first, "convex-env.json");
    const child = spawnLocalDev(first, "convex:dev", {
        DATABASE_UDF_USER_TIMEOUT_SECONDS: "2",
        LOCAL_RUNTIME_CONVEX_ENV_FILE: envPath,
        LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
    });
    await waitForRuntimeManifest(first);
    expect(JSON.parse(readFileSync(envPath, "utf8")).userTimeout).toBe("2");
    child.kill("SIGTERM");
    expect(await processExit(child)).toBe(0);
});

it("forwards Convex CLI arguments through the startup lock", async () => {
    const { first } = await createWorktreePair();
    const argsPath = join(first, "convex-args.json");
    const child = spawnLocalDev(
        first,
        "convex:dev",
        {
            LOCAL_RUNTIME_CONVEX_ARGS_FILE: argsPath,
            LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
        },
        ["--port", "4321", "--no-color"],
    );

    await waitForRuntimeManifest(first);
    expect(JSON.parse(readFileSync(argsPath, "utf8"))).toEqual([
        "dev",
        "--local-backend-version",
        "precompiled-fixture",
        "--local-cloud-port",
        String(runtimeModule.readNativeLocalDeployment(first).cloudPort),
        "--local-site-port",
        String(runtimeModule.readNativeLocalDeployment(first).sitePort),
        "--port",
        "4321",
        "--no-color",
    ]);
    child.kill("SIGTERM");
    expect(await processExit(child)).toBe(0);
}, 20_000);

it("forwards dev arguments to Convex while preserving its Vite start command", async () => {
    const { first } = await createWorktreePair();
    const backendServer = await backend("runtime-first");
    configureNativeRuntime(first, "runtime-first", backendServer.origin);
    const argsPath = join(first, "convex-args.json");
    const viteArgsPath = join(first, "vite-args.json");
    const child = spawnLocalDev(
        first,
        "dev",
        {
            ...(await fakeWebPnpm(first)),
            LOCAL_RUNTIME_FIXTURE_KEEP_CONFIG: "yes",
            LOCAL_RUNTIME_CONVEX_ARGS_FILE: argsPath,
            LOCAL_RUNTIME_VITE_ARGS_FILE: viteArgsPath,
            LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
        },
        ["--once", "--no-color"],
        "pipe",
    );
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));

    await waitForRuntimeManifest(first);
    await waitForManifest(first, "web");
    await runtimeModule.resolveLocalRuntime(first, {
        requiredOrigins: ["web"],
    });
    expect(JSON.parse(readFileSync(argsPath, "utf8"))).toEqual([
        "dev",
        "--local-backend-version",
        "precompiled-fixture",
        "--local-cloud-port",
        String(runtimeModule.readNativeLocalDeployment(first).cloudPort),
        "--local-site-port",
        String(runtimeModule.readNativeLocalDeployment(first).sitePort),
        "--start",
        "pnpm exec vite dev",
        "--once",
        "--no-color",
    ]);
    expect(JSON.parse(readFileSync(viteArgsPath, "utf8"))).toEqual([]);
    child.kill("SIGTERM");
    expect(await processExit(child), output).toBe(0);
}, 20_000);

it("reconciles dead owned processes on process start and retains live owners", async () => {
    const { first } = await createWorktreePair();
    const backendServer = await backend("runtime-first");
    configureNativeRuntime(first, "runtime-first", backendServer.origin);
    const deadPid = await stoppedPid();
    const identity = runtimeModule.getLocalRuntimeIdentity(first);
    const staleRunId = "stopped-preview-run";
    const liveOwnerProcess = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        { stdio: "ignore" },
    );
    if (!liveOwnerProcess.pid)
        throw new Error("The live-process fixture did not start.");
    testProcesses.push(liveOwnerProcess);
    const liveOwner = {
        role: "web",
        pid: liveOwnerProcess.pid,
        runId: "live-run",
    };
    mkdirSync(join(first, ".local-runtime"), { recursive: true });
    writeFileSync(
        join(first, ".local-runtime/manifest.json"),
        JSON.stringify({
            version: 1,
            identity: {
                ...identity,
                deploymentName: "runtime-first",
                deploymentSelector: "local:runtime-first",
            },
            ownedPids: [
                { role: "preview", pid: deadPid, runId: staleRunId },
                liveOwner,
            ],
            origins: {
                convex: backendServer.origin,
                site: `http://127.0.0.1:${Number(new URL(backendServer.origin).port) + 1}`,
                preview: backendServer.origin,
            },
            originOwners: {
                preview: { pid: deadPid, runId: staleRunId },
            },
            updatedAt: new Date().toISOString(),
        }),
    );

    await runtimeModule.publishRuntimeProcess(first, {
        role: "convex",
        pid: process.pid,
        runId: "restart-run",
    });
    const runtime = await runtimeModule.resolveLocalRuntime(first);
    const manifest = JSON.parse(
        readFileSync(join(first, ".local-runtime/manifest.json"), "utf8"),
    );

    expect(manifest.ownedPids).toContainEqual(liveOwner);
    expect(manifest.ownedPids).not.toContainEqual(
        expect.objectContaining({ pid: deadPid, runId: staleRunId }),
    );
    expect(runtime.origins.preview).toBeUndefined();
});

it("pins both native Convex ports instead of letting the CLI allocate replacements", async () => {
    const { first } = await createWorktreePair();
    const cloudPort = await freePort();
    writeNativeConfig(first, "runtime-first", `http://127.0.0.1:${cloudPort}`);
    const ports = runtimeModule.getLocalRuntimePorts(first);
    const argsPath = join(first, "native-fixed-args.json");
    const child = spawnLocalDev(first, "convex:dev", {
        LOCAL_RUNTIME_CONVEX_ARGS_FILE: argsPath,
    });
    await waitForRuntimeManifest(first);
    const args = JSON.parse(readFileSync(argsPath, "utf8"));
    expect(args).toEqual(
        expect.arrayContaining([
            "--local-cloud-port",
            String(ports.convex),
            "--local-site-port",
            String(ports.site),
        ]),
    );
    child.kill("SIGTERM");
    expect(await processExit(child)).toBe(0);
}, 20_000);

it("dev:status does not allocate a durable port reservation for a fresh worktree", async () => {
    const { first } = await createWorktreePair();
    rmSync(join(first, ".convex/local/default/config.json"));
    const { gitCommonDir } = runtimeModule.getLocalRuntimeIdentity(first);
    const registryPath = join(gitCommonDir, "local-runtime-ports.json");
    expect(existsSync(registryPath)).toBe(false);
    const child = spawnLocalDev(first, "dev:status", {}, ["--json"], "pipe");
    expect(await processExit(child)).toBe(0);
    expect(existsSync(registryPath)).toBe(false);
});

it("repairs a reservation created before its native deployment config", async () => {
    const { first, second } = await createWorktreePair();
    runtimeModule.getLocalRuntimePorts(second);
    rmSync(join(first, ".convex/local/default/config.json"));
    const reserved = runtimeModule.getLocalRuntimePorts(first);
    const cloudPort = await freePort();
    writeNativeConfig(first, "runtime-first", `http://127.0.0.1:${cloudPort}`);
    expect(runtimeModule.readLocalRuntimePorts(first)).toEqual(reserved);

    const argsPath = join(first, "repair-before-args.json");
    const refused = spawnLocalDev(
        first,
        "convex:dev",
        { LOCAL_RUNTIME_CONVEX_ARGS_FILE: argsPath },
        [],
        "pipe",
    );
    let output = "";
    refused.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    expect(await processExit(refused), output).toBe(1);
    expect(existsSync(argsPath)).toBe(false);
    expect(output).toContain("dev:repair");

    const repair = spawnLocalDev(first, "dev:repair", {}, [], "pipe");
    let repairOutput = "";
    repair.stderr?.on(
        "data",
        (chunk: Buffer) => (repairOutput += chunk.toString()),
    );
    expect(await processExit(repair), repairOutput).toBe(0);
    const repaired = runtimeModule.getLocalRuntimePorts(first);
    expect(repaired.convex).toBe(cloudPort);
    expect(repaired.site).toBe(cloudPort + 1);
    expect(repaired.convex).not.toBe(reserved.convex);
    expect(runtimeModule.getLocalRuntimePorts(second).convex).not.toBe(
        cloudPort,
    );
});

it("refuses to repair onto a port reserved by another worktree", async () => {
    const { first, second } = await createWorktreePair();
    const secondPorts = runtimeModule.getLocalRuntimePorts(second);
    rmSync(join(first, ".convex/local/default/config.json"));
    const reserved = runtimeModule.getLocalRuntimePorts(first);
    writeNativeConfig(
        first,
        "runtime-first",
        `http://127.0.0.1:${secondPorts.convex}`,
    );
    const repair = spawnLocalDev(first, "dev:repair", {}, [], "pipe");
    let output = "";
    repair.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    expect(await processExit(repair), output).toBe(1);
    expect(output).toContain("another worktree");
    expect(runtimeModule.readLocalRuntimePorts(first)).toEqual(reserved);
});

it.each([
    undefined,
    "precompiled-fixture-explicit",
] as const)("preserves the configured backend version unless explicitly overridden: %s", async (override) => {
    const { first } = await createWorktreePair();
    const cloudPort = await freePort();
    writeNativeConfig(first, "runtime-first", `http://127.0.0.1:${cloudPort}`);
    const configPath = join(first, ".convex/local/default/config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    writeFileSync(
        configPath,
        JSON.stringify({
            ...config,
            backendVersion: "precompiled-fixture-pinned",
        }),
    );
    const argsPath = join(first, "native-version-args.json");
    const child = spawnLocalDev(
        first,
        "convex:dev",
        { LOCAL_RUNTIME_CONVEX_ARGS_FILE: argsPath },
        override ? ["--local-backend-version", override] : [],
    );
    try {
        await waitForRuntimeManifest(first);
        const args: string[] = JSON.parse(readFileSync(argsPath, "utf8"));
        expect(
            args.filter((argument) => argument === "--local-backend-version"),
        ).toHaveLength(1);
        expect(args[args.indexOf("--local-backend-version") + 1]).toBe(
            override ?? "precompiled-fixture-pinned",
        );
    } finally {
        child.kill("SIGTERM");
        expect(await processExit(child)).toBe(0);
    }
}, 20_000);

it("reconciles a stopped listener before dev web readiness validation", async () => {
    const root = createProjectRoot();
    initializeRuntimeFixture(root, "local:runtime-fixture");
    const backendServer = await backend("runtime-fixture");
    configureNativeRuntime(root, "runtime-fixture", backendServer.origin);
    const deadPid = await stoppedPid();
    const identity = runtimeModule.getLocalRuntimeIdentity(root);
    const staleRunId = "stopped-web-run";
    const liveOwner = {
        role: "preview",
        pid: process.pid,
        runId: "live-preview-run",
    };
    mkdirSync(join(root, ".local-runtime"), { recursive: true });
    writeFileSync(
        join(root, ".local-runtime/manifest.json"),
        JSON.stringify({
            version: 1,
            identity: {
                ...identity,
                deploymentName: "runtime-fixture",
                deploymentSelector: "local:runtime-fixture",
            },
            ownedPids: [
                { role: "web", pid: deadPid, runId: staleRunId },
                liveOwner,
            ],
            origins: {
                convex: backendServer.origin,
                site: `http://127.0.0.1:${Number(new URL(backendServer.origin).port) + 1}`,
                web: backendServer.origin,
            },
            originOwners: { web: { pid: deadPid, runId: staleRunId } },
            updatedAt: new Date().toISOString(),
        }),
    );

    const child = spawnLocalDev(
        root,
        "dev:web",
        {
            ...(await fakeWebPnpm(root)),
            LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
        },
        [],
        "pipe",
    );
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const result = await Promise.race([
        waitForManifest(root, "web", staleRunId).then((manifest) => ({
            manifest,
        })),
        processExit(child).then((code) => ({ code })),
    ]);

    expect(result, output).toHaveProperty("manifest");
    if (!("manifest" in result)) return;
    await runtimeModule.resolveLocalRuntime(root, {
        requiredOrigins: ["web"],
    });
    expect(result.manifest.ownedPids).toContainEqual(liveOwner);
    expect(result.manifest.ownedPids).not.toContainEqual(
        expect.objectContaining({ pid: deadPid, runId: staleRunId }),
    );
    expect(result.manifest.originOwners.web.runId).not.toBe(staleRunId);
    await runtimeModule.resolveLocalRuntime(root, { requiredOrigins: ["web"] });
    child.kill("SIGTERM");
    expect(await processExit(child)).toBe(0);
}, 20_000);

it("refuses a foreign listener on a fixed native port without rewriting its configuration", async () => {
    const { first } = await createWorktreePair();
    const occupied = await backend("foreign-native");
    writeNativeConfig(first, "runtime-first", occupied.origin);
    const ports = runtimeModule.getLocalRuntimePorts(first);
    const configPath = join(first, ".convex/local/default/config.json");
    const original = readFileSync(configPath, "utf8");
    const child = spawnLocalDev(first, "convex:dev", {}, [], "pipe");
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    expect(await processExit(child), output).toBe(1);
    expect(output).toMatch(/occupied|in use|another deployment/i);
    expect(readFileSync(configPath, "utf8")).toBe(original);
    expect(runtimeModule.getLocalRuntimePorts(first)).toEqual(ports);
    expect(await (await fetch(`${occupied.origin}/instance_name`)).text()).toBe(
        "foreign-native",
    );
}, 20_000);

it.each([
    "web",
    "preview",
] as const)("restarts %s on its persisted port and refuses a later conflict", async (role) => {
    const root = createProjectRoot();
    initializeRuntimeFixture(root, "local:runtime-fixture");
    const native = await backend("runtime-fixture");
    configureNativeRuntime(root, "runtime-fixture", native.origin);
    const port = await freePort();
    runtimeModule.getLocalRuntimePorts(root, { [role]: port });
    const previewCallsFile = join(root, "preview-executions.jsonl");
    const env = {
        LOCAL_RUNTIME_PREVIEW_CALLS_FILE: previewCallsFile,
        ...(role === "web"
            ? await fakeWebPnpm(root, port)
            : fakePreviewNpm(root)),
        PORT: undefined,
    };
    const mode = role === "web" ? "dev:web" : "dev:browser";
    for (let attempt = 0; attempt < 2; attempt++) {
        const child = spawnLocalDev(root, mode, env);
        const manifest = await waitForManifest(root, role);
        expect(Number(new URL(manifest.origins[role]).port)).toBe(port);
        await runtimeModule.resolveLocalRuntime(root, {
            requiredOrigins: [role],
        });
        child.kill("SIGTERM");
        expect(await processExit(child)).toBe(0);
        expect(runtimeModule.getLocalRuntimePorts(root)[role]).toBe(port);
        rmSync(join(root, ".local-runtime"), { recursive: true, force: true });
    }
    const previewCallsBeforeConflict =
        role === "preview" ? readFileSync(previewCallsFile, "utf8") : null;
    if (role === "preview")
        expect(previewCallsBeforeConflict).toContain('["run","dev"]');
    const occupied = await backend("occupied-reserved-port", port);
    const child = spawnLocalDev(root, mode, env, [], "pipe");
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    expect(await processExit(child), output).toBe(1);
    expect(output).toMatch(/EADDRINUSE|already in use/i);
    expect(runtimeModule.getLocalRuntimePorts(root)[role]).toBe(port);
    if (role === "preview")
        expect(readFileSync(previewCallsFile, "utf8")).toBe(
            previewCallsBeforeConflict,
        );
    expect(await (await fetch(`${occupied.origin}/instance_name`)).text()).toBe(
        "occupied-reserved-port",
    );
}, 20_000);

it("stops preview cleanly when interrupted between readiness and releasing the startup lock", async () => {
    const root = createProjectRoot();
    initializeRuntimeFixture(root, "local:runtime-fixture");
    const native = await backend("runtime-fixture");
    configureNativeRuntime(root, "runtime-fixture", native.origin);
    const env = fakePreviewNpm(root);
    const bin = join(root, "unlock-gate-bin");
    mkdirSync(bin);
    const marker = join(root, "unlock-pending");
    const release = join(root, "unlock-release");
    const flock = spawnSync("sh", ["-c", "command -v flock"], {
        encoding: "utf8",
    });
    expect(flock.status).toBe(0);
    const original = flock.stdout.trim();
    expect(original.startsWith("/")).toBe(true);
    writeFileSync(
        join(bin, "flock"),
        `#!/bin/sh
if [ "$1" = "--unlock" ]; then
    printf '%s' "$PPID" > "$LOCAL_RUNTIME_UNLOCK_MARKER"
    while [ ! -f "$LOCAL_RUNTIME_UNLOCK_RELEASE" ]; do sleep 0.01; done
fi
exec ${JSON.stringify(original)} "$@"
`,
        { mode: 0o755 },
    );
    const child = spawnLocalDev(root, "dev:browser", {
        ...env,
        PATH: `${bin}:${env.PATH}`,
        PORT: undefined,
        LOCAL_RUNTIME_UNLOCK_MARKER: marker,
        LOCAL_RUNTIME_UNLOCK_RELEASE: release,
    });
    let runId: string | undefined;
    try {
        const manifest = await waitForManifest(root, "preview");
        runId = manifest.originOwners.preview.runId;
        await expect
            .poll(() => existsSync(marker), { timeout: 10_000 })
            .toBe(true);
        const pid = Number(readFileSync(marker, "utf8"));
        const { readLocalProcess } = await import(
            pathToFileURL(resolve(process.cwd(), "scripts/local-processes.ts"))
                .href
        );
        const owner = readLocalProcess(pid);
        expect(owner?.cwd).toBe(root);
        expect(owner?.parentPid).toBe(child.pid);
        process.kill(pid, "SIGTERM");
        writeFileSync(release, "release");
        expect(await processExit(child)).toBe(0);
        const stopped = JSON.parse(
            readFileSync(join(root, ".local-runtime/manifest.json"), "utf8"),
        );
        expect(
            stopped.ownedPids.filter(
                (entry: { role: string }) => entry.role === "preview",
            ),
        ).toEqual([]);
        expect(stopped.originOwners.preview).toBeUndefined();
    } finally {
        writeFileSync(release, "release");
        if (runId) await runtimeModule.stopLocalRuntimeInvocation(root, runId);
    }
}, 20_000);

it("forwards dev web arguments to Vite", async () => {
    const root = createProjectRoot();
    initializeRuntimeFixture(root, "local:runtime-fixture");
    const backendServer = await backend("runtime-fixture");
    configureNativeRuntime(root, "runtime-fixture", backendServer.origin);
    const argsPath = join(root, "vite-args.json");
    const child = spawnLocalDev(
        root,
        "dev:web",
        {
            ...(await fakeWebPnpm(root)),
            LOCAL_RUNTIME_VITE_ARGS_FILE: argsPath,
            LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
        },
        ["--host", "127.0.0.1"],
        "pipe",
    );
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));

    await waitForManifest(root, "web");
    await runtimeModule.resolveLocalRuntime(root, { requiredOrigins: ["web"] });
    expect(JSON.parse(readFileSync(argsPath, "utf8"))).toEqual([
        "--host",
        "127.0.0.1",
    ]);
    child.kill("SIGTERM");
    expect(await processExit(child), output).toBe(0);
}, 20_000);

it("serializes native starts across worktrees with their distinct fixed backend ports", async () => {
    const { first, second } = await createWorktreePair();
    const firstChild = spawnLocalDev(first, "convex:dev");
    const secondChild = spawnLocalDev(second, "convex:dev");

    const [firstManifest, secondManifest] = await Promise.all([
        waitForRuntimeManifest(first),
        waitForRuntimeManifest(second),
    ]);
    const firstRuntime = await runtimeModule.resolveLocalRuntime(first);
    const secondRuntime = await runtimeModule.resolveLocalRuntime(second);

    expect(firstRuntime.origins.convex).not.toBe(secondRuntime.origins.convex);
    expect(firstManifest.ownedPids).toContainEqual(
        expect.objectContaining({ role: "convex" }),
    );
    expect(secondManifest.ownedPids).toContainEqual(
        expect.objectContaining({ role: "convex" }),
    );
    expect(
        existsSync(
            join(
                firstRuntime.identity.gitCommonDir,
                "local-runtime-fixture-overlap",
            ),
        ),
    ).toBe(false);

    firstChild.kill("SIGTERM");
    expect(await processExit(firstChild)).toBe(0);
    await expect(runtimeModule.resolveLocalRuntime(first)).rejects.toThrow(
        /backend is unavailable|stale readiness/i,
    );
    await expect(
        runtimeModule.resolveLocalRuntime(second),
    ).resolves.toMatchObject({
        status: "ready",
        deploymentName: "runtime-second",
    });
    expect(secondChild.exitCode).toBeNull();
}, 20_000);

it("starts concurrent web listeners on disjoint ports and verifies their worktree identities", async ({
    signal,
}) => {
    const { first, second } = await createWorktreePair();
    const firstBackend = await backend("runtime-first");
    const secondBackend = await backend("runtime-second");
    configureNativeRuntime(first, "runtime-first", firstBackend.origin);
    configureNativeRuntime(second, "runtime-second", secondBackend.origin);
    const firstChild = spawnLocalDev(
        first,
        "dev:web",
        await fakeWebPnpm(first),
    );
    const secondChild = spawnLocalDev(
        second,
        "dev:web",
        await fakeWebPnpm(second),
    );

    const [firstManifest, secondManifest] = await Promise.all([
        waitForManifest(first, "web", undefined, signal),
        waitForManifest(second, "web", undefined, signal),
    ]);
    const [firstRuntime, secondRuntime] = await Promise.all([
        runtimeModule.resolveLocalRuntime(first, { requiredOrigins: ["web"] }),
        runtimeModule.resolveLocalRuntime(second, { requiredOrigins: ["web"] }),
    ]);

    expect(firstRuntime.origins.web).not.toBe(secondRuntime.origins.web);
    expect(firstManifest.originOwners.web.runId).not.toBe(
        secondManifest.originOwners.web.runId,
    );
    expect(firstChild.exitCode).toBeNull();
    expect(secondChild.exitCode).toBeNull();
}, 20_000);

it("binds the preview service to a valid explicit PORT instead of its saved port", async () => {
    const root = createProjectRoot();
    initializeRuntimeFixture(root, "local:runtime-fixture");
    const backendServer = await backend("runtime-fixture");
    configureNativeRuntime(root, "runtime-fixture", backendServer.origin);
    const savedPortServer = await backend("saved-preview-port");
    const explicitPort = await freePort();
    const identity = runtimeModule.getLocalRuntimeIdentity(root);
    const runId = "previous-preview-owner";
    mkdirSync(join(root, ".local-runtime"), { recursive: true });
    writeFileSync(
        join(root, ".local-runtime/manifest.json"),
        JSON.stringify({
            version: 1,
            identity: {
                ...identity,
                deploymentName: "runtime-fixture",
                deploymentSelector: "local:runtime-fixture",
            },
            ownedPids: [{ role: "preview", pid: process.pid, runId }],
            origins: {
                convex: backendServer.origin,
                site: backendServer.origin,
                preview: savedPortServer.origin,
            },
            originOwners: { preview: { pid: process.pid, runId } },
            updatedAt: new Date().toISOString(),
        }),
    );

    const child = spawnLocalDev(root, "dev:browser", {
        ...fakePreviewNpm(root),
        PORT: String(explicitPort),
        LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
    });
    const manifest = await waitForManifest(root, "preview", runId);

    expect(Number(new URL(manifest.origins.preview).port)).toBe(explicitPort);
    expect(child.exitCode).toBeNull();
}, 20_000);

it("honors the preview service dotenv PORT when the parent environment leaves it unset", async () => {
    const root = createProjectRoot();
    initializeRuntimeFixture(root, "local:runtime-fixture");
    const backendServer = await backend("runtime-fixture");
    configureNativeRuntime(root, "runtime-fixture", backendServer.origin);
    const explicitPort = await freePort();
    const serviceEnv = fakePreviewNpm(root);
    writeFileSync(
        join(root, "services/playwright-browser/.env"),
        `PORT=${explicitPort}\n`,
    );

    const child = spawnLocalDev(root, "dev:browser", {
        ...serviceEnv,
        PORT: undefined,
        LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
    });
    const manifest = await waitForManifest(root, "preview");

    expect(Number(new URL(manifest.origins.preview).port)).toBe(explicitPort);
    expect(child.exitCode).toBeNull();
}, 20_000);

it.each([
    "123x",
    "0",
])("rejects invalid preview PORT %s before invoking the service", async (port) => {
    const root = createProjectRoot();
    initializeRuntimeFixture(root, "local:runtime-fixture");
    const child = spawnLocalDev(
        root,
        "dev:browser",
        {
            ...fakePreviewNpm(root),
            PORT: port,
        },
        [],
        "pipe",
    );
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));

    expect(await processExit(child)).toBe(1);
    expect(output).toMatch(/PORT must be a whole number between 1 and 65535/i);
}, 20_000);

it("reports an occupied explicit preview port without falling back to another port", async () => {
    const root = createProjectRoot();
    initializeRuntimeFixture(root, "local:runtime-fixture");
    const backendServer = await backend("runtime-fixture");
    configureNativeRuntime(root, "runtime-fixture", backendServer.origin);
    const savedPortServer = await backend("saved-preview-port");
    const explicitPortServer = await backend("explicit-preview-port");
    const identity = runtimeModule.getLocalRuntimeIdentity(root);
    const explicitPort = Number(new URL(explicitPortServer.origin).port);
    const runId = "previous-preview-owner";
    mkdirSync(join(root, ".local-runtime"), { recursive: true });
    writeFileSync(
        join(root, ".local-runtime/manifest.json"),
        JSON.stringify({
            version: 1,
            identity: {
                ...identity,
                deploymentName: "runtime-fixture",
                deploymentSelector: "local:runtime-fixture",
            },
            ownedPids: [{ role: "preview", pid: process.pid, runId }],
            origins: {
                convex: backendServer.origin,
                site: backendServer.origin,
                preview: savedPortServer.origin,
            },
            originOwners: { preview: { pid: process.pid, runId } },
            updatedAt: new Date().toISOString(),
        }),
    );

    const child = spawnLocalDev(
        root,
        "dev:browser",
        {
            ...fakePreviewNpm(root),
            PORT: String(explicitPort),
            LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
        },
        [],
        "pipe",
    );
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const exitCode = await Promise.race([
        processExit(child),
        new Promise<null>((done) => setTimeout(() => done(null), 5_000)),
    ]);
    if (exitCode === null) {
        child.kill("SIGTERM");
        await processExit(child);
    }

    expect(exitCode).toBe(1);
    expect(output).toMatch(/EADDRINUSE|address already in use/i);
    expect(
        JSON.parse(
            readFileSync(join(root, ".local-runtime/manifest.json"), "utf8"),
        ).origins.preview,
    ).toBe(savedPortServer.origin);
}, 20_000);

it("reports native startup failure and does not leave a readiness projection", async () => {
    const { first } = await createWorktreePair();
    const child = spawnLocalDev(first, "convex:dev", {
        LOCAL_RUNTIME_FIXTURE_FAIL: "yes",
        LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "800",
    });

    expect(await processExit(child)).toBe(17);
    expect(existsSync(join(first, ".local-runtime/manifest.json"))).toBe(false);
}, 20_000);

it("gives the native CLI the configured startup budget", async () => {
    const { first } = await createWorktreePair();
    const path = join(first, "native-budget.json");
    const entry = join(first, "node_modules/convex/bin/main.js");
    writeFileSync(
        entry,
        `import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(path)},JSON.stringify({timeout:process.env.CONVEX_LOCAL_BACKEND_STARTUP_TIMEOUT_SECS}));
process.exit(17);`,
    );
    const child = spawnLocalDev(first, "convex:dev", {
        LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "5000",
        CONVEX_LOCAL_BACKEND_STARTUP_TIMEOUT_SECS: undefined,
    });
    expect(await processExit(child)).toBe(17);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ timeout: "5" });
}, 20_000);

it.each([
    "startup timeout",
    "parent cancellation",
] as const)("uses native CLI cleanup on %s without leaving its backend child", async (reason) => {
    const { first } = await createWorktreePair();
    const marker = join(first, "native-cleanup.json");
    const cleaned = join(first, "native-cleaned");
    const clock = join(first, "native-startup-clock.mjs");
    // Cross the startup deadline only after the CLI has installed cleanup and spawned its backend.
    writeFileSync(
        clock,
        `
import {existsSync} from 'node:fs';
const now=Date.now.bind(Date);
Date.now=()=>now()+(existsSync(${JSON.stringify(marker)})?60000:0);
`,
    );
    writeFileSync(
        join(first, "node_modules/convex/bin/main.js"),
        `
import {spawn} from 'node:child_process';
import {writeFileSync} from 'node:fs';
const backend=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
backend.once('spawn',()=>writeFileSync(${JSON.stringify(marker)},JSON.stringify({pid:backend.pid})));
// Convex dev installs its cleanup handler for SIGINT, not SIGTERM.
process.once('SIGINT',()=>{backend.once('exit',()=>{writeFileSync(${JSON.stringify(cleaned)},'done');process.exit(0)});backend.kill('SIGTERM')});
setInterval(()=>{},1000);
`,
    );
    const child = spawnLocalDev(first, "convex:dev", {
        LOCAL_RUNTIME_STARTUP_TIMEOUT_MS: "30000",
        ...(reason === "startup timeout"
            ? {
                  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ${clock}`,
              }
            : {}),
    });
    await expect.poll(() => existsSync(marker), { timeout: 10_000 }).toBe(true);
    const backendPid: number = JSON.parse(readFileSync(marker, "utf8")).pid;
    if (!backendPid) throw new Error("Expected fixture backend pid");
    fixtureBackendPids.push(backendPid);
    if (reason === "parent cancellation") child.kill("SIGTERM");
    expect(await processExit(child)).toBe(reason === "startup timeout" ? 1 : 0);
    expect(existsSync(cleaned)).toBe(true);
    expect(() => process.kill(backendPid, 0)).toThrow(/ESRCH/);
    expect(existsSync(join(first, ".local-runtime/manifest.json"))).toBe(false);
}, 20_000);

it("does not terminate a process outside the local runtime run", async () => {
    const { first } = await createWorktreePair();
    const runtime = spawnLocalDev(first, "convex:dev");
    const manifest = await waitForRuntimeManifest(first);
    const ownedPid = manifest.ownedPids.find(
        (entry: { role: string }) => entry.role === "convex",
    )?.pid;
    if (!ownedPid) throw new Error("Missing owned native CLI pid");
    const unrelated = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        { stdio: "ignore" },
    );
    const unrelatedPid = unrelated.pid;
    if (!unrelatedPid)
        throw new Error("The unrelated child process did not start");

    runtime.kill("SIGTERM");
    expect(await processExit(runtime)).toBe(0);
    expect(() => process.kill(ownedPid, 0)).toThrow();
    expect(() => process.kill(unrelatedPid, 0)).not.toThrow();
    unrelated.kill("SIGTERM");
}, 20_000);

it("refuses an unversioned existing deployment before native startup", async () => {
    const { first } = await createWorktreePair();
    const cloudPort = await freePort();
    writeNativeConfig(first, "runtime-first", `http://127.0.0.1:${cloudPort}`);
    const configPath = join(first, ".convex/local/default/config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    delete config.backendVersion;
    writeFileSync(configPath, JSON.stringify(config));
    const argsPath = join(first, "unversioned-args.json");
    const child = spawnLocalDev(
        first,
        "convex:dev",
        { LOCAL_RUNTIME_CONVEX_ARGS_FILE: argsPath },
        [],
        "pipe",
    );
    let output = "";
    child.stderr?.on("data", (chunk: Buffer) => {
        output += chunk.toString();
    });
    expect(await processExit(child)).toBe(1);
    expect(output).toContain("Refusing an automatic backend upgrade");
    expect(output).not.toContain("fixture-secret-must-never-be-projected");
    expect(existsSync(argsPath)).toBe(false);
});

it("reports the actual occupant of a reserved port without starting services or exposing arguments", async () => {
    const { first } = await createWorktreePair();
    const occupied = await backend("occupied-web");
    const port = Number(new URL(occupied.origin).port);
    runtimeModule.getLocalRuntimePorts(first, { web: port });
    const child = spawnLocalDev(first, "dev:status", {}, ["--json"], "pipe");
    let output = "";
    let errors = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (errors += chunk.toString()));

    expect(await processExit(child), errors).toBe(0);
    const status = JSON.parse(output);
    const web = status.ports.find(
        (entry: { role: string }) => entry.role === "web",
    );
    expect(web.port).toBe(port);
    expect(web.listeners[0].processes).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ pid: process.pid, cwd: process.cwd() }),
        ]),
    );
    expect(output).not.toContain("adminKey");
    expect(output).not.toContain("cmdline");
    expect(occupied.state.requests).toBe(0);
    expect(existsSync(join(first, ".local-runtime/manifest.json"))).toBe(false);
});

it("stops only the verified worktree runtime and preserves its port reservation", async () => {
    const { first } = await createWorktreePair();
    const launcher = spawnLocalDev(first, "convex:dev");
    const manifest = await waitForRuntimeManifest(first);
    const ports = runtimeModule.getLocalRuntimePorts(first);
    const unrelated = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        { stdio: "ignore" },
    );
    testProcesses.push(unrelated);
    const control = spawnLocalDev(first, "dev:stop", {}, [], "pipe");
    let errors = "";
    control.stderr?.on("data", (chunk: Buffer) => (errors += chunk.toString()));

    expect(await processExit(control), errors).toBe(0);
    expect(await processExit(launcher)).toBe(0);
    expect(() => process.kill(manifest.ownedPids[0].pid, 0)).toThrow();
    expect(() => process.kill(unrelated.pid as number, 0)).not.toThrow();
    expect(runtimeModule.getLocalRuntimePorts(first)).toEqual(ports);
    expect(
        JSON.parse(
            readFileSync(join(first, ".local-runtime/manifest.json"), "utf8"),
        ).ownedPids,
    ).toEqual([]);
}, 20_000);

it("detects an occupied frontend port before spawning the native watcher", async () => {
    const { first } = await createWorktreePair();
    const occupied = await backend("foreign-web");
    const env = await fakeWebPnpm(first, Number(new URL(occupied.origin).port));
    const argsPath = join(first, "must-not-start.json");
    const child = spawnLocalDev(
        first,
        "dev",
        { ...env, LOCAL_RUNTIME_CONVEX_ARGS_FILE: argsPath },
        [],
        "pipe",
    );
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const result = await processExit(child);
    expect(result, output).toBe(1);
    expect(existsSync(argsPath)).toBe(false);
    expect(output).toContain("already in use");
    expect(output).toContain(`PID ${process.pid}`);
    expect(output).toContain("dev:stop");
    expect(await (await fetch(`${occupied.origin}/instance_name`)).text()).toBe(
        "foreign-web",
    );
}, 10_000);

it("stops an unmanaged listener only when its reserved port and exact PID are selected", async () => {
    const { first } = await createWorktreePair();
    const selected = await portProcess(first);
    const unrelated = await portProcess(first);
    runtimeModule.getLocalRuntimePorts(first, { web: selected.port });
    const control = spawnLocalDev(
        first,
        "dev:stop",
        {},
        ["--port", String(selected.port), "--pid", String(selected.pid)],
        "pipe",
    );
    let errors = "";
    control.stderr?.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    expect(await processExit(control), errors).toBe(0);
    expect(selected.child.exitCode).toBe(0);
    expect((await fetch(`http://127.0.0.1:${unrelated.port}`)).status).toBe(
        200,
    );
    expect(runtimeModule.getLocalRuntimePorts(first).web).toBe(selected.port);
});

it("reuses a healthy owned stack on repeated noninteractive dev without replacing either process", async () => {
    const { first } = await createWorktreePair();
    const { site } = runtimeModule.getLocalRuntimePorts(first);
    // Reproduce the OS reissuing an unbound but reserved native service port.
    const address = vi.spyOn(Server.prototype, "address").mockReturnValueOnce({
        address: "127.0.0.1",
        family: "IPv4",
        port: site,
    });
    let env: NodeJS.ProcessEnv;
    try {
        env = await fakeWebPnpm(first);
    } finally {
        address.mockRestore();
    }
    const original = spawnLocalDev(first, "dev", env);
    const before = await waitForManifest(first, "web");
    const repeated = spawnLocalDev(first, "dev", env, [], "pipe");
    let output = "";
    repeated.stdout?.on(
        "data",
        (chunk: Buffer) => (output += chunk.toString()),
    );
    repeated.stderr?.on(
        "data",
        (chunk: Buffer) => (output += chunk.toString()),
    );
    expect(await processExit(repeated), output).toBe(0);
    expect(output).toContain("Reusing");
    expect(output).toContain(before.origins.web);
    const after = JSON.parse(
        readFileSync(join(first, ".local-runtime/manifest.json"), "utf8"),
    );
    expect(after.ownedPids).toEqual(before.ownedPids);
    expect(original.exitCode).toBeNull();
    expect((await fetch(before.origins.web)).status).toBe(200);
}, 20_000);

it("restarts the owned development stack on the same ports", async () => {
    const { first } = await createWorktreePair();
    const env = await fakeWebPnpm(first);
    const original = spawnLocalDev(first, "dev", env);
    const before = await waitForManifest(first, "web");
    const oldNativePid = before.ownedPids.find(
        (entry: { role: string }) => entry.role === "convex",
    )?.pid;
    const restart = spawnLocalDev(first, "dev:restart", env, [], "pipe");
    let errors = "";
    restart.stderr?.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    const after = await waitForManifest(
        first,
        "web",
        before.originOwners.web.runId,
    );
    expect(restart.exitCode, errors).toBeNull();
    expect(
        after.ownedPids.find(
            (entry: { role: string }) => entry.role === "convex",
        )?.pid,
    ).not.toBe(oldNativePid);
    expect(await processExit(original)).toBe(0);
    expect(after.origins.web).toBe(before.origins.web);
    expect(after.origins.convex).toBe(before.origins.convex);
    expect((await fetch(after.origins.web)).status).toBe(200);
}, 20_000);

it("offers to stop the displayed foreign owner in a terminal before starting on the reserved port", async () => {
    const { first, second } = await createWorktreePair();
    const foreign = await portProcess(second);
    const env = await fakeWebPnpm(first, foreign.port);
    const terminal = terminalLocalDev(first, "dev", env);
    let output = "";
    let answered = false;
    terminal.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        if (!answered && output.includes("[s]top")) {
            answered = true;
            terminal.stdin.write("s\n");
        }
    });
    const deadline = Date.now() + 5_000;
    while (
        Date.now() < deadline &&
        terminal.exitCode === null &&
        !existsSync(join(first, ".local-runtime/manifest.json"))
    )
        await new Promise((done) => setTimeout(done, 25));
    expect(output).toContain("[s]top");
    expect(output).toContain(`PID ${foreign.pid}`);
    expect(output).toContain(second);
    const ready = await waitForManifest(first, "web");
    expect(Number(new URL(ready.origins.web).port)).toBe(foreign.port);
    expect(foreign.child.exitCode).toBe(0);
    expect((await fetch(ready.origins.web)).status).toBe(200);
    terminal.stdin.write("\u0003");
    expect(await processExit(terminal)).toBe(0);
    expect(
        runtimeModule
            .inspectLocalRuntime(first)
            .ports.filter(
                (entry: { listeners: unknown[] }) => entry.listeners.length,
            ),
    ).toEqual([]);
}, 20_000);

it("treats interruption during frontend identity verification as an orderly stop", async () => {
    const { first } = await createWorktreePair();
    const child = spawnLocalDev(
        first,
        "dev",
        {
            ...(await fakeWebPnpm(first)),
            LOCAL_RUNTIME_HOLD_WEB_IDENTITY: "yes",
        },
        [],
        "pipe",
    );
    let output = "";
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    await waitForManifest(first, "web");
    child.kill("SIGTERM");
    expect(await processExit(child), output).toBe(0);
    expect(output).not.toContain("foreign web listener");
    expect(
        runtimeModule
            .inspectLocalRuntime(first)
            .ports.filter(
                (entry: { listeners: unknown[] }) => entry.listeners.length,
            ),
    ).toEqual([]);
}, 15_000);

it("cleans up a frontend orphaned by a native watcher crash", async () => {
    const { first } = await createWorktreePair();
    const env = await fakeWebPnpm(first);
    const marker = join(first, "orphan-web-pid");
    const port = runtimeModule.getLocalRuntimePorts(first).web;
    const child = spawnLocalDev(
        first,
        "dev",
        { ...env, LOCAL_RUNTIME_CRASH_AFTER_WEB_FILE: marker },
        [],
        "pipe",
    );
    let output = "";
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const code = await processExit(child);
    expect(existsSync(marker), output).toBe(true);
    const orphanPid = Number(readFileSync(marker, "utf8"));
    fixtureBackendPids.push(orphanPid);
    expect(code).not.toBe(0);
    await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow();
    expect(
        JSON.parse(
            readFileSync(join(first, ".local-runtime/manifest.json"), "utf8"),
        ).ownedPids,
    ).toEqual([]);
}, 15_000);

it("rejects an unknown stop option before stopping any owned process", async () => {
    const { first } = await createWorktreePair();
    const original = spawnLocalDev(first, "convex:dev");
    await waitForRuntimeManifest(first);
    const control = spawnLocalDev(
        first,
        "dev:stop",
        {},
        ["--por", "5173"],
        "pipe",
    );
    let errors = "";
    control.stderr?.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    expect(await processExit(control), errors).toBe(1);
    expect(errors).toContain("Unknown stop option");
    expect(original.exitCode).toBeNull();
    const native = runtimeModule.readNativeLocalDeployment(first);
    expect(
        await (
            await fetch(`http://127.0.0.1:${native.cloudPort}/instance_name`)
        ).text(),
    ).toBe("runtime-first");
}, 15_000);

it("refuses a live recorded PID whose invocation identity does not match the worktree", async () => {
    const { first } = await createWorktreePair();
    const foreign = await portProcess(first);
    await runtimeModule.publishRuntimeProcess(first, {
        role: "web",
        pid: foreign.pid,
        runId: "obsolete-run",
    });
    const control = spawnLocalDev(first, "dev:stop", {}, [], "pipe");
    let output = "";
    control.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    expect(await processExit(control), output).toBe(1);
    expect(output).toContain("execution identity");
    expect((await fetch(`http://127.0.0.1:${foreign.port}`)).status).toBe(200);
});

it("preserves a replacement listener when the confirmed port snapshot is stale", async () => {
    const { first } = await createWorktreePair();
    const original = await portProcess(first);
    runtimeModule.getLocalRuntimePorts(first, { web: original.port });
    const selected = runtimeModule
        .inspectLocalRuntime(first)
        .ports.find((entry: { role: string }) => entry.role === "web");
    original.child.kill("SIGTERM");
    await processExit(original.child);
    const replacement = await portProcess(first, original.port);
    await expect(
        runtimeModule.stopLocalRuntimeListener(first, selected, original.pid),
    ).rejects.toThrow("identity changed");
    expect((await fetch(`http://127.0.0.1:${replacement.port}`)).status).toBe(
        200,
    );
});

it("cancels a terminal port conflict without starting or stopping a service", async () => {
    const { first, second } = await createWorktreePair();
    const foreign = await portProcess(second);
    const env = await fakeWebPnpm(first, foreign.port);
    const marker = join(first, "must-not-start.json");
    const terminal = terminalLocalDev(first, "dev", {
        ...env,
        LOCAL_RUNTIME_CONVEX_ARGS_FILE: marker,
    });
    let output = "";
    let answered = false;
    terminal.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        if (!answered && output.includes("[s]top")) {
            answered = true;
            terminal.stdin.write("c\n");
        }
    });
    expect(await processExit(terminal), output).toBe(1);
    expect(output).toContain("cancelled");
    expect(existsSync(marker)).toBe(false);
    expect((await fetch(`http://127.0.0.1:${foreign.port}`)).status).toBe(200);
}, 15_000);

it.each([
    "r",
    "c",
])("preserves a healthy stack when a terminal chooses %s", async (choice) => {
    const { first } = await createWorktreePair();
    const env = await fakeWebPnpm(first);
    const original = spawnLocalDev(first, "dev", env);
    const before = await waitForManifest(first, "web");
    const terminal = terminalLocalDev(first, "dev", env);
    let output = "";
    let answered = false;
    terminal.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        if (!answered && output.includes("[r]euse")) {
            answered = true;
            terminal.stdin.write(`${choice}\n`);
        }
    });
    expect(await processExit(terminal), output).toBe(choice === "r" ? 0 : 1);
    expect(answered).toBe(true);
    expect(
        JSON.parse(
            readFileSync(join(first, ".local-runtime/manifest.json"), "utf8"),
        ).ownedPids,
    ).toEqual(before.ownedPids);
    expect(original.exitCode).toBeNull();
}, 15_000);

it("serializes simultaneous web starts and reuses the one that became ready", async () => {
    const { first } = await createWorktreePair();
    const native = await backend("runtime-first");
    configureNativeRuntime(first, "runtime-first", native.origin);
    const env = await fakeWebPnpm(first);
    const firstStart = spawnLocalDev(first, "dev:web", env);
    const secondStart = spawnLocalDev(first, "dev:web", env);
    expect(
        await Promise.race([processExit(firstStart), processExit(secondStart)]),
    ).toBe(0);
    const ready = await waitForManifest(first, "web");
    expect(
        ready.ownedPids.filter(
            (entry: { role: string }) => entry.role === "web",
        ),
    ).toHaveLength(1);
    expect((await fetch(ready.origins.web)).status).toBe(200);
    expect(
        [firstStart.exitCode, secondStart.exitCode].filter(
            (code) => code === null,
        ),
    ).toHaveLength(1);
}, 15_000);

it("interrupts E2E against a reused stack without orphaning its command or stopping existing services", async () => {
    const { first } = await createWorktreePair();
    const env = await fakeWebPnpm(first);
    const original = spawnLocalDev(first, "dev", env);
    const before = await waitForManifest(first, "web");
    const marker = join(first, "playwright-pid");
    const tester = spawnLocalDev(first, "test:e2e", {
        ...env,
        LOCAL_RUNTIME_PLAYWRIGHT_PID_FILE: marker,
        LOCAL_RUNTIME_PLAYWRIGHT_ARGS_FILE: join(first, "playwright-args.json"),
    });
    const deadline = Date.now() + 5_000;
    while (
        !existsSync(marker) &&
        tester.exitCode === null &&
        Date.now() < deadline
    )
        await new Promise((done) => setTimeout(done, 25));
    expect(existsSync(marker)).toBe(true);
    const pid = Number(readFileSync(marker, "utf8"));
    fixtureBackendPids.push(pid);
    tester.kill("SIGTERM");
    expect(await processExit(tester)).toBe(0);
    expect(() => process.kill(pid, 0)).toThrow();
    expect(original.exitCode).toBeNull();
    expect((await fetch(before.origins.web)).status).toBe(200);
}, 15_000);

it("does not infer ownership of an occupied site port from a matching Convex API alone", async () => {
    const { first } = await createWorktreePair();
    const native = await backend("runtime-first");
    const foreign = await portProcess(first);
    configureNativeRuntime(first, "runtime-first", native.origin);
    const configPath = join(first, ".convex/local/default/config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.ports.site = foreign.port;
    writeFileSync(configPath, JSON.stringify(config));
    const marker = join(first, "must-not-start.json");
    const child = spawnLocalDev(
        first,
        "convex:dev",
        { LOCAL_RUNTIME_CONVEX_ARGS_FILE: marker },
        [],
        "pipe",
    );
    let output = "";
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    expect(await processExit(child), output).toBe(1);
    expect(existsSync(marker)).toBe(false);
    expect(output).toContain("site port");
    expect((await fetch(`http://127.0.0.1:${foreign.port}`)).status).toBe(200);
});

it("does not report a reusable frontend as ready when its required backend has stopped", async () => {
    const { first } = await createWorktreePair();
    const native = await backend("runtime-first");
    configureNativeRuntime(first, "runtime-first", native.origin);
    const env = await fakeWebPnpm(first);
    const original = spawnLocalDev(first, "dev:web", env);
    const before = await waitForManifest(first, "web");
    const deadline = Date.now() + 5_000;
    while (
        spawnSync("flock", [
            "--nonblock",
            runtimeModule.getRuntimeStartupLockPath(first),
            "true",
        ]).status !== 0
    ) {
        if (Date.now() >= deadline)
            throw new Error("Frontend did not finish startup.");
        await new Promise((done) => setTimeout(done, 25));
    }
    await new Promise<void>((done) => native.server.close(() => done()));
    const repeated = spawnLocalDev(first, "dev:web", env, [], "pipe");
    let errors = "";
    repeated.stderr?.on(
        "data",
        (chunk: Buffer) => (errors += chunk.toString()),
    );
    expect(await processExit(repeated), errors).toBe(1);
    expect(errors).toContain("Convex backend is unavailable");
    expect(original.exitCode).toBeNull();
    expect((await fetch(before.origins.web)).status).toBe(200);
}, 15_000);

it("reuses the actual owner of an explicitly reassigned web port while preserving the earlier service", async () => {
    const { first, second } = await createWorktreePair();
    const native = await backend("runtime-first");
    configureNativeRuntime(first, "runtime-first", native.origin);
    const env = await fakeWebPnpm(first);
    const original = spawnLocalDev(first, "dev:web", env);
    const before = await waitForManifest(first, "web");
    const reserved = new Set([
        ...Object.values(runtimeModule.getLocalRuntimePorts(first)),
        ...Object.values(runtimeModule.getLocalRuntimePorts(second)),
    ]);
    let port = await freePort();
    while (reserved.has(port)) port = await freePort();
    const newer = spawnLocalDev(first, "dev:web", env, [
        "--port",
        String(port),
    ]);
    const deadline = Date.now() + 5_000;
    while (
        Number(
            new URL(
                JSON.parse(
                    readFileSync(
                        join(first, ".local-runtime/manifest.json"),
                        "utf8",
                    ),
                ).origins.web,
            ).port,
        ) !== port
    ) {
        if (Date.now() >= deadline || newer.exitCode !== null)
            throw new Error("Reassigned web port did not become ready.");
        await new Promise((done) => setTimeout(done, 25));
    }
    const repeated = spawnLocalDev(first, "dev:web", env, [], "pipe");
    let output = "";
    repeated.stdout?.on(
        "data",
        (chunk: Buffer) => (output += chunk.toString()),
    );
    repeated.stderr?.on(
        "data",
        (chunk: Buffer) => (output += chunk.toString()),
    );
    expect(await processExit(repeated), output).toBe(0);
    expect(output).toContain(`http://127.0.0.1:${port}`);
    expect(original.exitCode).toBeNull();
    expect(newer.exitCode).toBeNull();
    expect((await fetch(before.origins.web)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}`)).status).toBe(200);
}, 15_000);

it.each([
    "web",
    "preview",
] as const)("resolves required backend independently of unhealthy recorded %s without weakening strict resolution", async (role) => {
    const root = createProjectRoot();
    const native = await backend("runtime-fixture");
    const unhealthy = await backend("unhealthy-frontend");
    writeNativeConfig(root, "runtime-fixture", native.origin);
    const identity = runtimeModule.getLocalRuntimeIdentity(root);
    mkdirSync(join(root, ".local-runtime"), { recursive: true });
    const manifest = {
        version: 1,
        identity: {
            ...identity,
            deploymentName: "runtime-fixture",
            deploymentSelector: "local:runtime-fixture",
        },
        ownedPids: [{ role, pid: process.pid, runId: "frontend-fixture" }],
        origins: {
            convex: native.origin,
            site: `http://127.0.0.1:${Number(new URL(native.origin).port) + 1}`,
            [role]: unhealthy.origin,
        },
        originOwners: {
            [role]: { pid: process.pid, runId: "frontend-fixture" },
        },
        updatedAt: new Date().toISOString(),
    };
    const path = join(root, ".local-runtime/manifest.json");
    writeFileSync(path, JSON.stringify(manifest));
    const before = readFileSync(path, "utf8");
    const result = await runtimeModule.resolveLocalRuntime(root, {
        requiredOrigins: ["convex"],
        verificationScope: "required",
    });
    expect(result.status).toBe("ready");
    expect(result.origins[role]).toBeUndefined();
    expect(unhealthy.state.requests).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(before);
    await expect(
        runtimeModule.resolveLocalRuntime(root, {
            requiredOrigins: ["convex"],
        }),
    ).rejects.toThrow(/stale or foreign web listener|stale preview listener/);
    await expect(
        runtimeModule.resolveLocalRuntime(root, {
            requiredOrigins: [role],
            verificationScope: "required",
        }),
    ).rejects.toThrow();
});

it("required backend resolution ignores a dead frontend owner without rewriting unrelated readiness", async () => {
    const root = createProjectRoot();
    const native = await backend("runtime-fixture");
    writeNativeConfig(root, "runtime-fixture", native.origin);
    const identity = runtimeModule.getLocalRuntimeIdentity(root);
    mkdirSync(join(root, ".local-runtime"), { recursive: true });
    const path = join(root, ".local-runtime/manifest.json");
    const owner = { pid: 2147483647, runId: "dead-frontend" };
    writeFileSync(
        path,
        JSON.stringify({
            version: 1,
            identity: {
                ...identity,
                deploymentName: "runtime-fixture",
                deploymentSelector: "local:runtime-fixture",
            },
            ownedPids: [{ role: "web", ...owner }],
            origins: {
                convex: native.origin,
                site: `http://127.0.0.1:${Number(new URL(native.origin).port) + 1}`,
                web: "http://127.0.0.1:5173",
            },
            originOwners: { web: owner },
            updatedAt: new Date().toISOString(),
        }),
    );
    const before = readFileSync(path, "utf8");
    await expect(
        runtimeModule.resolveLocalRuntime(root, {
            requiredOrigins: ["convex"],
            verificationScope: "required",
        }),
    ).resolves.toMatchObject({ status: "ready" });
    expect(readFileSync(path, "utf8")).toBe(before);
});

it("required backend resolution still rejects the wrong native deployment", async () => {
    const root = createProjectRoot();
    const foreign = await backend("foreign-deployment");
    writeNativeConfig(root, "runtime-fixture", foreign.origin);
    await expect(
        runtimeModule.resolveLocalRuntime(root, {
            requiredOrigins: ["convex"],
            verificationScope: "required",
        }),
    ).rejects.toThrow("another deployment");
});

async function runLocalRuntimeCli(root: string, args: string[] = []) {
    const env = { ...process.env };
    delete env.CONVEX_DEPLOYMENT;
    delete env.CONVEX_DEPLOY_KEY;
    delete env.CONVEX_SELF_HOSTED_URL;
    delete env.CONVEX_SELF_HOSTED_ADMIN_KEY;
    const child = spawn(
        process.execPath,
        [
            "--experimental-strip-types",
            join(root, "scripts/local-runtime.ts"),
            ...args,
        ],
        { cwd: root, env, stdio: "pipe" },
    );
    testProcesses.push(child);
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const status = await processExit(child);
    return { status, stdout, stderr };
}

it("renders consistent structured text by default and pretty JSON with --json across dev:ports, dev:status, dev:urls, and dev:stop", async () => {
    const { first } = await createWorktreePair();
    const native = await backend("runtime-first");
    const cloudPort = Number(new URL(native.origin).port);
    configureNativeRuntime(first, "runtime-first", native.origin);

    const portsText = await runLocalRuntimeCli(first, ["--ports"]);
    expect(portsText.status, portsText.stderr).toBe(0);
    expect(() => JSON.parse(portsText.stdout)).toThrow();
    expect(portsText.stdout).toContain("Local runtime ports");
    expect(portsText.stdout).toContain(`Worktree: ${first}`);
    expect(portsText.stdout).toContain("Ports:");
    expect(portsText.stdout).toContain(String(cloudPort));

    const portsJson = await runLocalRuntimeCli(first, ["--ports", "--json"]);
    expect(portsJson.status, portsJson.stderr).toBe(0);
    expect(JSON.parse(portsJson.stdout)).toMatchObject({
        ports: { convex: cloudPort },
        registryPath: expect.stringContaining("local-runtime-ports.json"),
    });

    const urlsText = await runLocalRuntimeCli(first, []);
    expect(urlsText.status, urlsText.stderr).toBe(0);
    expect(() => JSON.parse(urlsText.stdout)).toThrow();
    expect(urlsText.stdout).toContain("Local runtime URLs");
    expect(urlsText.stdout).toContain("Status:");
    expect(urlsText.stdout).toContain("ready");
    expect(urlsText.stdout).toContain(native.origin);
    expect(urlsText.stdout).toContain("Managed processes:");

    const urlsJson = await runLocalRuntimeCli(first, ["--json"]);
    expect(urlsJson.status, urlsJson.stderr).toBe(0);
    expect(urlsJson.stdout).toContain("\n  ");
    expect(JSON.parse(urlsJson.stdout)).toMatchObject({
        status: "ready",
        deploymentName: "runtime-first",
        origins: { convex: native.origin },
    });

    const statusTextChild = spawnLocalDev(first, "dev:status", {}, [], "pipe");
    let statusStdout = "";
    let statusStderr = "";
    statusTextChild.stdout?.on(
        "data",
        (c: Buffer) => (statusStdout += c.toString()),
    );
    statusTextChild.stderr?.on(
        "data",
        (c: Buffer) => (statusStderr += c.toString()),
    );
    expect(await processExit(statusTextChild), statusStderr).toBe(0);
    expect(statusStdout).toContain("Local runtime status");
    expect(statusStdout).toContain(`Worktree: ${first}`);
    expect(statusStdout).toContain("Ports:");
    expect(statusStdout).toContain("Managed processes:");

    const stopJsonChild = spawnLocalDev(
        first,
        "dev:stop",
        {},
        ["--json"],
        "pipe",
    );
    let stopStdout = "";
    let stopStderr = "";
    stopJsonChild.stdout?.on(
        "data",
        (c: Buffer) => (stopStdout += c.toString()),
    );
    stopJsonChild.stderr?.on(
        "data",
        (c: Buffer) => (stopStderr += c.toString()),
    );
    expect(await processExit(stopJsonChild), stopStderr).toBe(0);
    expect(JSON.parse(stopStdout)).toMatchObject({
        action: "stopped",
        identity: { root: first },
        processes: [],
    });
});
