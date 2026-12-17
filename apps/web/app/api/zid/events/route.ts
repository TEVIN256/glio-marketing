import { type NextRequest, NextResponse } from "next/server";
import { parseZidEvent } from "@glio/connectors";
import { VaultSecretStore, recordZidEvent } from "@glio/sync";
import { env } from "@/lib/env";
import { describeError } from "@/lib/errors";
import { serverDb } from "@/lib/server-db";
import { ZID_WEBHOOK_HEADER, secretMatches } from "@/lib/zid-webhook";

/** Events are small JSON objects; anything bigger isn't one. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Zid App Market events (ADR-079): https://www.glioagency.org/api/zid/events, subscribed in the Partner
 * Dashboard with the header X-Glio-Webhook-Secret (Zid refuses a secret in the URL). Answers:
 *   401 wrong or missing secret · 400 not an event GLIO knows (Zid doesn't retry a 4xx) ·
 *   200 recorded or deliberately ignored · 500 the database failed (Zid retries after 1, 5, 15, 60 min).
 * Recording is safe to repeat. Only the event name and store id are logged (never the merchant's email or phone).
 */
export async function POST(request: NextRequest) {
  if (!secretMatches(request.headers.get(ZID_WEBHOOK_HEADER), env.zidWebhookSecret())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return NextResponse.json({ error: "too_large" }, { status: 400 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "not_json" }, { status: 400 });
  }
  const parsed = parseZidEvent(body);
  if (parsed.kind === "invalid") {
    console.error(JSON.stringify({ event: "zid_event_invalid", reason: parsed.reason }));
    return NextResponse.json({ error: parsed.reason }, { status: 400 });
  }
  if (parsed.kind === "ignored") {
    console.info(JSON.stringify({ event: "zid_event_ignored", name: parsed.name }));
    return NextResponse.json({ ok: true, ignored: parsed.name });
  }
  try {
    const db = serverDb();
    const r = await recordZidEvent({ db, secrets: new VaultSecretStore(db) }, parsed.event);
    console.info(JSON.stringify({ event: "zid_event", name: parsed.event.name, store: parsed.event.storeId, dropped: r.droppedConnections }));
    return NextResponse.json({ ok: true });
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "zid_event_failed", name: parsed.event.name, store: parsed.event.storeId, code: d.code, error: d.message }));
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
}
