import { describe, expect, it } from "vitest";
import { fillMessage, onboardingCsv, summarize } from "@/lib/onboarding";
import { ScanError, checkedLookup, fetchStorePage, isPrivateAddress, pinnedFetch } from "@/lib/site-scan";

/** Onboarding checklist helpers (ADR-049): the store page fetch can't be pointed inward; the handover sheet is safe to open. */
describe("store page scan safety", () => {
  it("refuses private, loopback, link-local and metadata addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["104.18.10.10", "2606:4700::6810:a0a"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("fetches only https pages on public hosts, re-checks every redirect, and refuses non-pages", async () => {
    const publicIp = async () => ["104.18.10.10"];
    const page = (status: number, body: string, headers: Record<string, string> = { "content-type": "text/html" }) =>
      async () => new Response(body, { status, headers });
    expect(await fetchStorePage("https://shop.example.test/", { resolve: publicIp, fetch: page(200, "<html>G-ABC1234567</html>") as typeof fetch }))
      .toEqual({ html: "<html>G-ABC1234567</html>", host: "shop.example.test" });

    await expect(fetchStorePage("http://shop.example.test/", { resolve: publicIp })).rejects.toMatchObject({ code: "SCAN_BAD_URL" });
    await expect(fetchStorePage("https://127.0.0.1/", { resolve: publicIp })).rejects.toMatchObject({ code: "SCAN_BAD_URL" });
    await expect(fetchStorePage("https://shop.example.test:8443/", { resolve: publicIp })).rejects.toMatchObject({ code: "SCAN_BAD_URL" });
    await expect(fetchStorePage("https://intranet.example.test/", { resolve: async () => ["10.0.0.5"] })).rejects.toBeInstanceOf(ScanError);

    // A redirect to an inside address is refused before it is fetched.
    let fetched = 0;
    const redirecting = (async () => { fetched++; return new Response("", { status: 302, headers: { location: "https://inside.example.test/" } }); }) as typeof fetch;
    await expect(fetchStorePage("https://shop.example.test/", {
      fetch: redirecting, resolve: async (h) => (h === "inside.example.test" ? ["169.254.169.254"] : ["104.18.10.10"]),
    })).rejects.toMatchObject({ code: "SCAN_BAD_URL" });
    expect(fetched).toBe(1);

    await expect(fetchStorePage("https://shop.example.test/", { resolve: publicIp, fetch: page(200, "{}", { "content-type": "application/json" }) as typeof fetch }))
      .rejects.toMatchObject({ code: "SCAN_NOT_HTML" });
    await expect(fetchStorePage("https://shop.example.test/", { resolve: publicIp, fetch: page(403, "no") as typeof fetch }))
      .rejects.toMatchObject({ code: "SCAN_HTTP_ERROR" });
  });

  it("the connection uses only the checked addresses (no DNS rebinding, ADR-077)", async () => {
    const look = (answer: string[] | Error, all: boolean) => new Promise<{ err: Error | null; address?: unknown; family?: number }>((done) => {
      const fn = checkedLookup(async () => { if (answer instanceof Error) throw answer; return answer; }) as unknown as
        (h: string, o: { all: boolean }, cb: (err: Error | null, address?: unknown, family?: number) => void) => void;
      fn("shop.example.test", { all }, (err, address, family) => done({ err, address, family }));
    });
    expect(await look(["104.18.10.10"], false)).toEqual({ err: null, address: "104.18.10.10", family: 4 });
    expect((await look(["104.18.10.10", "2606:4700::6810:a0a"], true)).address)
      .toEqual([{ address: "104.18.10.10", family: 4 }, { address: "2606:4700::6810:a0a", family: 6 }]);
    expect((await look(["104.18.10.10", "10.0.0.5"], true)).err).toMatchObject({ code: "SCAN_BAD_URL" });
    expect((await look(new Error("ENOTFOUND"), false)).err).toMatchObject({ code: "SCAN_DNS_FAILED" });

    // The name answers "public" to the check, then "private" when the request connects: refused, nothing is sent.
    let asked = 0;
    const rebinding = async () => (++asked === 1 ? ["104.18.10.10"] : ["127.0.0.1"]);
    await expect(fetchStorePage("https://rebind.example.test/", { resolve: rebinding })).rejects.toMatchObject({ code: "SCAN_BAD_URL" });
    expect(asked).toBe(2);
    await expect(pinnedFetch(async () => ["169.254.169.254"])("https://meta.example.test/", {
      redirect: "manual", signal: AbortSignal.timeout(2000), headers: {},
    })).rejects.toMatchObject({ code: "SCAN_BAD_URL" });
  });
});

describe("checklist summary, handover sheet and messages", () => {
  it("counts what's left and who it waits on; out of scope rows don't count", () => {
    expect(summarize([
      { status: "verified", waiting_on: "glio", blocks_launch: true },
      { status: "blocked", waiting_on: "client", blocks_launch: true },
      { status: "not_started", waiting_on: "developer", blocks_launch: false },
      { status: "out_of_scope", waiting_on: "glio", blocks_launch: true },
    ])).toEqual({ total: 3, verified: 1, open: 2, blockingLaunch: 1, waiting: { glio: 0, client: 1, developer: 1, ads_team: 0 } });
  });

  it("writes a CSV Excel opens with Arabic intact, and neutralises formulas", () => {
    const csv = onboardingCsv({
      clientName: "عميل تجريبي", template: "Zid store", storeUrl: "https://shop.example.test/",
      items: [{ item_key: "gtm", position: 0, status: "configured", waiting_on: "developer", blocks_launch: true,
        reference: "GTM-ABC123", note: '=HYPERLINK("http://evil.example.test")', evidence: "Tag Manager GTM-ABC123 found", status_source: "auto", updated_at: "2026-12-05T10:00:00Z" }],
      label: (k) => k.toUpperCase(), statusLabel: (s) => s, waitingLabel: (w) => w,
    });
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain('"عميل تجريبي","GTM","configured","developer","Yes","GTM-ABC123"');
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.example.test"")"`);
  });

  it("fills messages and leaves blanks to complete by hand", () => {
    expect(fillMessage("Hi {developer}, GTM {gtm} on {domain}", { developer: null, gtm: "GTM-ABC123", domain: "shop.example.test" }))
      .toBe("Hi ____, GTM GTM-ABC123 on shop.example.test");
  });
});
