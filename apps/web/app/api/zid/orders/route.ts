import { after, type NextRequest, NextResponse } from "next/server";
import { todayIn } from "@glio/core";
import {
  STORE_DEFAULT_TIMEZONE, isZidOrderEvent, verifyZidOrderDelivery, workspacesWithEndedPlan, zidOrderEventConnections, zidOrderEventDay,
} from "@glio/sync";
import { env } from "@/lib/env";
import { describeError } from "@/lib/errors";
import { serverDb } from "@/lib/server-db";
import { syncClientStore } from "@/lib/store";

export const maxDuration = 60;

/** An order event carries one order; anything this big isn't one. */
const MAX_BODY_BYTES = 1024 * 1024;

/**
 * Zid store order events (ADR-081): https://www.glioagency.org/api/zid/orders?store=<store id>, subscribed per
 * store through Zid's Merchant API. Every delivery must carry Zid's signature for that store (X-Signature and
 * Basic credentials, keyed with the store's webhook password). Answers: 401 not signed for that store ·
 * 400 not JSON · 200 accepted or deliberately ignored. Zid allows 10 seconds, so GLIO answers first and then
 * re-reads the order's day through the API (today so far, and the order's own day if it is an earlier one).
 * Nothing from the payload is stored or logged except the event name, the store id and the order's date.
 */
export async function POST(request: NextRequest) {
  const storeId = request.nextUrl.searchParams.get("store") ?? "";
  if (!/^\d{1,20}$/.test(storeId)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const raw = Buffer.from(await request.arrayBuffer());
  if (raw.length > MAX_BODY_BYTES) return NextResponse.json({ error: "too_large" }, { status: 400 });
  const signed = verifyZidOrderDelivery({
    rawBody: raw, signature: request.headers.get("x-signature"), authorization: request.headers.get("authorization"),
    secret: env.zidWebhookSecret(), storeId,
  });
  if (!signed) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const name = request.headers.get("webhook-event");
  if (!isZidOrderEvent(name) || request.headers.get("x-webhook-test") === "true") {
    console.info(JSON.stringify({ event: "zid_order_event_ignored", name: name?.slice(0, 60) ?? null, store: storeId }));
    return NextResponse.json({ ok: true, ignored: true });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    return NextResponse.json({ error: "not_json" }, { status: 400 });
  }
  const orderDay = zidOrderEventDay(body);
  body = null; // the order (customer details included) is not kept
  console.info(JSON.stringify({ event: "zid_order_event", name, store: storeId, day: orderDay }));
  after(() => refreshFromEvent(storeId, name, orderDay));
  return NextResponse.json({ ok: true });
}

async function refreshFromEvent(storeId: string, name: string, orderDay: string | null): Promise<void> {
  const db = serverDb();
  try {
    const paused = await workspacesWithEndedPlan(db);
    const connections = (await zidOrderEventConnections(db, storeId)).filter((c) => !paused.has(c.workspace_id));
    for (const c of connections) {
      const today = todayIn(c.timezone ?? STORE_DEFAULT_TIMEZONE);
      const earlier = orderDay !== null && orderDay < today;
      try {
        // Today so far always; an earlier day too when the order is from one (e.g. a later cancellation).
        await syncClientStore(db, c.workspace_id, c.client_id, earlier ? orderDay : today, earlier ? orderDay : today, 40_000,
          { today: true, todayOnly: !earlier, trigger: `zid:${name}` });
      } catch (err) {
        const d = describeError(err);
        console.error(JSON.stringify({ event: "zid_order_event_sync_failed", name, store: storeId, client: c.client_id, code: d.code }));
      }
    }
  } catch (err) {
    console.error(JSON.stringify({ event: "zid_order_event_failed", name, store: storeId, code: describeError(err).code }));
  }
}
