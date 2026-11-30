import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestDb, user } from "@glio/db/test-harness";
import {
  InMemorySecretStore, type SqlExecutor, confirmPendingConnection, connectAdAccounts, createPendingConnection, newSecretRef,
} from "@glio/sync";
import { type ExpiringConnection, type MailMessage, type Mailer, notifyExpiringConnections } from "../src/index.ts";

/**
 * Token expiry (ADR-047): the expiry is stored with the connection (also through the account picker),
 * owners and managers are emailed once when it is 7 days away, and a reconnect starts over.
 */

class FakeMailer implements Mailer {
  sent: MailMessage[] = [];
  async send(m: MailMessage) {
    this.sent.push(m);
    return { id: `msg_${this.sent.length}` };
  }
}

let db: TestDb;
let exec: SqlExecutor;
let owner: string, manager: string, analyst: string;
let ws: string, client: string;
const vault = new InMemorySecretStore();
let rendered: ExpiringConnection[][];
const deps = (mailer: Mailer) => ({
  db: exec, mailer, from: "GLIO <reports@example.test>", replyTo: "info@example.test",
  render: (a: { workspaceId: string; workspaceName: string; items: ExpiringConnection[] }) => {
    rendered.push(a.items);
    return { subject: "reconnect", html: "<p>x</p>", text: "x" };
  },
});
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const connect = (externalId: string, tokenExpiresAt: string | null, token = `test-meta-token-${externalId}`) =>
  connectAdAccounts({ db: exec, secrets: vault }, {
    workspaceId: ws, clientId: client, userId: owner, platform: "meta", accessToken: token, secretRef: newSecretRef("meta"),
    accounts: [{ externalId, name: `Test Meta ${externalId}`, currency: "SAR", timezone: "Asia/Riyadh" }], tokenExpiresAt,
  });
const expiry = async (externalId: string) => (await exec.query(
  `select c.expires_at, c.expiry_notified_at from ad_account_credentials c join ad_accounts a on a.id = c.ad_account_id where a.external_id = $1`,
  [externalId]))[0]!;

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (t, p) => db.as({ kind: "service" }, (q) => q(t, p)), transaction: (fn) => db.as({ kind: "service" }, fn) };
  owner = await db.createUser("owner-x@example.test");
  manager = await db.createUser("manager-x@example.test");
  analyst = await db.createUser("analyst-x@example.test");
  ws = (await db.as(user(owner), (q) => q("select public.create_workspace('Test Agency X', 'agency') as id")))[0]!.id;
  await db.as(user(owner), async (q) => {
    client = (await q("insert into clients (workspace_id, name) values ($1, 'Test Client X1') returning id", [ws]))[0]!.id;
    await q("insert into memberships (workspace_id, user_id, role) values ($1, $2, 'manager'), ($1, $3, 'analyst')", [ws, manager, analyst]);
  });
});
afterAll(async () => {
  await db?.destroy();
});

describe("token expiry reminders", () => {
  it("stores the expiry, emails owners and managers once when it is within 7 days, and a reconnect starts over", async () => {
    await connect("200000000000001", inDays(5));
    await connect("200000000000002", inDays(40)); // not yet
    await connect("200000000000003", null); // no time-based expiry
    expect((await expiry("200000000000001")).expires_at).not.toBeNull();
    expect((await expiry("200000000000003")).expires_at).toBeNull();

    rendered = [];
    const mailer = new FakeMailer();
    const [r] = await notifyExpiringConnections(deps(mailer));
    expect(r).toMatchObject({ workspaceId: ws, items: 1, recipients: 2, sent: 2, failed: 0 });
    expect(mailer.sent.map((m) => m.to).sort()).toEqual(["manager-x@example.test", "owner-x@example.test"]);
    expect(rendered[0]!.map((i) => i.external_id)).toEqual(["200000000000001"]);
    expect((await expiry("200000000000001")).expiry_notified_at).not.toBeNull();

    expect(await notifyExpiringConnections(deps(new FakeMailer()))).toEqual([]); // once per token

    await connect("200000000000001", inDays(3), "test-meta-token-renewed"); // reconnected with a new token
    expect((await expiry("200000000000001")).expiry_notified_at).toBeNull();
    const again = new FakeMailer();
    await notifyExpiringConnections(deps(again));
    expect(again.sent).toHaveLength(2);

    const [audit] = await exec.query("select count(*)::int as n from audit_log where action = 'connection.expiry_notified' and workspace_id = $1", [ws]);
    expect(audit!.n).toBe(2);
  });

  it("the account picker carries the expiry to the connection", async () => {
    const id = await createPendingConnection({ db: exec, secrets: vault }, {
      workspaceId: ws, clientId: client, userId: owner, platform: "meta", accessToken: "test-meta-picker-token", tokenExpiresAt: inDays(50),
      accounts: [
        { externalId: "200000000000004", name: "Test Meta 4", currency: "SAR", timezone: "Asia/Riyadh" },
        { externalId: "200000000000005", name: "Test Meta 5", currency: "SAR", timezone: "Asia/Riyadh" },
      ],
    });
    await confirmPendingConnection({ db: exec, secrets: vault }, { id, userId: owner, externalIds: ["200000000000004"] });
    const row = await expiry("200000000000004");
    expect(Math.abs(new Date(row.expires_at).getTime() - Date.parse(inDays(50)))).toBeLessThan(60_000);
  });
});
