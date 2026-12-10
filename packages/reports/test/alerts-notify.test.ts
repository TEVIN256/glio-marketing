import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asServer, TestDb, user } from "@glio/db/test-harness";
import type { SqlExecutor } from "@glio/sync";
import { type AlertItem, type MailMessage, type Mailer, type WhatsAppMessage, type WhatsAppSender, notifyClientAlerts } from "../src/index.ts";

/** Daily alert emails (ADR-063): owners and managers who want them, once per alert, recent alerts only. SYNTHETIC. */

class FakeMailer implements Mailer {
  sent: MailMessage[] = [];
  constructor(private fail: boolean | string = false) {}
  async send(m: MailMessage) {
    if (this.fail === true || this.fail === m.to) throw new Error("send failed");
    this.sent.push(m);
    return { id: `msg_${this.sent.length}` };
  }
}

let db: TestDb;
let exec: SqlExecutor;
let owner: string, manager: string, analyst: string;
let ws: string, client: string, acct: string;
let rendered: AlertItem[][];
const TODAY = "2026-12-09";
const deps = (mailer: Mailer) => ({
  db: exec, mailer, from: "GLIO <reports@example.test>", replyTo: "info@example.test",
  render: (a: { workspaceId: string; workspaceName: string; items: AlertItem[] }) => {
    rendered.push(a.items);
    return { subject: "needs attention", html: "<p>x</p>", text: "x" };
  },
});
const alert = (kind: string, date: string) => exec.query(
  `insert into client_alerts (workspace_id, client_id, ad_account_id, kind, date, details) values ($1, $2, $3, $4, $5, '{"currency": "SAR"}') returning id`,
  [ws, client, acct, kind, date]);

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (t, p) => db.as({ kind: "service" }, (q) => q(t, p)), transaction: (fn) => db.as({ kind: "service" }, fn) };
  owner = await db.createUser("alert-owner@example.test");
  manager = await db.createUser("alert-manager@example.test");
  analyst = await db.createUser("alert-analyst@example.test");
  ws = (await db.as(user(owner), (q) => q("select public.create_workspace('Test Agency AN', 'agency') as id")))[0]!.id;
  await db.as(user(owner), async (q) => {
    client = (await q("insert into clients (workspace_id, name) values ($1, 'Test Client AN1') returning id", [ws]))[0]!.id;
    acct = (await asServer(q,"insert into ad_accounts (workspace_id, client_id, platform, external_id, name) values ($1, $2, 'tiktok', 'an-1', 'Test Account AN') returning id", [ws, client]))[0]!.id;
    await q("insert into memberships (workspace_id, user_id, role) values ($1, $2, 'manager'), ($1, $3, 'analyst')", [ws, manager, analyst]);
  });
});
afterAll(async () => {
  await db?.destroy();
});

