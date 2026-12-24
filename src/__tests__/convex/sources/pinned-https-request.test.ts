import { execFileSync } from "node:child_process";
import { EventEmitter, getEventListeners } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { OutgoingHttpHeaders } from "node:http";
import type { RequestOptions } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getActiveResourcesInfo } from "node:process";
import { PUBLIC_READER_USER_AGENT } from "@convex/domain/publicReaderIdentity";
import { afterEach, assert, describe, expect, test, vi } from "vitest";
import { pinnedLookup } from "@/__tests__/setup/public-dns";

const { mockHttpsRequest } = vi.hoisted(() => {
    const mockHttpsRequest = vi.fn(
        (
            _url: URL,
            _options: RequestOptions,
            _callback: (
                response: EventEmitter & {
                    socket: { remoteAddress: string };
                    headers: Record<string, string>;
                    statusCode: number;
                    destroy: (error?: Error) => void;
                },
            ) => void,
        ): EventEmitter & { destroy: () => void; end: () => void } =>
            Object.assign(new EventEmitter(), {
                destroy: vi.fn(),
                end: vi.fn(),
            }),
    );
    return { mockHttpsRequest };
});

vi.mock("node:https", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:https")>();
    return {
        ...actual,
        default: {
            ...actual,
            request: mockHttpsRequest,
        },
        request: mockHttpsRequest,
    };
});

import { requestPinnedPublicSource } from "@convex/sourceActions";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

