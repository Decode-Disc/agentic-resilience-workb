import { Socket } from "node:net";
import { resetSecCompanyIndexCache } from "@convex/integrations/sec";
import { afterAll, afterEach, vi } from "vitest";

const { blockedDns } = vi.hoisted(() => ({
    blockedDns: (actual: object, refuse: () => never | Promise<never>) => ({
        ...Object.fromEntries(
            Object.keys(actual)
                .filter((name) => /^(lookup|resolve|reverse)/.test(name))
                .map((name) => [name, refuse]),
        ),
        Resolver: class {
            constructor() {
                throw new Error("Unmocked DNS query in offline test");
            }
        },
    }),
}));

vi.mock("node:dns", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns")>();
    const blocked = blockedDns(actual, () => {
        throw new Error("Unmocked DNS query in offline test");
    });
    const promises: object = Reflect.get(
        await import("node:dns/promises"),
        "default",
    );
    return {
        ...actual,
        ...blocked,
        promises,
        default: { ...Reflect.get(actual, "default"), ...blocked, promises },
    };
});

vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    const blocked = blockedDns(actual, async () => {
        throw new Error("Unmocked DNS query in offline test");
    });
    return {
        ...actual,
        ...blocked,
        default: { ...Reflect.get(actual, "default"), ...blocked },
    };
});

const connect = Socket.prototype.connect;
const LOOPBACK_HOSTS = new Set([undefined, "localhost", "127.0.0.1", "::1"]);

/** Loopback listeners and IPC paths stay on this machine; any other destination is an unmocked network call. */
function staysLocal(args: unknown[]) {
    const [options, host] = Array.isArray(args[0]) ? args[0] : args;
    if (typeof options === "number") return LOOPBACK_HOSTS.has(host as string);
    if (typeof options === "string") return true;
    if (typeof options !== "object" || options === null) return false;
    if ("path" in options && options.path !== undefined) return true;
    return LOOPBACK_HOSTS.has(
        "host" in options ? (options.host as string | undefined) : undefined,
    );
}

Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
    if (!staysLocal(args))
        throw new Error("Unmocked socket connection in offline test");
    return Reflect.apply(connect, this, args) as Socket;
};

afterEach(() => {
    resetSecCompanyIndexCache();
});

afterAll(() => {
    Socket.prototype.connect = connect;
});
