import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanCode, deviceName, groupSecret, needsSecondStep, tokenAal, verifiedAuthenticators } from "@/lib/two-step";

/** Two-step sign-in (ADR-058): who must enter a code, and where requireUser sends them. SYNTHETIC data. */

const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const totp = (id: string, status: string, created_at = "2026-12-01T00:00:00Z") =>
  ({ id, factor_type: "totp", status, friendly_name: `Phone ${id}`, created_at });

describe("two-step helpers", () => {
  it("reads the session level from the access token", () => {
    expect(tokenAal(jwt({ sub: "u", aal: "aal2" }))).toBe("aal2");
    expect(tokenAal(jwt({ sub: "u" }))).toBeNull();
    expect(tokenAal("not-a-token")).toBeNull();
    expect(tokenAal("a.%%%.c")).toBeNull();
    expect(tokenAal(undefined)).toBeNull();
  });

  it("asks for the code only when a confirmed factor exists and the session hasn't used it", () => {
    expect(needsSecondStep([], "aal1")).toBe(false);
    expect(needsSecondStep(undefined, null)).toBe(false);
    expect(needsSecondStep([totp("a", "unverified")], "aal1")).toBe(false); // setup never finished
    expect(needsSecondStep([totp("a", "verified")], "aal1")).toBe(true);
    expect(needsSecondStep([totp("a", "verified")], null)).toBe(true);
    expect(needsSecondStep([totp("a", "verified")], "aal2")).toBe(false);
    // Any confirmed factor counts, like the database check.
    expect(needsSecondStep([{ id: "p", factor_type: "phone", status: "verified" }], "aal1")).toBe(true);
  });

  it("lists confirmed authenticator apps oldest first", () => {
    const list = verifiedAuthenticators([
      totp("new", "verified", "2026-12-05T00:00:00Z"), totp("half", "unverified"), totp("old", "verified", "2026-11-01T00:00:00Z"),
      { id: "p", factor_type: "phone", status: "verified" },
    ]);
    expect(list.map((f) => f.id)).toEqual(["old", "new"]);
  });

  it("accepts codes as people type them, in Latin or Arabic digits", () => {
    expect(cleanCode("123456")).toBe("123456");
    expect(cleanCode(" 123 456 ")).toBe("123456");
    expect(cleanCode("123-456")).toBe("123456");
    expect(cleanCode("١٢٣٤٥٦")).toBe("123456");
    expect(cleanCode("۱۲۳۴۵۶")).toBe("123456");
    for (const bad of ["12345", "1234567", "12345a", "", null, 123456]) expect(cleanCode(bad), String(bad)).toBeNull();
  });

  it("formats the setup key and device names", () => {
    expect(groupSecret("JBSWY3DPEHPK3PXPJBSW")).toBe("JBSW Y3DP EHPK 3PXP JBSW");
    expect(deviceName("  My\nphone\u202E  ", "Authenticator app")).toBe("My phone");
    expect(deviceName("", "Authenticator app")).toBe("Authenticator app");
    expect(deviceName("x".repeat(60), "d")).toHaveLength(40);
  });
});

// ---- requireUser: the app-side gate ----

const state = { user: null as null | { id: string; email: string; factors: unknown[] }, token: "", path: "/w/ws-1/c/c-1?from=2026-12-01", requiredBy: [] as string[], rpcCalls: 0 };
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [], set: () => {} }),
  headers: async () => new Headers({ "x-glio-path": state.path }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error(`REDIRECT ${url}`), { url }); },
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user }, error: state.user ? null : { message: "no session" } }),
      getSession: async () => ({ data: { session: state.token ? { access_token: state.token } : null } }),
    },
    rpc: async (name: string) => {
      state.rpcCalls++;
      return name === "two_step_requiring_workspaces" ? { data: state.requiredBy, error: null } : { data: null, error: { message: "unknown" } };
    },
  }),
}));

describe("requireUser", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.example.test";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
  });
  const run = async (opts?: { allowSecondStepPending?: boolean; allowTwoStepSetup?: boolean }) => {
    const { requireUser } = await import("@/lib/supabase/server");
    try {
      const r = await requireUser(opts);
      return { ok: true, pending: r.secondStepPending };
    } catch (e) {
      return { redirect: (e as { url?: string }).url };
    }
  };

  it("sends signed-out visitors to the login page", async () => {
    state.user = null;
    expect(await run()).toEqual({ redirect: "/login" });
  });

  it("lets people without two-step sign-in through after the password", async () => {
    state.user = { id: "u1", email: "a@example.test", factors: [totp("half", "unverified")] };
    state.token = jwt({ sub: "u1", aal: "aal1" });
    expect(await run()).toEqual({ ok: true, pending: false });
  });

  it("sends people with two-step on to the code page, then back to what they asked for", async () => {
    state.user = { id: "u1", email: "a@example.test", factors: [totp("a", "verified")] };
    state.token = jwt({ sub: "u1", aal: "aal1" });
    expect(await run()).toEqual({ redirect: `/login/two-step?next=${encodeURIComponent("/w/ws-1/c/c-1?from=2026-12-01")}` });
    state.path = "//evil.example.test/";
    expect(await run()).toEqual({ redirect: "/login/two-step" }); // never a link to another site
    expect(await run({ allowSecondStepPending: true })).toEqual({ ok: true, pending: true });
    state.token = jwt({ sub: "u1", aal: "aal2" });
    expect(await run()).toEqual({ ok: true, pending: false });
  });

  it("sends owners and managers of a workspace that requires it to set it up; the account page stays open to them", async () => {
    state.user = { id: "u2", email: "m@example.test", factors: [] };
    state.token = jwt({ sub: "u2", aal: "aal1" });
    state.requiredBy = ["Test Agency 2FA"];
    expect(await run()).toEqual({ redirect: "/account?ts=required#two-step" });
    const { requireUser } = await import("@/lib/supabase/server");
    expect((await requireUser({ allowTwoStepSetup: true })).requiredBy).toEqual(["Test Agency 2FA"]);
    state.requiredBy = [];
    expect(await run()).toEqual({ ok: true, pending: false });
  });

  it("doesn't ask the database again once the session has the code", async () => {
    state.user = { id: "u1", email: "a@example.test", factors: [totp("a", "verified")] };
    state.token = jwt({ sub: "u1", aal: "aal2" });
    state.requiredBy = ["Test Agency 2FA"];
    state.rpcCalls = 0;
    expect(await run()).toEqual({ ok: true, pending: false });
    expect(state.rpcCalls).toBe(0);
    state.requiredBy = [];
  });
});
