import { createHmac, timingSafeEqual } from "node:crypto";
import type { ZidConnector } from "@glio/connectors";
import type { SecretStore } from "./secrets.ts";
import type { SqlExecutor } from "./sql.ts";
import { unpackTokens } from "./store-sales.ts";

/**
 * Zid order events (ADR-081; docs.zid.sa "Webhooks", "Receive webhooks", "Order events", read 2026-12-23).
 *
 *  - Store events are not subscribed in the Partner Dashboard: GLIO subscribes each App Market store
 *    through the Merchant API (Create webhook, scope Webhooks read and write) once it has the store's
 *    tokens, and again on every sync a person starts (Zid returns the existing webhook for an identical
 *    request; Zid deletes them on uninstall, so a reinstall subscribes afresh).
 *  - Each delivery goes to /api/zid/orders?store=<store id>, signed: X-Signature is the hex HMAC-SHA256
 *    of the raw body keyed with the webhook's password, plus Basic credentials. The password is derived
 *    per store from ZID_WEBHOOK_SECRET, so no new secret is stored anywhere.
 *  - An event carries the whole order, customer details included. GLIO keeps none of it: it only
 *    reads the order's day, then re-reads that day's order list through the API like any sync (the
 *    list is redacted and archived; the figures come from it). Events can repeat or arrive out of
 *    order, which doesn't matter: each one re-reads the current state.
 */

export const ZID_ORDER_EVENTS = ["order.create", "order.status.update", "order.payment_status.update", "order.refund.create"] as const;
export type ZidOrderEventName = (typeof ZID_ORDER_EVENTS)[number];
export const ZID_ORDER_WEBHOOK_ID = "glio-orders";
export const ZID_ORDER_WEBHOOK_USER = "glio";

export function isZidOrderEvent(name: string | null): name is ZidOrderEventName {
  return name !== null && (ZID_ORDER_EVENTS as readonly string[]).includes(name);
}

/** The webhook password for one store: derived from GLIO's webhook secret (at least 32 characters). */
export function zidOrderWebhookPassword(secret: string, storeId: string): string {
  if (secret.length < 32) throw Object.assign(new Error("ZID_WEBHOOK_SECRET is not set"), { code: "ZID_WEBHOOK_SECRET_MISSING" });
  return createHmac("sha256", secret).update(`glio-zid-orders:${storeId}`, "utf8").digest("hex");
}

/** A delivery is Zid's when both its Basic credentials and its body signature match the store's password. */
export function verifyZidOrderDelivery(a: {
  rawBody: Buffer; signature: string | null; authorization: string | null; secret: string; storeId: string;
}): boolean {
  if (a.secret.length < 32 || !a.signature || !a.authorization) return false;
  const password = zidOrderWebhookPassword(a.secret, a.storeId);
  const expectedSig = createHmac("sha256", password).update(a.rawBody).digest("hex");
  const expectedAuth = `Basic ${Buffer.from(`${ZID_ORDER_WEBHOOK_USER}:${password}`, "utf8").toString("base64")}`;
  return same(a.signature.trim().toLowerCase(), expectedSig) && same(a.authorization.trim(), expectedAuth);
}

function same(given: string, expected: string): boolean {
  const x = Buffer.from(given);
  const y = Buffer.from(expected);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The store day an order event is about: the date of its created_at ("YYYY-MM-DD hh:mm:ss"), or null.
 * Only this is read from the event; the rest of the order (customer details) is dropped unread.
 */
export function zidOrderEventDay(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const created = (body as Record<string, unknown>).created_at;
  if (typeof created !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(created.trim());
  return m ? m[1]! : null;
}

/**
 * Subscribe an App Market store to GLIO's order events. Private-app connections (WAKE UP) are left
 * alone: that app has no Webhooks permission. Returns how many events were subscribed (0 = not a
 * market connection).
 */
export async function subscribeZidOrderEvents(
  deps: { db: SqlExecutor; secrets: SecretStore; connector: ZidConnector },
  args: { connectionId: string; targetBase: string; secret: string },
): Promise<number> {
  const [c] = await deps.db.query(
    `select s.external_store_id, c.secret_ref, c.zid_app from public.store_connections s
     join public.store_credentials c on c.connection_id = s.id where s.id = $1 and s.platform = 'zid'`,
    [args.connectionId],
  );
  if (!c || c.zid_app !== "market") return 0;
  const storeId = c.external_store_id as string;
  const tokens = unpackTokens(await deps.secrets.get(c.secret_ref as string));
  const password = zidOrderWebhookPassword(args.secret, storeId);
  const targetUrl = `${args.targetBase.replace(/\/$/, "")}/api/zid/orders?store=${encodeURIComponent(storeId)}`;
  await Promise.all(ZID_ORDER_EVENTS.map((event) => deps.connector.createWebhook(tokens, {
    event, targetUrl, originalId: ZID_ORDER_WEBHOOK_ID, username: ZID_ORDER_WEBHOOK_USER, password,
  })));
  return ZID_ORDER_EVENTS.length;
}

/** The connections an order event is for: App Market connections of that store, active, in workspaces not paused. */
export async function zidOrderEventConnections(db: SqlExecutor, storeId: string): Promise<Array<{ workspace_id: string; client_id: string; timezone: string | null }>> {
  return (await db.query(
    `select s.workspace_id, s.client_id, s.timezone from public.store_connections s
     join public.store_credentials c on c.connection_id = s.id
     where s.platform = 'zid' and s.external_store_id = $1 and s.status = 'active' and c.zid_app = 'market'`,
    [storeId],
  )) as Array<{ workspace_id: string; client_id: string; timezone: string | null }>;
}
