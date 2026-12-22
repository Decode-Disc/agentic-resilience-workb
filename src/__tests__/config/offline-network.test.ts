import { lookup, resolve4 } from "node:dns/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { expect, test } from "vitest";

test("default Vitest setup blocks DNS lookups and resolver queries", async () => {
    await expect(lookup("offline.invalid")).rejects.toThrow(
        "Unmocked DNS query",
    );
    await expect(resolve4("offline.invalid")).rejects.toThrow(
        "Unmocked DNS query",
    );
});

test("default Vitest setup refuses non-loopback sockets and admits a loopback listener", async () => {
    await expect(
        new Promise((resolve, reject) => {
            const socket = createConnection({
                host: "93.184.216.34",
                port: 443,
            });
            socket.once("connect", resolve).once("error", reject);
        }),
    ).rejects.toMatchObject({ code: "ENETUNREACH" });
    const server = createServer((_request, response) => response.end("local"));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
        throw new Error("Missing loopback listener");
    try {
        const response = await fetch(`http://localhost:${address.port}`);
        expect(await response.text()).toBe("local");
        // A pinned read decides on the address its lookup returns, not the host name.
        const local = createConnection({
            host: "example.org",
            port: address.port,
            lookup: (_hostname, options, callback) =>
                (options as { all?: boolean }).all
                    ? callback(null, [{ address: "127.0.0.1", family: 4 }], 4)
                    : callback(null, "127.0.0.1", 4),
        });
        await once(local, "connect");
        local.destroy();
        await expect(
            new Promise((resolve, reject) => {
                const pinned = createConnection({
                    host: "localhost",
                    port: 443,
                    lookup: (_hostname, options, callback) =>
                        (options as { all?: boolean }).all
                            ? callback(
                                  null,
                                  [{ address: "93.184.216.34", family: 4 }],
                                  4,
                              )
                            : callback(null, "93.184.216.34", 4),
                });
                pinned.once("connect", resolve).once("error", reject);
            }),
        ).rejects.toMatchObject({ code: "ENETUNREACH" });
    } finally {
        server.close();
    }
});
