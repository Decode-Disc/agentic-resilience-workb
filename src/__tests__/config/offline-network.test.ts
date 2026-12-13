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
    expect(() =>
        createConnection({ host: "93.184.216.34", port: 443 }),
    ).toThrow("Unmocked socket connection");
    const server = createServer((_request, response) => response.end("local"));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
        throw new Error("Missing loopback listener");
    try {
        const response = await fetch(`http://localhost:${address.port}`);
        expect(await response.text()).toBe("local");
    } finally {
        server.close();
    }
});