describe("requestPinnedPublicSource", () => {
    test.each([
        { suffix: "d", rejected: false },
        { suffix: "é", rejected: true },
    ])("streamed bytes enforce the supplied limit with multibyte overflow=$rejected", async ({
        suffix,
        rejected,
    }) => {
        const response = Object.assign(new EventEmitter(), {
            socket: { remoteAddress: "93.184.216.34" },
            headers: { "content-type": "text/html" },
            statusCode: 200,
            destroy: vi.fn((error?: Error) => {
                if (error) response.emit("error", error);
            }),
        });
        mockHttpsRequest.mockImplementationOnce((_url, _options, callback) =>
            Object.assign(new EventEmitter(), {
                destroy: vi.fn(),
                end: vi.fn(() => {
                    callback(response);
                    response.emit("data", Buffer.from("abc"));
                    response.emit("data", Buffer.from(suffix));
                    response.emit("end");
                }),
            }),
        );
        const pending = requestPinnedPublicSource(
            "https://example.com/streamed",
            "93.184.216.34",
            { maxBytes: 4 },
        );
        if (rejected) {
            await expect(pending).rejects.toMatchObject({
                data: { code: "response_too_large" },
            });
        } else {
            expect(await (await pending).text()).toBe("abcd");
        }
    });
    test("a PDF response is answered without reading its bytes", async () => {
        const response = Object.assign(new EventEmitter(), {
            socket: { remoteAddress: "93.184.216.34" },
            headers: { "content-type": "application/pdf" },
            statusCode: 200,
            destroy: vi.fn(),
        });
        mockHttpsRequest.mockImplementationOnce((_url, _options, callback) =>
            Object.assign(new EventEmitter(), {
                destroy: vi.fn(),
                end: vi.fn(() => callback(response)),
            }),
        );
        const result = await requestPinnedPublicSource(
            "https://example.com/report.pdf",
            "93.184.216.34",
        );
        expect(result.body).toBeNull();
        expect(result.headers.get("content-type")).toBe("application/pdf");
        expect(response.destroy).toHaveBeenCalledExactlyOnceWith();
    });
    test.each([
        { address: "93.184.216.34", family: 4 },
        { address: "2001:4860:4860::8888", family: 6 },
    ])("the Node lookup contract retains only the approved $address in single and all-address modes", async ({
        address,
        family,
    }) => {
        const controller = new AbortController();
        const pending = requestPinnedPublicSource(
            "https://www.sec.gov/Archives/edgar/document.htm",
            address,
            { signal: controller.signal },
        );
        try {
            const requestOptions = mockHttpsRequest.mock.lastCall?.[1];
            assert(requestOptions?.lookup);
            const resolved = vi.fn();
            requestOptions.lookup("www.sec.gov", { all: true }, resolved);
            expect(resolved).toHaveBeenCalledExactlyOnceWith(null, [
                { address, family },
            ]);
            resolved.mockClear();
            requestOptions.lookup("www.sec.gov", { all: false }, resolved);
            expect(resolved).toHaveBeenCalledExactlyOnceWith(
                null,
                address,
                family,
            );
        } finally {
            controller.abort(new Error("lookup contract fixture finished"));
            await expect(pending).rejects.toThrow(
                "lookup contract fixture finished",
            );
        }
    });
    test("preserves provider identification and aborts a pinned request on cancellation", async () => {
        const controller = new AbortController();
        const promise = requestPinnedPublicSource(
            "https://data.sec.gov/submissions/CIK0000320193.json",
            "93.184.216.34",
            {
                headers: {
                    Accept: "application/json",
                    "User-Agent": "Research research@example.com",
                },
                signal: controller.signal,
                timeoutMs: 50,
            },
        );
        controller.abort(new Error("cancelled"));
        await expect(promise).rejects.toThrow("cancelled");
        expect(mockHttpsRequest.mock.lastCall?.[1]?.headers).toMatchObject({
            Accept: "application/json",
            "User-Agent": "Research research@example.com",
            Host: "data.sec.gov",
        });
    });
    test.each([
        { status: 199, contentType: "text/html" },
        { status: 600, contentType: "application/pdf" },
    ])("rejects out-of-range HTTP $status with a typed failure", async ({
        status,
        contentType,
    }) => {
        const controller = new AbortController();
        const response = Object.assign(new EventEmitter(), {
            socket: { remoteAddress: "93.184.216.34" },
            headers: { "content-type": contentType },
            statusCode: status,
            destroy: vi.fn(),
        });
        const pending = requestPinnedPublicSource(
            "https://example.com/document",
            "93.184.216.34",
            { signal: controller.signal },
        );
        try {
            const receive = mockHttpsRequest.mock.lastCall?.[2];
            assert(receive);
            expect(() => {
                receive(response);
                response.emit("end");
            }).not.toThrow();
            await expect(pending).rejects.toMatchObject({
                data: { code: "upstream_unavailable" },
            });
            expect(response.destroy).toHaveBeenCalledOnce();
            expect(getEventListeners(controller.signal, "abort")).toEqual([]);
        } finally {
            controller.abort();
            await pending.catch(() => {});
        }
    });
    test("a trickle cannot postpone the deadline or prevent request/response cancellation", async () => {
        vi.useFakeTimers();
        const response = Object.assign(new EventEmitter(), {
            socket: { remoteAddress: "93.184.216.34" },
            headers: { "content-type": "text/html" },
            statusCode: 200,
            destroy: vi.fn(),
        });
        const destroyRequest = vi.fn();
        mockHttpsRequest.mockImplementationOnce((_url, _options, receive) =>
            Object.assign(new EventEmitter(), {
                destroy: destroyRequest,
                end() {
                    receive(response);
                    response.emit("data", Buffer.from("<htm"));
                },
            }),
        );
        const pending = requestPinnedPublicSource(
            "https://example.com/trickle",
            "93.184.216.34",
            { timeoutMs: 40 },
        );
        const rejection = expect(pending).rejects.toMatchObject({
            data: { code: "request_timeout" },
        });
        await vi.advanceTimersByTimeAsync(39);
        response.emit("data", Buffer.from("l>"));
        expect(destroyRequest).not.toHaveBeenCalled();
        expect(response.destroy).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await rejection;
        expect(destroyRequest).toHaveBeenCalledOnce();
        expect(response.destroy).toHaveBeenCalledOnce();
    });

    test.each([
        "controlled",
        "native",
    ] as const)("successful completion releases the %s timer and abort listener", async (clock) => {
        if (clock === "controlled") vi.useFakeTimers();
        // Let Vitest install its own test deadline before measuring native resources.
        await Promise.resolve();
        const countTimers = () =>
            clock === "controlled"
                ? vi.getTimerCount()
                : getActiveResourcesInfo().filter((type) => type === "Timeout")
                      .length;
        const before = countTimers();
        const controller = new AbortController();
        const destroyRequest = vi.fn();
        const response = Object.assign(new EventEmitter(), {
            socket: { remoteAddress: "93.184.216.34" },
            headers: { "content-type": "text/html" },
            statusCode: 200,
            destroy: vi.fn(),
        });
        mockHttpsRequest.mockImplementationOnce((_url, _options, receive) =>
            Object.assign(new EventEmitter(), {
                destroy: destroyRequest,
                end() {
                    receive(response);
                    response.emit("data", Buffer.from("<html>Clean</html>"));
                    response.emit("end");
                },
            }),
        );
        const result = await requestPinnedPublicSource(
            "https://example.com/fast",
            "93.184.216.34",
            { timeoutMs: 200, signal: controller.signal },
        );
        expect(result.status).toBe(200);
        expect(await result.text()).toBe("<html>Clean</html>");
        expect(countTimers()).toBe(before);
        expect(getEventListeners(controller.signal, "abort")).toEqual([]);
        controller.abort(new Error("Caller has moved on"));
        if (clock === "controlled") await vi.advanceTimersByTimeAsync(200);
        expect(destroyRequest).not.toHaveBeenCalled();
        expect(response.destroy).not.toHaveBeenCalled();
    });

    test("two pinned reads of one host open separate connections instead of reusing a pooled socket", async () => {
        const actualHttps =
            await vi.importActual<typeof import("node:https")>("node:https");
        const fixtureDir = mkdtempSync(join(tmpdir(), "pinned-https-agent-"));
        execFileSync(
            "openssl",
            [
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-keyout",
                join(fixtureDir, "key.pem"),
                "-out",
                join(fixtureDir, "cert.pem"),
                "-days",
                "1",
                "-subj",
                "/CN=localhost",
            ],
            { stdio: "ignore" },
        );
        const servedFrom: string[] = [];
        const server = actualHttps.createServer(
            {
                key: readFileSync(join(fixtureDir, "key.pem")),
                cert: readFileSync(join(fixtureDir, "cert.pem")),
            },
            (request, response) => {
                servedFrom.push(request.socket.localAddress ?? "");
                response.writeHead(200, { "content-type": "text/html" });
                response.end("<html>pinned</html>");
            },
        );
        try {
            await new Promise<void>((resolve, reject) => {
                server.once("error", reject);
                server.listen(0, "0.0.0.0", resolve);
            });
            const address = server.address();
            assert(address && typeof address === "object");
            const url = `https://localhost:${address.port}/page`;
            for (const pinnedAddress of ["127.0.0.1", "127.0.0.2"]) {
                mockHttpsRequest.mockImplementationOnce(
                    (target, requestOptions, receive) =>
                        actualHttps.request(
                            target,
                            { ...requestOptions, rejectUnauthorized: false },
                            receive as unknown as (
                                response: import("node:http").IncomingMessage,
                            ) => void,
                        ),
                );
                const response = await requestPinnedPublicSource(
                    url,
                    pinnedAddress,
                );
                expect(await response.text()).toBe("<html>pinned</html>");
            }
            expect(servedFrom).toEqual(["127.0.0.1", "127.0.0.2"]);
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
            rmSync(fixtureDir, { recursive: true, force: true });
        }
    });

    test("a response from an address other than the pinned one is refused", async () => {
        const response = Object.assign(new EventEmitter(), {
            socket: { remoteAddress: "93.184.216.35" },
            headers: { "content-type": "text/html" },
            statusCode: 200,
            destroy: vi.fn(),
        });
        mockHttpsRequest.mockImplementationOnce((_url, _options, receive) =>
            Object.assign(new EventEmitter(), {
                destroy: vi.fn(),
                end: () => receive(response),
            }),
        );
        await expect(
            requestPinnedPublicSource(
                "https://example.com/page",
                "93.184.216.34",
            ),
        ).rejects.toThrow(
            "Source connection did not use the validated address",
        );
        expect(response.destroy).toHaveBeenCalledOnce();
    });

    const userAgentCases: Array<{
        supplied: Record<string, string> | undefined;
        expected: string;
    }> = [
        { supplied: undefined, expected: PUBLIC_READER_USER_AGENT },
        {
            supplied: { "User-Agent": "Research research@example.com" },
            expected: "Research research@example.com",
        },
        {
            supplied: { "user-agent": "Lowercase research@example.com" },
            expected: "Lowercase research@example.com",
        },
    ];
    test.each(
        userAgentCases,
    )("sends exactly one User-Agent header: $expected", async ({
        supplied,
        expected,
    }) => {
        const controller = new AbortController();
        const pending = requestPinnedPublicSource(
            "https://example.com/page",
            "93.184.216.34",
            { headers: supplied, signal: controller.signal },
        );
        const headers = mockHttpsRequest.mock.lastCall?.[1]?.headers ?? {};
        const isHeaderRecord = (
            value: typeof headers,
        ): value is OutgoingHttpHeaders => !Array.isArray(value);
        if (!isHeaderRecord(headers))
            throw new Error("expected outgoing header record");
        const userAgentNames = Object.keys(headers).filter(
            (name) => name.toLowerCase() === "user-agent",
        );
        expect(userAgentNames).toHaveLength(1);
        expect(headers[userAgentNames[0] ?? ""]).toBe(expected);
        controller.abort(new Error("headers fixture finished"));
        await expect(pending).rejects.toThrow("headers fixture finished");
    });
});