describe("alert emails", () => {
  it("go to owners and managers once; old alerts aren't emailed; turning them off skips that person", async () => {
    await alert("delivery_stopped", "2026-12-08");
    await alert("spend_spike", "2026-12-01"); // a week old: not emailed
    rendered = [];
    const mailer = new FakeMailer();
    const [r] = await notifyClientAlerts(deps(mailer), { today: TODAY });
    expect(r).toMatchObject({ workspaceId: ws, items: 1, recipients: 2, sent: 2, failed: 0 });
    expect(mailer.sent.map((m) => m.to).sort()).toEqual(["alert-manager@example.test", "alert-owner@example.test"]);
    expect(rendered[0]!.map((i) => [i.kind, i.client_name, i.account_name, i.date])).toEqual([["delivery_stopped", "Test Client AN1", "Test Account AN", "2026-12-08"]]);
    expect(await notifyClientAlerts(deps(new FakeMailer()), { today: TODAY })).toEqual([]); // once

    await db.as(user(manager), (q) => q("insert into notification_settings (workspace_id, user_id, alerts_email) values ($1, $2, false)", [ws, manager]));
    await alert("sync_failing", "2026-12-09");
    const second = new FakeMailer();
    await notifyClientAlerts(deps(second), { today: TODAY });
    expect(second.sent.map((m) => m.to)).toEqual(["alert-owner@example.test"]);
    const [audit] = await exec.query("select count(*)::int as n from audit_log where action = 'alerts.notified' and workspace_id = $1", [ws]);
    expect(audit!.n).toBe(2);
  });

  it("if every email fails, the alert is retried next time", async () => {
    await alert("spend_spike", "2026-12-09");
    const [r] = await notifyClientAlerts(deps(new FakeMailer(true)), { today: TODAY });
    expect(r).toMatchObject({ sent: 0, failed: 1 });
    const ok = new FakeMailer();
    const [again] = await notifyClientAlerts(deps(ok), { today: TODAY });
    expect(again).toMatchObject({ items: 1, sent: 1 });
  });

  it("if one person's email fails, only that person gets it next time (ADR-070)", async () => {
    await db.as(user(manager), (q) => q("update notification_settings set alerts_email = true where workspace_id = $1 and user_id = $2", [ws, manager]));
    const [row] = await alert("delivery_stopped", "2026-12-09");
    const first = new FakeMailer("alert-manager@example.test");
    const [r] = await notifyClientAlerts(deps(first), { today: TODAY });
    expect(r).toMatchObject({ items: 1, recipients: 2, sent: 1, failed: 1 });
    expect(first.sent.map((m) => m.to)).toEqual(["alert-owner@example.test"]);
    const [pending] = await exec.query("select notified_at from client_alerts where id = $1", [row!.id]);
    expect(pending!.notified_at).toBeNull(); // the manager still needs it

    rendered = [];
    const retry = new FakeMailer();
    const [again] = await notifyClientAlerts(deps(retry), { today: TODAY });
    expect(again).toMatchObject({ items: 1, sent: 1, failed: 0 });
    expect(retry.sent.map((m) => m.to)).toEqual(["alert-manager@example.test"]); // not the owner again
    const [done] = await exec.query("select notified_at from client_alerts where id = $1", [row!.id]);
    expect(done!.notified_at).not.toBeNull();
    expect(await notifyClientAlerts(deps(new FakeMailer()), { today: TODAY })).toEqual([]);
    // The team can see who got it; deleting the alert deletes its deliveries.
    expect((await db.as(user(owner), (q) => q("select user_id from client_alert_deliveries where alert_id = $1", [row!.id]))).map((d) => d.user_id).sort())
      .toEqual([owner, manager].sort());
    await exec.query("delete from client_alerts where id = $1", [row!.id]);
    expect(await exec.query("select 1 from client_alert_deliveries where alert_id = $1", [row!.id])).toEqual([]);
    await db.as(user(manager), (q) => q("update notification_settings set alerts_email = false where workspace_id = $1 and user_id = $2", [ws, manager]));
  });
});

describe("store alert emails (ADR-064)", () => {
  it("name the store like an account, in the same email", async () => {
    await db.as({ kind: "service" }, async (q) => {
      const [st] = await q(
        `insert into store_connections (workspace_id, client_id, platform, external_store_id, name, currency)
         values ($1, $2, 'zid', 'an-store', 'Test Store AN', 'SAR') returning id`, [ws, client]);
      await q(
        `insert into client_alerts (workspace_id, client_id, store_connection_id, kind, date, details)
         values ($1, $2, $3, 'orders_stopped', $4, '{"prior_orders": 70}')`, [ws, client, st!.id, "2026-12-08"]);
    });
    await alert("sync_failing", "2026-12-08");
    rendered = [];
    const [r] = await notifyClientAlerts(deps(new FakeMailer()), { today: TODAY });
    expect(r).toMatchObject({ items: 2, sent: 1 });
    const items = rendered[0]!;
    expect(items.map((i) => [i.kind, i.platform, i.account_name, i.external_id, i.ad_account_id === null, i.store_connection_id === null])).toEqual([
      ["orders_stopped", "zid", "Test Store AN", "an-store", true, false],
      ["sync_failing", "tiktok", "Test Account AN", "an-1", false, true],
    ]);
  });
});

