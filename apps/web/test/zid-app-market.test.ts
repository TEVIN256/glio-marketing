import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const recorded: unknown[] = [];
let failNext = false;
vi.mock("@glio/sync", async (orig) => ({
  ...(await orig<typeof import("@glio/sync")>()),
  recordZidEvent: async (_deps: unknown, e: unknown) => {
    if (failNext) throw Object.assign(new Error("db down"), { code: "ECONNREFUSED" });
    recorded.push(e);
    return { droppedConnections: 0 };
  },
}));
vi.mock("@/lib/server-db", () => ({ serverDb: () => ({ query: async () => [], transaction: async () => undefined }) }));

const { POST } = await import("@/app/api/zid/events/route");
const { isPublicPath } = await import("../proxy");
const { secretMatches } = await import("@/lib/zid-webhook");

const SECRET = "test-secret-0123456789abcdefghijklmnop";
const post = (body: unknown, secret: string | null = SECRET) => POST(new NextRequest("https://www.glioagency.org/api/zid/events", {
  method: "POST",
  headers: { "content-type": "application/json", ...(secret === null ? {} : { "x-glio-webhook-secret": secret }) },
  body: typeof body === "string" ? body : JSON.stringify(body),
}));
const install = { event_name: "app.market.application.install", store_id: 507530, store_uuid: "d78468cd-4b44-4fee-a00d-76561f35787c",
  plan_name: "Test Plan", plan_type: "Paid", status: "active", merchant_email: "merchant@example.test", merchant_phone_no: "966500000000" };

beforeEach(() => {
  recorded.length = 0;
  failNext = false;
  process.env.ZID_WEBHOOK_SECRET = SECRET;
});

describe("Zid App Market events endpoint (ADR-079)", () => {
  it("refuses a missing or wrong secret, and accepts nothing while GLIO's secret is unset or short", async () => {
    expect((await post(install, null)).status).toBe(401);
    expect((await post(install, `${SECRET}x`)).status).toBe(401);
    process.env.ZID_WEBHOOK_SECRET = "";
    expect((await post(install, "")).status).toBe(401);
    expect(secretMatches("short", "short")).toBe(false);
    expect(secretMatches(SECRET, SECRET)).toBe(true);
    expect(recorded).toEqual([]);
  });

  it("records a valid event, without the merchant's email or phone", async () => {
    const res = await post(install);
    expect(res.status).toBe(200);
    expect(recorded).toHaveLength(1);
    expect(JSON.stringify(recorded)).not.toMatch(/example\.test|9665/);
  });

  it("400 for what isn't an event (no retry), 200 for events GLIO ignores, 500 when the database fails (Zid retries)", async () => {
    expect((await post("not json")).status).toBe(400);
    expect((await post({ event_name: "order.create", store_id: 1 })).status).toBe(400);
    expect((await post({ ...install, store_id: undefined })).status).toBe(400);
    expect((await post("x".repeat(70_000))).status).toBe(400);
    expect((await post({ event_name: "app.market.addon.purchased", store_id: 1 })).status).toBe(200);
    failNext = true;
    expect((await post(install)).status).toBe(500);
  });

  it("the activation journey is reachable signed out; the private app's start page is not", () => {
    for (const p of ["/api/zid/events", "/integrations/zid/install", "/integrations/zid/callback", "/integrations/zid/setup"]) {
      expect({ p, open: isPublicPath(p) }).toEqual({ p, open: true });
    }
    expect(isPublicPath("/integrations/zid/start")).toBe(false);
    expect(isPublicPath("/integrations/zid/setupx")).toBe(false);
  });
});
