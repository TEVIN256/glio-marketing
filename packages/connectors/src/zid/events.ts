/**
 * Zid App Market events (ADR-079), as documented in "Subscription and app events"
 * (docs.zid.sa/subscription-and-app-events-2490915m0, read 2026-12-17):
 *
 *  - Zid POSTs JSON to the app's webhook URL, with the custom headers set in the Partner
 *    Dashboard (GLIO sends a secret header; a secret in the URL is refused at review).
 *  - Installation/app events: app.market.application.{authorized,install,uninstall,rated},
 *    app.market.private.plan.request. Subscription events: app.market.subscription.{active,
 *    warning,suspended,expired,renew,upgrade,refunded}. Usage-based and add-on events have other
 *    shapes; GLIO's plans are recurring, so those are acknowledged and ignored.
 *  - The 12 standard events share one payload: app_id, store_id, store_uuid, store_url,
 *    plan_name, plan_id, plan_type (Paid | Free | Free Trial | Usage Based | Free (Without Plan)),
 *    status, start_date, end_date, amount_paid, old_plan_name, merchant_email,
 *    merchant_phone_no, event_name, payment_date.
 *  - Branch on event_name, never on status (status falls back to the event's last word when the
 *    merchant has no subscription). Events can arrive twice or out of order; failed deliveries
 *    (connection error, 5xx, 429) are retried after 1, 5, 15 and 60 minutes.
 *
 * The merchant's email and phone are in every payload; GLIO doesn't keep them (they are not
 * returned from here).
 */

export const ZID_APP_EVENTS = [
  "app.market.application.authorized",
  "app.market.application.install",
  "app.market.application.uninstall",
  "app.market.application.rated",
  "app.market.private.plan.request",
  "app.market.subscription.active",
  "app.market.subscription.warning",
  "app.market.subscription.suspended",
  "app.market.subscription.expired",
  "app.market.subscription.renew",
  "app.market.subscription.upgrade",
  "app.market.subscription.refunded",
] as const;
export type ZidAppEventName = (typeof ZID_APP_EVENTS)[number];

export interface ZidAppEvent {
  name: ZidAppEventName;
  appId: string | null;
  /** Zid's numeric store id, as text: the same value GLIO stores as the store's external id. */
  storeId: string;
  storeUuid: string | null;
  planName: string | null;
  planType: string | null;
  status: string | null;
  endDate: string | null;
}

export type ZidEventParse =
  | { kind: "event"; event: ZidAppEvent }
  /** A valid event GLIO doesn't act on (usage-based, add-ons): answer 200 so Zid doesn't retry. */
  | { kind: "ignored"; name: string }
  | { kind: "invalid"; reason: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseZidEvent(body: unknown): ZidEventParse {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { kind: "invalid", reason: "not_an_object" };
  const b = body as Record<string, unknown>;
  const name = text(b.event_name, 100);
  if (!name) return { kind: "invalid", reason: "no_event_name" };
  if (!(ZID_APP_EVENTS as readonly string[]).includes(name)) {
    return name.startsWith("app.market.") ? { kind: "ignored", name } : { kind: "invalid", reason: "unknown_event" };
  }
  const storeId = typeof b.store_id === "number" && Number.isSafeInteger(b.store_id) && b.store_id > 0 ? String(b.store_id)
    : typeof b.store_id === "string" && /^\d{1,20}$/.test(b.store_id) ? b.store_id : null;
  if (!storeId) return { kind: "invalid", reason: "no_store_id" };
  const uuid = text(b.store_uuid, 36);
  const appId = typeof b.app_id === "number" && Number.isSafeInteger(b.app_id) ? String(b.app_id) : text(b.app_id, 20);
  return {
    kind: "event",
    event: {
      name: name as ZidAppEventName,
      appId,
      storeId,
      storeUuid: uuid && UUID.test(uuid) ? uuid.toLowerCase() : null,
      planName: text(b.plan_name, 200),
      planType: text(b.plan_type, 50),
      status: text(b.status, 50),
      endDate: date(b.end_date),
    },
  };
}

function text(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() !== "" && v.trim().length <= max ? v.trim() : null;
}

function date(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 40) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
