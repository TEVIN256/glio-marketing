import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** Zid order events endpoint (ADR-081): signed per store, answered at once, the day re-read afterwards. SYNTHETIC data. */

const later: Array<() => Promise<void>> = [];
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => Promise<void>) => { later.push(fn); } }));
const syncs: unknown[][] = [];
vi.mock("@/lib/store", () => ({ syncClientStore: async (...a: unknown[]) => { syncs.push(a.slice(1)); return { stores: 1, complete: true, days: 0, remaining: 0 }; } }));
vi.mock("@glio/sync", async (orig) => ({
  ...(await orig<typeof import("@glio/sync")>()),
  workspacesWithEndedPlan: async () => new Set(["ws-paused"]),
  zidOrderEventConnections: async (_db: unknown, store: string) => store === "42"
    ? [{ workspace_id: "ws-1", client_id: "c-1", timezone: "Asia/Riyadh" }, { workspace_id: "ws-paused", client_id: "c-2", timezone: "Asia/Riyadh" }]
    : [],
}));
vi.mock("@/lib/server-db", () => ({ serverDb: () => ({ query: async () => [], transaction: async () => undefined }) }));

const { POST } = await import("@/app/api/zid/orders/route");
const { isPublicPath } = await import("../proxy");
const { zidOrderWebhookPassword } = await import("@glio/sync");
const { todayIn } = await import("@glio/core");

const SECRET = "test-secret-0123456789abcdefghijklmnop";
const order = (created: string) => JSON.stringify({ id: 7, created_at: created, customer: { name: "Test Customer", email: "customer@example.test" } });
function post(body: string, o: { store?: string; event?: string; signFor?: string; test?: boolean } = {}) {
  const password = zidOrderWebhookPassword(SECRET, o.signFor ?? o.store ?? "42");
  return POST(new NextRequest(`https://www.glioagency.org/api/zid/orders?store=${o.store ?? "42"}`, {
    method: "POST", body,
    headers: {
      "content-type": "application/json", "webhook-event": o.event ?? "order.create",
      "x-signature": createHmac("sha256", password).update(Buffer.from(body)).digest("hex"),
      authorization: `Basic ${Buffer.from(`glio:${password}`).toString("base64")}`,
      ...(o.test ? { "x-webhook-test": "true" } : {}),
    },
  }));
}

beforeEach(() => {
  later.length = 0;
  syncs.length = 0;
  process.env.ZID_WEBHOOK_SECRET = SECRET;
});

describe("Zid order events endpoint (ADR-081)", () => {
  it("refuses a delivery not signed for that store, or without a store", async () => {
    expect((await post(order("2026-01-10 12:00:00"), { signFor: "43" })).status).toBe(401);
    expect((await post(order("2026-01-10 12:00:00"), { store: "abc" })).status).toBe(401);
    process.env.ZID_WEBHOOK_SECRET = "";
    expect((await post(order("2026-01-10 12:00:00"))).status).toBe(401);
    expect(later).toEqual([]);
  });

  it("answers 200 at once, then re-reads today for the store's active, unpaused connections", async () => {
    const today = todayIn("Asia/Riyadh");
    const res = await post(order(`${today} 12:00:00`));
    expect(res.status).toBe(200);
    expect(syncs).toEqual([]); // nothing before the answer
    await later[0]!();
    expect(syncs).toEqual([["ws-1", "c-1", today, today, 40_000, { today: true, todayOnly: true, trigger: "zid:order.create" }]]);
  });

  it("an event about an earlier day's order re-reads that day as well as today", async () => {
    await post(order("2026-01-03 09:00:00"), { event: "order.status.update" });
    await later[0]!();
    expect(syncs).toEqual([["ws-1", "c-1", "2026-01-03", "2026-01-03", 40_000, { today: true, todayOnly: false, trigger: "zid:order.status.update" }]]);
  });

  it("ignores other events and Zid's test deliveries (200, so Zid doesn't retry); 400 for a body that isn't JSON", async () => {
    expect((await post(order("2026-01-10 12:00:00"), { event: "product.update" })).status).toBe(200);
    expect((await post(order("2026-01-10 12:00:00"), { test: true })).status).toBe(200);
    expect(later).toEqual([]);
    expect((await post("{not json")).status).toBe(400);
  });

  it("is reachable signed out", () => {
    expect(isPublicPath("/api/zid/orders")).toBe(true);
  });
});
