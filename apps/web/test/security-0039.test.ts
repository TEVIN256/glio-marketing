import { describe, expect, it } from "vitest";
import type { SqlExecutor } from "@glio/sync";
import { NextRequest } from "next/server";
import nextConfig from "../next.config";
import { proxy } from "../proxy";
import { buildCsp, newNonce } from "@/lib/csp";
import { isOperator, parseOperatorEmails } from "@/lib/operators";
import { INVITES_PER_WORKSPACE_PER_DAY, checkManualReportLimit, inviteLimit } from "@/lib/send-limits";
import { mayCreateAccount } from "@/lib/signup-gate";

const fakeDb = (rows: unknown[] | Error): SqlExecutor & { calls: unknown[][] } => {
  const calls: unknown[][] = [];
  return {
    calls,
    query: async (text: string, params?: unknown[]) => {
      calls.push([text, params]);
      if (rows instanceof Error) throw rows;
      return rows as never;
    },
    transaction: async () => { throw new Error("not used"); },
  } as SqlExecutor & { calls: unknown[][] };
};

describe("operators (Diagnostics, ADR-076)", () => {
  const ops = parseOperatorEmails(" Ops@Example.test , ,not-an-email, second@example.test");
  it("parses a comma-separated list, lower-cased", () => {
    expect(ops).toEqual(["ops@example.test", "second@example.test"]);
    expect(parseOperatorEmails(undefined)).toEqual([]);
  });
  it("needs a confirmed email on the list", () => {
    expect(isOperator({ email: "OPS@example.test", email_confirmed_at: "2026-12-01T00:00:00Z" }, ops)).toBe(true);
    expect(isOperator({ email: "ops@example.test", email_confirmed_at: null }, ops)).toBe(false);
    expect(isOperator({ email: "owner@example.test", email_confirmed_at: "2026-12-01T00:00:00Z" }, ops)).toBe(false);
    expect(isOperator({ email: "ops@example.test", email_confirmed_at: "2026-12-01T00:00:00Z" }, [])).toBe(false);
    expect(isOperator(null, ops)).toBe(false);
  });
});

describe("invite limits", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const ago = (mins: number) => new Date(now.getTime() - mins * 60_000).toISOString();
  it("allows a normal invite", () => {
    expect(inviteLimit([{ email: "a@example.test", created_at: ago(60) }], "b@example.test", now)).toBe("ok");
  });
  it("refuses the same email again within 10 minutes, allows it after", () => {
    expect(inviteLimit([{ email: "a@example.test", created_at: ago(5) }], "a@example.test", now)).toBe("invite_too_soon");
    expect(inviteLimit([{ email: "a@example.test", created_at: ago(11) }], "a@example.test", now)).toBe("ok");
  });
  it("refuses past the daily cap, counting only the last 24 hours", () => {
    const many = Array.from({ length: INVITES_PER_WORKSPACE_PER_DAY }, (_, i) => ({ email: `p${i}@example.test`, created_at: ago(30 + i) }));
    expect(inviteLimit(many, "new@example.test", now)).toBe("invite_daily_limit");
    const old = many.map((r) => ({ ...r, created_at: ago(25 * 60) }));
    expect(inviteLimit(old, "new@example.test", now)).toBe("ok");
  });
});

describe("report send-now limits", () => {
  it("refuses a client sent in the last minutes", async () => {
    await expect(checkManualReportLimit(fakeDb([{ client_recent: 1, workspace_day: 1 }]), "w", "c", 2)).rejects.toMatchObject({ code: "REPORT_SENT_RECENTLY" });
  });
  it("refuses past the workspace daily cap", async () => {
    await expect(checkManualReportLimit(fakeDb([{ client_recent: 0, workspace_day: 199 }]), "w", "c", 2)).rejects.toMatchObject({ code: "REPORT_DAILY_LIMIT" });
  });
  it("allows otherwise", async () => {
    await expect(checkManualReportLimit(fakeDb([{ client_recent: 0, workspace_day: 10 }]), "w", "c", 2)).resolves.toBeUndefined();
  });
});

describe("invite-only sign-up", () => {
  it("follows the database answer", async () => {
    const yes = fakeDb([{ allowed: true }]);
    expect(await mayCreateAccount(yes, " Invited@Example.test ")).toBe(true);
    expect(yes.calls[0]![1]).toEqual(["Invited@Example.test"]);
    expect(await mayCreateAccount(fakeDb([{ allowed: false }]), "x@example.test")).toBe(false);
  });
  it("fails closed when the check cannot run", async () => {
    expect(await mayCreateAccount(fakeDb(new Error("relation does not exist")), "x@example.test")).toBe(false);
  });
});

describe("security headers", () => {
  it("are sent on every page", async () => {
    const rules = await nextConfig.headers!();
    expect(rules[0]!.source).toBe("/:path*");
    const h = Object.fromEntries(rules[0]!.headers.map((x) => [x.key, x.value]));
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Content-Security-Policy"]).toBeUndefined(); // set per page by proxy.ts, with a nonce (ADR-078)
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["Strict-Transport-Security"]).toMatch(/^max-age=\d+$/);
  });
});

describe("page script policy (ADR-078)", () => {
  it("allows only scripts carrying this page's nonce", () => {
    const csp = buildCsp("abc123==");
    const script = csp.split("; ").find((d) => d.startsWith("script-src "))!;
    expect(script).toBe("script-src 'self' 'nonce-abc123==' 'strict-dynamic'");
    expect(script).not.toContain("unsafe-inline");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(buildCsp("n", true)).toContain("'unsafe-eval'");
    expect(buildCsp("n", false)).not.toContain("unsafe-eval");
  });

  it("makes a fresh, unguessable nonce each time", () => {
    const a = newNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(new Set(Array.from({ length: 50 }, newNonce)).size).toBe(50);
  });

  it("the proxy sends the policy to the page renderer and to the browser, with the same nonce", async () => {
    const saved = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY };
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    try {
      const req = new NextRequest("https://www.example.test/login");
      const res = await proxy(req);
      const sent = res.headers.get("content-security-policy")!;
      expect(sent).toMatch(/'nonce-[A-Za-z0-9+/]+=*'/);
      expect(req.headers.get("content-security-policy")).toBe(sent);
      const again = (await proxy(new NextRequest("https://www.example.test/login"))).headers.get("content-security-policy");
      expect(again).not.toBe(sent);
    } finally {
      if (saved.url) process.env.NEXT_PUBLIC_SUPABASE_URL = saved.url;
      if (saved.key) process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = saved.key;
    }
  });
});
