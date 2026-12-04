import { requestPinnedPublicSource } from "@convex/sourceActions";
import { expect, vi } from "vitest";

export const secSubmissions =
    "https://data.sec.gov/submissions/CIK0001818201.json";
export const secFiling =
    "https://www.sec.gov/Archives/edgar/data/1818201/000095017025000001/filing.htm";

export function simulatePublisher(responseFor: (url: string) => Response) {
    vi.mocked(requestPinnedPublicSource).mockImplementation(
        async (url, _address, options) => {
            options?.observeDispatch?.("unknown");
            const response = responseFor(url);
            options?.observeDispatch?.("response_received");
            return response;
        },
    );
}

export function simulateSec(filingStatus = 200) {
    simulatePublisher((url) => {
        if (url === secSubmissions)
            return Response.json({
                cik: "1818201",
                name: "Fixture issuer",
                tickers: ["FIX"],
                exchanges: ["NYSE"],
                filings: {
                    recent: {
                        accessionNumber: [
                            "0000950170-25-000002",
                            "0000950170-25-000001",
                        ],
                        filingDate: ["2025-05-01", "2025-04-15"],
                        primaryDocument: ["filing.htm", "filing.htm"],
                    },
                },
            });
        expect(url).toBe(secFiling);
        return new Response(
            "<html><body><p>Date of Report (Date of earliest event reported): April 9, 2025</p><p>On April 9, 2025, the issuer was notified that its export license was required.</p></body></html>",
            {
                status: filingStatus,
                headers: {
                    "content-type": "text/html",
                    ...(filingStatus === 302 ? { location: secFiling } : {}),
                },
            },
        );
    });
}
