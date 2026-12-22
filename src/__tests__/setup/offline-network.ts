import { isIP, Socket } from "node:net";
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

/** Loopback only: 127.0.0.0/8, ::1 and their IPv4-mapped forms. */
function isLoopbackAddress(address: string) {
    return (
        address === "::1" ||
        address.startsWith("127.") ||
        address.startsWith("::ffff:127.")
    );
}

function isLoopbackHost(host: string | undefined) {
    return (
        host === undefined || host === "localhost" || isLoopbackAddress(host)
    );
}

/** What a connection with no route reports, as the kernel would on an offline machine. */
function unreachable() {
    return Object.assign(new Error("Network is unreachable"), {
        code: "ENETUNREACH",
    });
}

type Lookup = (
    hostname: string,
    options: unknown,
    callback: (error: unknown, address?: unknown, family?: unknown) => void,
) => void;

/**
 * Any non-loopback destination fails at once like a machine with no network.
 * A pinned request supplies its own `lookup`, so the address it would actually
 * connect to decides, not the host name; loopback addresses and IPC paths pass.
 */
Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
    const target = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (typeof target !== "object" || target === null)
        return Reflect.apply(connect, this, args) as Socket;
    const options = target as Record<string, unknown>;
    if (typeof options.path === "string" && options.path.length > 0)
        return Reflect.apply(connect, this, args) as Socket;
    if (typeof options.lookup === "function") {
        const lookup = options.lookup as Lookup;
        options.lookup = ((hostname, lookupOptions, callback) => {
            lookup(hostname, lookupOptions, (error, address, family) => {
                if (error) return callback(error, address, family);
                const addresses = Array.isArray(address)
                    ? address.map((entry) =>
                          String(
                              (entry as { address?: unknown }).address ?? entry,
                          ),
                      )
                    : [String(address)];
                return addresses.every(isLoopbackAddress)
                    ? callback(null, address, family)
                    : queueMicrotask(() => callback(unreachable()));
            });
        }) satisfies Lookup;
        return Reflect.apply(connect, this, args) as Socket;
    }
    const host =
        typeof options.host === "string"
            ? options.host
            : typeof options.hostname === "string"
              ? options.hostname
              : undefined;
    if (isLoopbackHost(host))
        return Reflect.apply(connect, this, args) as Socket;
    if (isIP(host ?? "") !== 0) {
        queueMicrotask(() => this.destroy(unreachable()));
        return this;
    }
    options.lookup = ((_hostname, _options, callback) => {
        queueMicrotask(() => callback(unreachable()));
    }) satisfies Lookup;
    return Reflect.apply(connect, this, args) as Socket;
};

afterEach(() => {
    resetSecCompanyIndexCache();
});

afterAll(() => {
    Socket.prototype.connect = connect;
});