test("a rate-limit header is returned even when the body never ends", async () => {
    const response = Object.assign(new EventEmitter(), {
        socket: { remoteAddress: "93.184.216.34" },
        headers: { "retry-after": "8" },
        statusCode: 429,
        destroy: vi.fn(),
    });
    mockHttpsRequest.mockImplementationOnce((_url, _options, receive) =>
        Object.assign(new EventEmitter(), {
            destroy: vi.fn(),
            end() {
                receive(response);
            },
        }),
    );
    const limited = await requestPinnedPublicSource(
        "https://data.sec.gov/submissions/CIK0000320193.json",
        "93.184.216.34",
        { timeoutMs: 100 },
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("8");
    expect(response.destroy).toHaveBeenCalledOnce();
});

test.each([
    302, 304,
])("returns HTTP %s without dispatching to its Location", async (status) => {
    const response = Object.assign(new EventEmitter(), {
        socket: { remoteAddress: "93.184.216.34" },
        headers: { location: "https://www.sec.gov/redirected.htm" },
        statusCode: status,
        destroy: vi.fn(),
    });
    mockHttpsRequest
        .mockClear()
        .mockImplementationOnce((_url, _options, receive) =>
            Object.assign(new EventEmitter(), {
                destroy: vi.fn(),
                end() {
                    receive(response);
                    response.emit("end");
                },
            }),
        );
    const redirect = await requestPinnedPublicSource(
        "https://data.sec.gov/submissions/CIK0000320193.json",
        "93.184.216.34",
    );
    expect(redirect.status).toBe(status);
    expect(redirect.headers.get("location")).toBe(response.headers.location);
    expect(mockHttpsRequest).toHaveBeenCalledOnce();
});

test("an out-of-range HTTPS response rejects and closes the pinned request", async () => {
    const response = Object.assign(new EventEmitter(), {
        socket: { remoteAddress: "93.184.216.34" },
        headers: {},
        statusCode: 600,
        destroy: vi.fn(),
    });
    mockHttpsRequest.mockImplementationOnce((_url, _options, receive) =>
        Object.assign(new EventEmitter(), {
            destroy: vi.fn(),
            end: () => receive(response),
        }),
    );
    await expect(
        requestPinnedPublicSource(
            "https://data.sec.gov/submissions/CIK0000320193.json",
            "93.184.216.34",
        ),
    ).rejects.toThrow("upstream_unavailable");
    expect(response.destroy).toHaveBeenCalledOnce();
});

test("caller cancellation destroys an open response after body bytes arrive", async () => {
    const controller = new AbortController();
    const destroyRequest = vi.fn();
    const response = Object.assign(new EventEmitter(), {
        socket: { remoteAddress: "93.184.216.34" },
        headers: { "content-type": "application/json" },
        statusCode: 200,
        destroy: vi.fn(),
    });
    mockHttpsRequest.mockImplementationOnce((_url, _options, receive) =>
        Object.assign(new EventEmitter(), {
            destroy: destroyRequest,
            end() {
                receive(response);
                response.emit("data", Buffer.from("{"));
            },
        }),
    );
    const pending = requestPinnedPublicSource(
        "https://data.sec.gov/submissions/CIK0000320193.json",
        "93.184.216.34",
        { signal: controller.signal },
    );
    const reason = new Error("caller cancelled during body");
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(destroyRequest).toHaveBeenCalledOnce();
    expect(response.destroy).toHaveBeenCalledOnce();
});

test("the pinned SEC transport gets only the timeout remaining after DNS", async () => {
    vi.useFakeTimers();
    const { requestPinnedSec } = await import(
        "@convex/integrations/pinnedSecRequest"
    );
    const deadlineAt = Date.now() + 200;
    pinnedLookup.mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + 73);
        return [{ address: "93.184.216.34", family: 4 }];
    });
    const request = Object.assign(new EventEmitter(), {
        destroy: vi.fn(),
        end: vi.fn(),
    });
    mockHttpsRequest.mockImplementationOnce(() => request);
    const pending = requestPinnedSec(
        "https://data.sec.gov/submissions/CIK0000320193.json",
        "json",
        {
            checkAuthority: async () => {},
            reserveGrant: async () => ({}),
            signal: new AbortController().signal,
            deadlineAt,
        },
    );
    const timedOut = expect(pending).rejects.toThrow("request_timeout");
    await vi.advanceTimersByTimeAsync(0);
    expect(request.end).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(deadlineAt - Date.now() - 1);
    expect(request.destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await timedOut;
    expect(request.destroy).toHaveBeenCalledOnce();
});