class FakeWhatsApp implements WhatsAppSender {
  sent: WhatsAppMessage[] = [];
  constructor(private fail = false) {}
  async send(m: WhatsAppMessage) {
    if (this.fail) throw Object.assign(new Error("send failed"), { code: "WHATSAPP_UNDELIVERABLE" });
    this.sent.push(m);
    return { id: `wamid_${this.sent.length}` };
  }
}

describe("alerts on WhatsApp (ADR-071)", () => {
  const withWa = (mailer: Mailer, wa: WhatsAppSender) => ({
    ...deps(mailer),
    whatsapp: { sender: wa, render: (a: { workspaceName: string; items: AlertItem[] }) => [`${a.items.length} new`, a.workspaceName] },
  });

  it("go to people who turned them on, separately from email; a failed message is retried on WhatsApp only", async () => {
    await db.as(user(owner), (q) => q(
      `insert into notification_settings (workspace_id, user_id, alerts_whatsapp, whatsapp_number) values ($1, $2, true, '+999000000002')
       on conflict (workspace_id, user_id) do update set alerts_whatsapp = true, whatsapp_number = '+999000000002'`, [ws, owner]));
    const [row] = await alert("below_break_even", "2026-12-09");
    const mail = new FakeMailer();
    const [r] = await notifyClientAlerts(withWa(mail, new FakeWhatsApp(true)), { today: TODAY });
    expect(r).toMatchObject({ items: 1, recipients: 1, sent: 1, failed: 0, whatsappSent: 0, whatsappFailed: 1, errors: ["WHATSAPP_UNDELIVERABLE"] });
    expect(mail.sent.map((m) => m.to)).toEqual(["alert-owner@example.test"]);

    const mail2 = new FakeMailer();
    const wa = new FakeWhatsApp();
    const [again] = await notifyClientAlerts(withWa(mail2, wa), { today: TODAY });
    expect(again).toMatchObject({ sent: 0, whatsappSent: 1 });
    expect(mail2.sent).toEqual([]); // the email isn't sent twice
    expect(wa.sent).toEqual([{ to: "+999000000002", params: ["1 new", "Test Agency AN"] }]);
    expect((await exec.query("select channel from client_alert_deliveries where alert_id = $1 order by channel", [row!.id])).map((d) => d.channel))
      .toEqual(["email", "whatsapp"]);
    expect(await notifyClientAlerts(withWa(new FakeMailer(), new FakeWhatsApp()), { today: TODAY })).toEqual([]);
  });

  it("one run at a time: a second run while the first holds the lock does nothing", async () => {
    const [row] = await alert("spend_spike", "2026-12-08");
    const mail = new FakeMailer();
    const inner = await exec.transaction(async (q) => {
      await q("select pg_advisory_xact_lock(hashtext('glio:notify-client-alerts'))");
      return notifyClientAlerts(withWa(mail, new FakeWhatsApp()), { today: TODAY });
    });
    expect(inner).toEqual([]);
    expect(mail.sent).toEqual([]);
    const [r] = await notifyClientAlerts(withWa(new FakeMailer(), new FakeWhatsApp()), { today: TODAY });
    expect(r).toMatchObject({ sent: 1, whatsappSent: 1 });
    await exec.query("delete from client_alerts where id = $1", [row!.id]);
  });

  it("without WhatsApp configured, a WhatsApp setting doesn't hold the alert back", async () => {
    const [row] = await alert("delivery_stopped", "2026-12-09");
    const [r] = await notifyClientAlerts(deps(new FakeMailer()), { today: TODAY });
    expect(r).toMatchObject({ sent: 1, whatsappSent: 0, whatsappFailed: 0 });
    const [done] = await exec.query("select notified_at from client_alerts where id = $1", [row!.id]);
    expect(done!.notified_at).not.toBeNull();
  });
});