test.each([
    { refusedAt: 1, expected: ["authority"] },
    { refusedAt: 2, expected: ["authority", "DNS", "authority"] },
    {
        refusedAt: 3,
        expected: ["authority", "DNS", "authority", "grant", "authority"],
    },
])("authority check $refusedAt stops the pinned SEC request at its boundary", async ({
    refusedAt,
    expected,
}) => {
    const stages: string[] = [];
    const refused = new Error("SEC authority withdrawn");
    mockHttpsRequest.mockClear();
    const dns = pinnedLookup.mockClear().mockImplementationOnce(async () => {
        stages.push("DNS");
        return [{ address: "93.184.216.34", family: 4 }];
    });
    const { requestPinnedSec } = await import(
        "@convex/integrations/pinnedSecRequest"
    );
    let check = 0;
    await expect(
        requestPinnedSec(
            "https://data.sec.gov/submissions/CIK0000320193.json",
            "json",
            {
                async checkAuthority() {
                    stages.push("authority");
                    if (++check === refusedAt) throw refused;
                },
                async reserveGrant() {
                    stages.push("grant");
                    return {};
                },
                signal: new AbortController().signal,
                deadlineAt: Date.now() + 1_000,
            },
        ),
    ).rejects.toBe(refused);
    expect(stages).toEqual(expected);
    expect(dns).toHaveBeenCalledTimes(expected.includes("DNS") ? 1 : 0);
    expect(mockHttpsRequest).not.toHaveBeenCalled();
    dns.mockReset();
});

test.each([
    { stale: true, expected: "stale_execution" },
    { stale: false, expected: "sec_not_configured" },
])("without an SEC identity, a stale=$stale request refuses with $expected before DNS or a grant", async ({
    stale,
    expected,
}) => {
    vi.stubEnv("SEC_USER_AGENT", "   ");
    const stages: string[] = [];
    mockHttpsRequest.mockClear();
    const dns = pinnedLookup.mockClear();
    const { executionError } = await import("@convex/execution/errors");
    const { requestPinnedSec } = await import(
        "@convex/integrations/pinnedSecRequest"
    );
    await expect(
        requestPinnedSec(
            "https://data.sec.gov/submissions/CIK0000320193.json",
            "json",
            {
                async checkAuthority() {
                    stages.push("authority");
                    if (stale) throw executionError("stale_execution");
                },
                async reserveGrant() {
                    stages.push("grant");
                    return {};
                },
                signal: new AbortController().signal,
                deadlineAt: Date.now() + 1_000,
            },
        ),
    ).rejects.toMatchObject({ data: { code: expected } });
    expect(stages).toEqual(["authority"]);
    expect(dns).not.toHaveBeenCalled();
    expect(mockHttpsRequest).not.toHaveBeenCalled();
});

test.each([
    { status: 429, contentType: undefined, finishes: false },
    { status: 503, contentType: "text/html", finishes: true },
])("a JSON SEC request preserves the HTTP $status failure and Retry-After", async ({
    status,
    contentType,
    finishes,
}) => {
    const response = Object.assign(new EventEmitter(), {
        socket: { remoteAddress: "93.184.216.34" },
        headers: {
            "retry-after": "8",
            ...(contentType ? { "content-type": contentType } : {}),
        },
        statusCode: status,
        destroy: vi.fn(),
    });
    mockHttpsRequest.mockImplementationOnce((_url, _options, receive) =>
        Object.assign(new EventEmitter(), {
            destroy: vi.fn(),
            end() {
                receive(response);
                if (finishes) {
                    response.emit(
                        "data",
                        Buffer.from("<p>SEC unavailable</p>"),
                    );
                    response.emit("end");
                }
            },
        }),
    );
    const { requestPinnedSec } = await import(
        "@convex/integrations/pinnedSecRequest"
    );
    const failed = await requestPinnedSec(
        "https://data.sec.gov/submissions/CIK0000320193.json",
        "json",
        {
            checkAuthority: async () => {},
            reserveGrant: async () => ({}),
            signal: new AbortController().signal,
            deadlineAt: Date.now() + 1000,
        },
    );
    expect(failed.status).toBe(status);
    expect(failed.headers.get("retry-after")).toBe("8");
    expect(failed.headers.get("content-type")).toBe(contentType ?? null);
    expect(await failed.text()).toBe(finishes ? "<p>SEC unavailable</p>" : "");
});
