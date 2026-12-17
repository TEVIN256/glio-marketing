import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestDb, anon, service, superuser, user, type Query } from "./harness.ts";

/**
 * M1 GATE: a user from workspace A cannot read or change workspace B's data,
 * a client_viewer sees only their own client, platform credentials are
 * server-only, and the audit log is append-only.
 */

let db: TestDb;

// Two independent agencies, plus a client-viewer inside agency A.
let alice: string; // owner of agency A
let bob: string; // owner of agency B
let carol: string; // client_viewer of client A1 only
let wsA: string;
let wsB: string;
let clientA1: string;
let clientA2: string;
let clientB1: string;

/** First row of a query; fails the test loudly if there is none. */
const one = async (q: Query, sql: string, params?: unknown[]) => {
  const row = (await q(sql, params))[0];
  if (!row) throw new Error(`expected a row from: ${sql}`);
  return row;
};

beforeAll(async () => {
  db = await TestDb.create();
  alice = await db.createUser("owner-a@example.test");
  bob = await db.createUser("owner-b@example.test");
  carol = await db.createUser("viewer-a1@example.test");

  wsA = (await db.as(user(alice), (q) => one(q, "select public.create_workspace('Test Agency A', 'agency') as id"))).id;
  wsB = (await db.as(user(bob), (q) => one(q, "select public.create_workspace('Test Agency B', 'agency') as id"))).id;

  await db.as(user(alice), async (q) => {
    clientA1 = (await one(q, "insert into clients (workspace_id, name) values ($1, 'Test Client A1') returning id", [wsA])).id;
    clientA2 = (await one(q, "insert into clients (workspace_id, name) values ($1, 'Test Client A2') returning id", [wsA])).id;
    await q("insert into memberships (workspace_id, user_id, role, client_id) values ($1, $2, 'client_viewer', $3)", [wsA, carol, clientA1]);
    await q("insert into approval_requests (workspace_id, client_id, kind, requested_by) values ($1, $2, 'campaign.launch', $3)", [wsA, clientA1, alice]);
    for (const cid of [clientA1, clientA2]) {
      await q("insert into report_schedules (workspace_id, client_id, frequency, recipients) values ($1, $2, 'weekly', '{reports-a@example.test}')", [wsA, cid]);
      await q("insert into client_guardrails (workspace_id, client_id, max_daily_budget_minor) values ($1, $2, 50000)", [wsA, cid]);
      await q("insert into client_economics (workspace_id, client_id, gross_margin_pct) values ($1, $2, 40)", [wsA, cid]);
      await q("insert into suggestion_settings (workspace_id, client_id) values ($1, $2)", [wsA, cid]);
      await q("insert into client_alert_settings (workspace_id, client_id) values ($1, $2)", [wsA, cid]);
      await q("insert into client_onboarding (workspace_id, client_id, template) values ($1, $2, 'zid')", [wsA, cid]);
      await q("insert into onboarding_items (workspace_id, client_id, item_key) values ($1, $2, 'ga4')", [wsA, cid]);
    }
    await q("insert into notification_settings (workspace_id, user_id, approvals_email) values ($1, $2, true)", [wsA, alice]);
    await q("insert into invitations (workspace_id, email, role, token_hash, invited_by) values ($1, 'seed-a@example.test', 'analyst', repeat('1', 64), $2)", [wsA, alice]);
  });

  await db.as(user(bob), async (q) => {
    clientB1 = (await one(q, "insert into clients (workspace_id, name) values ($1, 'Test Client B1') returning id", [wsB])).id;
    await q("insert into approval_requests (workspace_id, client_id, kind, requested_by) values ($1, $2, 'campaign.launch', $3)", [wsB, clientB1, bob]);
    await q("insert into client_economics (workspace_id, client_id, gross_margin_pct) values ($1, $2, 35)", [wsB, clientB1]);
    await q("insert into report_schedules (workspace_id, client_id, frequency, recipients) values ($1, $2, 'weekly', '{reports-b@example.test}')", [wsB, clientB1]);
    await q("insert into client_guardrails (workspace_id, client_id) values ($1, $2)", [wsB, clientB1]);
    await q("insert into suggestion_settings (workspace_id, client_id, enabled) values ($1, $2, false)", [wsB, clientB1]);
    await q("insert into client_alert_settings (workspace_id, client_id, orders_min_prior) values ($1, $2, 50)", [wsB, clientB1]);
    await q("insert into client_onboarding (workspace_id, client_id, template) values ($1, $2, 'custom')", [wsB, clientB1]);
    await q("insert into onboarding_items (workspace_id, client_id, item_key, status) values ($1, $2, 'gtm', 'blocked')", [wsB, clientB1]);
    await q("insert into notification_settings (workspace_id, user_id, approvals_email) values ($1, $2, false)", [wsB, bob]);
    await q("insert into invitations (workspace_id, email, role, token_hash, invited_by) values ($1, 'seed-b@example.test', 'manager', repeat('2', 64), $2)", [wsB, bob]);
  });
  // Ad accounts are created by the server only (ADR-076).
  await db.as(superuser, async (q) => {
    // Workspaces paid for through Zid (ADR-079): one seed row per workspace.
    await q("insert into workspace_billing (workspace_id, source, zid_store_id) values ($1, 'zid', 'seed-store-a'), ($2, 'zid', 'seed-store-b')", [wsA, wsB]);
    for (const [ws, cid, ext] of [[wsA, clientA1, "tt-a1"], [wsA, clientA2, "tt-a2"], [wsB, clientB1, "tt-b1"]]) {
      await q("insert into ad_accounts (workspace_id, client_id, platform, external_id) values ($1, $2, 'tiktok', $3)", [ws, cid, ext]);
    }
  }, true);

  // Credentials, sync runs, raw payloads and metrics are written by the server only.
  await db.as(service, async (q) => {
    const accounts = await q("select id, workspace_id, client_id from ad_accounts");
    for (const a of accounts) {
      await q("insert into ad_account_credentials (ad_account_id, workspace_id, secret_ref) values ($1, $2, $3)", [
        a.id, a.workspace_id, `secret://test/${a.id}`,
      ]);
      const run = await one(q,
        `insert into sync_runs (workspace_id, client_id, ad_account_id, platform, kind, date_from, date_to, status)
         values ($1, $2, $3, 'tiktok', 'manual', '2026-01-01', '2026-01-01', 'succeeded') returning id`,
        [a.workspace_id, a.client_id, a.id]);
      const raw = await one(q,
        `insert into raw_platform_payloads (workspace_id, client_id, ad_account_id, platform, endpoint, request_params, payload, payload_sha256, first_sync_run_id)
         values ($1, $2, $3, 'tiktok', '/test/', '{}', '{"test": true}', repeat('a', 64), $4) returning id`,
        [a.workspace_id, a.client_id, a.id, run.id]);
      await q(
        `insert into metric_daily (workspace_id, client_id, ad_account_id, platform, level, entity_id, date, currency, spend_minor, raw_payload_id, sync_run_id)
         values ($1, $2, $3, 'tiktok', 'campaign', 'test-campaign', '2026-01-01', 'SAR', 100, $4, $5)`,
        [a.workspace_id, a.client_id, a.id, raw.id, run.id]);
      const alertRow = await one(q,
        `insert into client_alerts (workspace_id, client_id, ad_account_id, kind, date, details)
         values ($1, $2, $3, 'delivery_stopped', '2026-01-02', '{"currency": "SAR"}') returning id`,
        [a.workspace_id, a.client_id, a.id]);
      await q( // who it was emailed to (ADR-070)
        "insert into client_alert_deliveries (workspace_id, alert_id, user_id) values ($1, $2, $3)",
        [a.workspace_id, alertRow.id, a.workspace_id === wsA ? alice : bob]);
      await q(
        `insert into metric_intraday (workspace_id, client_id, ad_account_id, platform, entity_id, day, grain, hour, currency, spend_minor, raw_payload_id, sync_run_id)
         values ($1, $2, $3, 'tiktok', 'test-campaign', '2026-01-02', 'hour', 9, 'SAR', 10, $4, $5)`,
        [a.workspace_id, a.client_id, a.id, raw.id, run.id]);
      await q(
        `insert into reconciliation_checks (check_id, workspace_id, client_id, ad_account_id, platform, sync_run_id, date_from, date_to,
                                            metric, unit, currency, ours, theirs, drift_ppm, threshold_ppm, status, platform_payload_id)
         values (gen_random_uuid(), $1, $2, $3, 'tiktok', $4, '2026-01-01', '2026-01-01', 'spend', 'minor_units', 'SAR', 100, 100, 0, 5000, 'ok', $5)`,
        [a.workspace_id, a.client_id, a.id, run.id, raw.id]);
      const comm = await one(q,
        `insert into ai_commentary (workspace_id, client_id, input, input_sha256, prompt_version, system_prompt_sha256, source, text_ar, text_en, attempts)
         values ($1, $2, '{}', repeat('b', 64), 'test', repeat('c', 64), 'template', 'نص', 'text', '[]') returning id`,
        [a.workspace_id, a.client_id]);
      const snap = await one(q,
        `insert into report_snapshots (workspace_id, client_id, date_from, date_to, report, report_sha256, commentary_id, created_by_label)
         values ($1, $2, '2026-01-01', '2026-01-01', '{}', repeat('d', 64), $3, 'test') returning id`,
        [a.workspace_id, a.client_id, comm.id]);
      await q(
        `insert into report_shares (workspace_id, client_id, snapshot_id, token_hash, created_by_label)
         values ($1, $2, $3::uuid, encode(sha256(convert_to($3::text, 'UTF8')), 'hex'), 'test')`,
        [a.workspace_id, a.client_id, snap.id]);
      await q(
        `insert into report_deliveries (workspace_id, client_id, snapshot_id, period_from, period_to, recipient, trigger, status, provider_message_id)
         values ($1, $2, $3, '2026-01-01', '2026-01-01', 'reports@example.test', 'schedule', 'sent', 'test-message')`,
        [a.workspace_id, a.client_id, snap.id]);
      await q(
        `insert into report_unsubscribes (workspace_id, client_id, email) values ($1, $2, 'stopped@example.test')`,
        [a.workspace_id, a.client_id]);
      await q(
        `insert into pending_ad_connections (workspace_id, client_id, user_id, platform, secret_ref, accounts)
         values ($1, $2, (select user_id from memberships where workspace_id = $1 and role = 'owner' limit 1), 'tiktok',
                 'vault:glio/tiktok/seed', '[]')`,
        [a.workspace_id, a.client_id]);
      const store = await one(q,
        `insert into store_connections (workspace_id, client_id, platform, external_store_id, name, currency, timezone)
         values ($1, $2, 'zid', $3, 'Test Store', 'SAR', 'Asia/Riyadh') returning id`,
        [a.workspace_id, a.client_id, `test-store-${a.id}`]);
      await q("insert into store_credentials (connection_id, workspace_id, secret_ref) values ($1, $2, 'vault:glio/zid/seed')", [store.id, a.workspace_id]);
      const sp = await one(q,
        `insert into store_payloads (workspace_id, client_id, connection_id, platform, endpoint, request_params, payload, payload_sha256)
         values ($1, $2, $3, 'zid', '/test/', '{}', '{"orders": []}', repeat('e', 64)) returning id`,
        [a.workspace_id, a.client_id, store.id]);
      await q(
        `insert into store_sales_daily (workspace_id, client_id, connection_id, platform, date, currency, orders, gross_sales_minor,
                                        cancelled_orders, refunded_orders, refunded_minor, partially_refunded_orders, net_sales_minor, raw_payload_id)
         values ($1, $2, $3, 'zid', '2026-01-01', 'SAR', 2, 20000, 0, 0, 0, 0, 20000, $4)`,
        [a.workspace_id, a.client_id, store.id, sp.id]);
      await q( // a store alert too (ADR-064): same RLS as ad-account alerts
        `insert into client_alerts (workspace_id, client_id, store_connection_id, kind, date, details)
         values ($1, $2, $3, 'orders_stopped', '2026-01-02', '{"prior_orders": 70}')`,
        [a.workspace_id, a.client_id, store.id]);
    }
  });
});

afterAll(async () => {
  await db?.destroy();
});

describe("cross-workspace isolation (M1 gate)", () => {
  it("every table in public has row-level security enabled", async () => {
    const rows = await db.as(superuser, (q) =>
      q(`select c.relname, c.relrowsecurity from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind = 'r'`),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
  });

  it("user A sees zero rows of workspace B in EVERY table that has workspace_id", async () => {
    // Discovered dynamically, so tables added in later migrations are covered
    // automatically.
    const tables = await db.as(superuser, (q) =>
      q(`select table_name from information_schema.columns
         where table_schema = 'public' and column_name = 'workspace_id'`),
    );
    expect(tables.length).toBeGreaterThanOrEqual(20); // tables + the reconciliation_latest view
    for (const { table_name } of tables) {
      // Sanity: workspace B really has rows here, otherwise the check proves nothing.
      const total = await db.as(superuser, (q) => one(q, `select count(*)::int as n from public.${table_name} where workspace_id = $1`, [wsB]));
      const seen = await db.as(user(alice), async (q) => {
        try {
          return (await one(q, `select count(*)::int as n from public.${table_name} where workspace_id = $1`, [wsB])).n;
        } catch (e: any) {
          if (e.code === "42501") return 0; // no privilege at all is also "cannot read"
          throw e;
        }
      });
      expect({ table: table_name, seen }).toEqual({ table: table_name, seen: 0 });
      expect(total.n, `seed data missing for ${table_name}`).toBeGreaterThan(0);
    }
  });

  it("user A only sees their own workspace, clients and ad accounts", async () => {
    await db.as(user(alice), async (q) => {
      expect((await q("select id from workspaces")).map((r) => r.id)).toEqual([wsA]);
      expect((await q("select id from clients order by name")).map((r) => r.id)).toEqual([clientA1, clientA2]);
      expect((await q("select distinct workspace_id from ad_accounts")).map((r) => r.workspace_id)).toEqual([wsA]);
    });
  });

  it("user A cannot create, change or delete anything in workspace B", async () => {
    await expect(
      db.as(user(alice), (q) => q("insert into clients (workspace_id, name) values ($1, 'Intruder')", [wsB])),
    ).rejects.toThrow(/row-level security/);

    await expect(
      db.as(user(alice), (q) =>
        q("insert into ad_accounts (workspace_id, client_id, platform, external_id) values ($1, $2, 'tiktok', 'x')", [wsB, clientB1]),
      ),
    ).rejects.toThrow(/permission denied/); // users never write ad accounts directly (ADR-076)

    const updated = await db.as(user(alice), (q) => q("update clients set name = 'Hacked' where id = $1 returning id", [clientB1]));
    expect(updated).toEqual([]);
    await expect(db.as(user(alice), (q) => q("delete from ad_accounts where workspace_id = $1 returning id", [wsB]))).rejects.toThrow(/permission denied/);

    const name = await db.as(superuser, (q) => one(q, "select name from clients where id = $1", [clientB1]));
    expect(name.name).toBe("Test Client B1");
  });

  it("user A cannot join workspace B or point their own rows at B's clients", async () => {
    await expect(
      db.as(user(alice), (q) => q("insert into memberships (workspace_id, user_id, role) values ($1, $2, 'owner')", [wsB, alice])),
    ).rejects.toThrow(/row-level security/);

    // Composite foreign key: an A ad account can never reference a B client (not even from the server).
    await expect(
      db.as(superuser, (q) =>
        q("insert into ad_accounts (workspace_id, client_id, platform, external_id) values ($1, $2, 'tiktok', 'y')", [wsA, clientB1]),
      ),
    ).rejects.toThrow(/foreign key/);
  });
});

describe("client_viewer", () => {
  it("sees only their own client and its ad accounts", async () => {
    await db.as(user(carol), async (q) => {
      expect((await q("select id from clients")).map((r) => r.id)).toEqual([clientA1]);
      const accounts = await q("select client_id from ad_accounts");
      expect(accounts.map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select client_id from approval_requests")).map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select distinct client_id from metric_daily")).map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select distinct client_id from raw_platform_payloads")).map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select distinct client_id from reconciliation_latest")).map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select distinct client_id from report_snapshots")).map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select distinct client_id from ai_commentary")).map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select client_id from report_schedules")).map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select distinct client_id from report_deliveries")).map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select distinct client_id from report_shares")).map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select client_id from report_unsubscribes")).map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select distinct client_id from metric_intraday")).map((r) => r.client_id)).toEqual([clientA1]);
      // The onboarding checklist is GLIO-internal: a client viewer sees none of it, not even their own client's (ADR-049).
      expect(await q("select client_id from client_onboarding")).toEqual([]);
      expect(await q("select client_id from onboarding_items")).toEqual([]);
      // Daily alerts are for the GLIO team too (ADR-063).
      expect(await q("select client_id from client_alerts")).toEqual([]);
      expect(await q("select alert_id from client_alert_deliveries")).toEqual([]);
    });
  });

  it("cannot read the audit log, the team list, or create clients", async () => {
    await db.as(user(carol), async (q) => {
      expect(await q("select id from audit_log")).toEqual([]);
      expect((await q("select user_id from memberships")).map((r) => r.user_id)).toEqual([carol]);
    });
    await expect(
      db.as(user(carol), (q) => q("insert into clients (workspace_id, name) values ($1, 'Nope')", [wsA])),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("roles and credentials", () => {
  it("an owner cannot change their own role", async () => {
    const rows = await db.as(user(alice), (q) =>
      q("update memberships set role = 'analyst' where user_id = $1 returning user_id", [alice]),
    );
    expect(rows).toEqual([]);
  });

  it("platform credentials are invisible to every signed-in user, even the owner", async () => {
    await expect(db.as(user(alice), (q) => q("select * from ad_account_credentials"))).rejects.toThrow(/permission denied/);
    await expect(db.as(user(alice), (q) => q("select * from store_credentials"))).rejects.toThrow(/permission denied/);
    const row = await db.as(service, (q) => one(q, "select count(*)::int as n from ad_account_credentials"));
    expect(row.n).toBe(3); // one per seeded ad account
  });

  it("the anonymous role can read nothing", async () => {
    for (const t of ["workspaces", "clients", "memberships", "ad_accounts", "approval_requests", "audit_log",
                     "sync_runs", "raw_platform_payloads", "metric_daily", "reconciliation_checks", "reconciliation_latest",
                     "ai_commentary", "report_snapshots"]) {
      await expect(db.as(anon, (q) => q(`select * from public.${t}`))).rejects.toThrow(/permission denied/);
    }
  });

  it("only signed-in users can create a workspace", async () => {
    await expect(db.as(anon, (q) => q("select public.create_workspace('X', 'agency')"))).rejects.toThrow(/permission denied/);
  });

  it("a business workspace gets its own client record automatically", async () => {
    const dana = await db.createUser("owner-shop@example.test");
    const ws = await db.as(user(dana), (q) => one(q, "select public.create_workspace('Test Shop', 'business') as id"));
    const clients = await db.as(user(dana), (q) => q("select workspace_id, name from clients"));
    expect(clients).toEqual([{ workspace_id: ws.id, name: "Test Shop" }]);
  });
});

describe("audit log is append-only", () => {
  it("records workspace creation", async () => {
    const rows = await db.as(user(alice), (q) => q("select action from audit_log where workspace_id = $1", [wsA]));
    expect(rows.map((r) => r.action)).toContain("workspace.created");
  });

  it("blocks UPDATE, DELETE and TRUNCATE, even for the server and the database superuser", async () => {
    // The server role isn't even granted these; the superuser is, and is
    // still stopped by the trigger.
    for (const [actor, reason] of [[service, /permission denied|append-only/], [superuser, /append-only/]] as const) {
      await expect(db.as(actor, (q) => q("update audit_log set action = 'tampered'"))).rejects.toThrow(reason);
      await expect(db.as(actor, (q) => q("delete from audit_log"))).rejects.toThrow(reason);
      await expect(db.as(actor, (q) => q("truncate audit_log"))).rejects.toThrow(reason);
    }
  });

  it("the server can append to the audit log", async () => {
    await db.as(service, (q) =>
      q("insert into audit_log (workspace_id, actor_kind, actor_label, action) values ($1, 'agent', 'test-agent', 'test.event')", [wsA]),
    );
  });

  it("users cannot write entries in someone else's name or another workspace", async () => {
    await expect(
      db.as(user(alice), (q) =>
        q("insert into audit_log (workspace_id, actor_kind, actor_user_id, action) values ($1, 'user', $2, 'fake')", [wsA, bob]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      db.as(user(alice), (q) =>
        q("insert into audit_log (workspace_id, actor_kind, actor_user_id, action) values ($1, 'user', $2, 'fake')", [wsB, alice]),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("emailed reports (migration 0006)", () => {
  it("a client_viewer can read the schedule but not change it; owners can", async () => {
    await expect(db.as(user(carol), (q) =>
      q("update report_schedules set recipients = '{x@example.test}' where client_id = $1 returning client_id", [clientA1]),
    )).resolves.toEqual([]);
    const [row] = await db.as(user(alice), (q) =>
      q("update report_schedules set frequency = 'monthly' where client_id = $1 returning frequency", [clientA1]));
    expect(row!.frequency).toBe("monthly");
  });

  it("rejects recipients that aren't email addresses, and more than 20", async () => {
    await expect(db.as(user(alice), (q) =>
      q("update report_schedules set recipients = '{not-an-email}' where client_id = $1", [clientA1]),
    )).rejects.toThrow(/check constraint/);
    const many = Array.from({ length: 21 }, (_, i) => `r${i}@example.test`);
    await expect(db.as(user(alice), (q) =>
      q("update report_schedules set recipients = $2 where client_id = $1", [clientA1, many]),
    )).rejects.toThrow(/check constraint/);
  });

  it("users cannot write the delivery log; the server cannot change it", async () => {
    await expect(db.as(user(alice), (q) =>
      q(`insert into report_deliveries (workspace_id, client_id, period_from, period_to, recipient, trigger, status)
         values ($1, $2, '2026-01-01', '2026-01-01', 'a@example.test', 'manual', 'failed')`, [wsA, clientA1]),
    )).rejects.toThrow(/permission denied/);
    await expect(db.as(service, (q) => q("update report_deliveries set status = 'failed'"))).rejects.toThrow();
    await expect(db.as(service, (q) => q("delete from report_deliveries"))).rejects.toThrow();
  });

  it("a scheduled report is logged as sent at most once per client, period and recipient", async () => {
    await expect(db.as(service, async (q) => {
      const [d] = await q("select workspace_id, client_id, snapshot_id from report_deliveries where client_id = $1 limit 1", [clientA1]);
      await q(
        `insert into report_deliveries (workspace_id, client_id, snapshot_id, period_from, period_to, recipient, trigger, status, provider_message_id)
         values ($1, $2, $3, '2026-01-01', '2026-01-01', 'reports@example.test', 'schedule', 'sent', 'dup')`,
        [d!.workspace_id, d!.client_id, d!.snapshot_id]);
    })).rejects.toThrow(/duplicate key/);
  });
});

describe("approvals (migration 0007)", () => {
  const propose = (q: (t: string, p?: unknown[]) => Promise<Record<string, any>[]>, by: string, extra = "") =>
    q(`insert into approval_requests (workspace_id, client_id, kind, requested_by, ad_account_id, target_type, target_id, payload${extra ? ", " + extra.split("=")[0] : ""})
       select $1, $2, 'campaign.budget', $3, a.id, 'campaign', 'cmp-1', '{"budget_minor": "20000"}'${extra ? ", " + extra.split("=")[1] : ""}
       from ad_accounts a where a.client_id = $2 returning id`, [wsA, clientA1, by]);

  it("users propose only as themselves, pending, without execution fields", async () => {
    const [row] = await db.as(user(alice), (q) => propose(q, alice));
    expect(row!.id).toBeTruthy();
    await expect(db.as(user(alice), (q) => propose(q, alice, "before_state='{}'"))).rejects.toThrow(/row-level security/);
    await expect(db.as(user(carol), (q) => propose(q, carol))).rejects.toThrow(/row-level security/);
  });

  it("nobody updates requests directly; decisions go through decide_approval (owners/managers, audited)", async () => {
    const [row] = await db.as(user(alice), (q) => propose(q, alice));
    await expect(db.as(user(alice), (q) => q("update approval_requests set status = 'executed' where id = $1", [row!.id]))).rejects.toThrow(/permission denied/);
    await expect(db.as(user(carol), (q) => q("select public.decide_approval($1, true)", [row!.id]))).rejects.toThrow(/only owners and managers/);
    await expect(db.as(user(bob), (q) => q("select public.decide_approval($1, true)", [row!.id]))).rejects.toThrow(/not found/);
    const [d] = await db.as(user(alice), (q) => q("select public.decide_approval($1, true, 'ok') as r", [row!.id]));
    expect(d!.r).toBe("approved");
    await expect(db.as(user(alice), (q) => q("select public.decide_approval($1, false)", [row!.id]))).rejects.toThrow(/is approved/);
    const audit = await db.as(superuser, (q) => q("select action from audit_log where entity_id = $1", [String(row!.id)]));
    expect(audit.map((a) => a.action)).toEqual(["approval.approved"]);
  });

  it("an expired request can't be approved", async () => {
    const [row] = await db.as(user(alice), (q) => propose(q, alice, "expires_at=now() - interval '1 hour'"));
    const [d] = await db.as(user(alice), (q) => q("select public.decide_approval($1, true) as r", [row!.id]));
    expect(d!.r).toBe("expired");
  });

  it("budget changes need a positive whole number of minor units", async () => {
    await expect(db.as(user(alice), (q) => q(
      `insert into approval_requests (workspace_id, client_id, kind, requested_by, ad_account_id, target_type, target_id, payload)
       select $1, $2, 'campaign.budget', $3, a.id, 'campaign', 'cmp-1', '{"budget_minor": "-5"}' from ad_accounts a where a.client_id = $2`,
      [wsA, clientA1, alice]))).rejects.toThrow(/check constraint/);
  });

  it("guardrails: everyone on the client reads them, only owners change them", async () => {
    expect(await db.as(user(carol), (q) => q("select max_daily_budget_minor::text as m from client_guardrails"))).toEqual([{ m: "50000" }]);
    expect(await db.as(user(carol), (q) => q("update client_guardrails set max_budget_increase_pct = 999 returning client_id"))).toEqual([]);
  });
});

describe("notifications (migration 0008)", () => {
  it("each person sees and edits only their own settings", async () => {
    expect(await db.as(user(carol), (q) => q("select user_id from notification_settings"))).toEqual([]);
    await expect(db.as(user(carol), (q) => q(
      "insert into notification_settings (workspace_id, user_id) values ($1, $2)", [wsA, alice]))).rejects.toThrow(/row-level security/);
    await db.as(user(carol), (q) => q("insert into notification_settings (workspace_id, user_id, approvals_email) values ($1, $2, false)", [wsA, carol]));
    expect(await db.as(user(carol), (q) => q("select approvals_email from notification_settings"))).toEqual([{ approvals_email: false }]);
    await expect(db.as(user(bob), (q) => q(
      "insert into notification_settings (workspace_id, user_id) values ($1, $2)", [wsA, bob]))).rejects.toThrow(/row-level security/);
  });

  it("users can't mark a request as already notified", async () => {
    await expect(db.as(user(alice), (q) => q(
      `insert into approval_requests (workspace_id, client_id, kind, requested_by, ad_account_id, target_type, target_id, notified_at)
       select $1, $2, 'campaign.pause', $3, a.id, 'campaign', 'cmp-n', now() from ad_accounts a where a.client_id = $2`,
      [wsA, clientA1, alice]))).rejects.toThrow(/row-level security/);
  });
});

describe("invitations (migration 0009)", () => {
  const H = (c: string) => c.repeat(64);
  let invitee: string;
  let stranger: string;

  beforeAll(async () => {
    invitee = await db.createUser("invitee@example.test");
    stranger = await db.createUser("stranger@example.test");
  });

  it("only owners invite (as themselves) and see invites; analysts and viewers can't", async () => {
    await db.as(user(alice), (q) => q(
      "insert into invitations (workspace_id, email, role, token_hash, invited_by) values ($1, 'invitee@example.test', 'manager', $2, $3)",
      [wsA, H("a"), alice]));
    await expect(db.as(user(alice), (q) => q(
      "insert into invitations (workspace_id, email, role, token_hash, invited_by) values ($1, 'x@example.test', 'manager', $2, $3)",
      [wsA, H("b"), bob]))).rejects.toThrow(/row-level security/);
    await expect(db.as(user(carol), (q) => q(
      "insert into invitations (workspace_id, email, role, token_hash, invited_by) values ($1, 'y@example.test', 'analyst', $2, $3)",
      [wsA, H("c"), carol]))).rejects.toThrow(/row-level security/);
    expect(await db.as(user(carol), (q) => q("select id from invitations"))).toEqual([]);
  });

  it("owners can only revoke an invite, not change it", async () => {
    await expect(db.as(user(alice), (q) => q("update invitations set role = 'manager' where email = 'seed-a@example.test'")))
      .rejects.toThrow(/permission denied/);
  });

  it("the preview hides the invited email from a different account", async () => {
    const [p] = await db.as(user(stranger), (q) => q("select * from public.invitation_preview($1)", [H("a")]));
    expect(p).toMatchObject({ workspace_name: "Test Agency A", role: "manager", status: "wrong_account", invited_email: "i***@example.test" });
    const [mine] = await db.as(user(invitee), (q) => q("select * from public.invitation_preview($1)", [H("a")]));
    expect(mine).toMatchObject({ status: "open", invited_email: "invitee@example.test" });
  });

  it("only the invited email can accept; accepting adds the membership once and is audited", async () => {
    await expect(db.as(user(stranger), (q) => q("select public.accept_invitation($1)", [H("a")]))).rejects.toThrow(/different email/);
    const [r] = await db.as(user(invitee), (q) => q("select public.accept_invitation($1) as ws", [H("a")]));
    expect(r!.ws).toBe(wsA);
    expect(await db.as(user(invitee), (q) => q("select role from memberships where user_id = $1", [invitee]))).toEqual([{ role: "manager" }]);
    await expect(db.as(user(invitee), (q) => q("select public.accept_invitation($1)", [H("a")]))).rejects.toThrow(/no longer valid/);
    const audit = await db.as(superuser, (q) => q("select action from audit_log where action = 'member.joined' and actor_user_id = $1", [invitee]));
    expect(audit).toHaveLength(1);
  });

  it("revoked and expired invites can't be accepted", async () => {
    await db.as(user(alice), (q) => q(
      "insert into invitations (workspace_id, email, role, client_id, token_hash, invited_by) values ($1, 'stranger@example.test', 'client_viewer', $2, $3, $4)",
      [wsA, clientA1, H("d"), alice]));
    await db.as(user(alice), (q) => q("update invitations set revoked_at = now() where token_hash = $1", [H("d")]));
    await expect(db.as(user(stranger), (q) => q("select public.accept_invitation($1)", [H("d")]))).rejects.toThrow(/no longer valid/);
    await db.as(user(alice), (q) => q(
      "insert into invitations (workspace_id, email, role, token_hash, invited_by, expires_at) values ($1, 'stranger@example.test', 'analyst', $2, $3, now() - interval '1 day')",
      [wsA, H("e"), alice]));
    await expect(db.as(user(stranger), (q) => q("select public.accept_invitation($1)", [H("e")]))).rejects.toThrow(/no longer valid/);
    expect(await db.as(user(stranger), (q) => q("select workspace_id from memberships"))).toEqual([]);
  });

  it("signed-out visitors can't use the functions at all", async () => {
    await expect(db.as(anon, (q) => q("select public.accept_invitation($1)", [H("a")]))).rejects.toThrow(/permission denied/);
  });
});

describe("store sales (Zid)", () => {
  it("users read their own clients' store sales but cannot write them; the payload archive is immutable", async () => {
    await db.as(user(carol), async (q) => {
      expect((await q("select distinct client_id from store_sales_daily")).map((r) => r.client_id)).toEqual([clientA1]);
      expect((await q("select distinct client_id from store_connections")).map((r) => r.client_id)).toEqual([clientA1]);
    });
    await expect(db.as(user(alice), (q) => q("update store_sales_daily set orders = 99 where client_id = $1", [clientA1])))
      .rejects.toThrow(/permission denied/);
    await expect(db.as(service, (q) => q("update store_payloads set payload = '{}'"))).rejects.toThrow(/permission denied/);
    await expect(db.as(superuser, (q) => q("update store_payloads set payload = '{}'"))).rejects.toThrow(/immutable/);
    await expect(db.as(service, (q) => q("delete from store_payloads"))).rejects.toThrow(/immutable/);
  });

  it("deleting a store connection removes its sales, payloads and credential reference", async () => {
    await db.as(service, async (q) => {
      const [c] = await q("select id from store_connections where client_id = $1", [clientA2]);
      await q("delete from store_connections where id = $1", [c!.id]);
      for (const t of ["store_sales_daily", "store_payloads", "store_credentials"]) {
        const [n] = await q(`select count(*)::int as n from ${t} where connection_id = $1`, [c!.id]);
        expect({ t, n: n!.n }).toEqual({ t, n: 0 });
      }
      const [al] = await q("select count(*)::int as n from client_alerts where store_connection_id = $1", [c!.id]);
      expect(al!.n).toBe(0);
    });
  });
});


describe("two-step sign-in (migration 0027, ADR-058)", () => {
  let dana: string; // manager in workspace A, two-step on
  let erin: string; // analyst in workspace A, set-up started but never confirmed
  const H = (c: string) => c.repeat(64);

  beforeAll(async () => {
    dana = await db.createUser("dana@example.test");
    erin = await db.createUser("erin@example.test");
    await db.as(superuser, async (q) => {
      await q("insert into memberships (workspace_id, user_id, role) values ($1, $2, 'manager'), ($1, $3, 'analyst')", [wsA, dana, erin]);
      await q("insert into auth.mfa_factors (user_id, status) values ($1, 'verified'), ($2, 'unverified')", [dana, erin]);
    });
  });

  it("every table with row-level security carries the restrictive two-step policy", async () => {
    const missing = await db.as(superuser, (q) => q(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity
         and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                           and p.policyname = 'two_step_required' and p.permissive = 'RESTRICTIVE' and p.cmd = 'ALL'
                           and 'authenticated' = any (p.roles))`));
    expect(missing.map((r) => r.relname)).toEqual([]);
  });

  it("every function signed-in users can call that bypasses row-level security checks the second step, or is harmless", async () => {
    const rows = await db.as(superuser, (q) => q(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute')
         and p.prosrc not like '%session_mfa_ok()%' order by 1`));
    // Read-only helpers whose answers are about the caller (used inside policies, which carry the check),
    // the invitation preview (needs the secret link), creating a new, empty workspace, and the names of the
    // caller's own workspaces that require two-step sign-in of them.
    expect(rows.map((r) => r.proname)).toEqual(
      ["can_see_client", "create_workspace", "has_ws_role", "invitation_preview", "is_member", "session_mfa_ok",
        "two_step_requiring_workspaces", "ws_role"]);
  });

  it("with two-step on, a session without the code reads and writes nothing", async () => {
    const tables = await db.as(superuser, (q) => q(
      "select table_name from information_schema.columns where table_schema = 'public' and column_name = 'workspace_id'"));
    for (const { table_name } of tables) {
      const seen = await db.as({ kind: "user", id: dana, aal: "aal1" }, async (q) => {
        try {
          return (await one(q, `select count(*)::int as n from public.${table_name}`)).n;
        } catch (e: any) {
          if (e.code === "42501") return 0;
          throw e;
        }
      });
      expect({ table: table_name, seen }).toEqual({ table: table_name, seen: 0 });
    }
    await expect(db.as({ kind: "user", id: dana, aal: "aal1" }, (q) => q(
      "insert into clients (workspace_id, name) values ($1, 'Test Client X')", [wsA]))).rejects.toThrow(/row-level security/);
  });

  it("after the code the same person works normally; a set-up never confirmed changes nothing", async () => {
    const aal2 = { kind: "user" as const, id: dana, aal: "aal2" as const };
    expect((await db.as(aal2, (q) => q("select id from clients where workspace_id = $1", [wsA]))).length).toBeGreaterThan(0);
    expect((await db.as({ kind: "user", id: erin, aal: "aal1" }, (q) => q("select id from clients where workspace_id = $1", [wsA]))).length)
      .toBeGreaterThan(0);
    expect(await db.as({ kind: "user", id: erin }, (q) => q("select public.session_mfa_ok() as ok"))).toEqual([{ ok: true }]);
  });

  it("approving a change and accepting an invitation need the code too", async () => {
    const [req] = await db.as(user(alice), (q) => q(
      `insert into approval_requests (workspace_id, client_id, kind, requested_by, ad_account_id, target_type, target_id, payload)
       select $1, $2, 'campaign.budget', $3, a.id, 'campaign', 'cmp-2fa', '{"budget_minor": "20000"}'
       from ad_accounts a where a.client_id = $2 returning id`, [wsA, clientA1, alice]));
    await expect(db.as({ kind: "user", id: dana, aal: "aal1" }, (q) => q("select public.decide_approval($1, true)", [req!.id])))
      .rejects.toThrow(/two-step sign-in required/);
    const [d] = await db.as({ kind: "user", id: dana, aal: "aal2" }, (q) => q("select public.decide_approval($1, false) as r", [req!.id]));
    expect(d!.r).toBe("rejected");

    const newcomer = await db.createUser("newcomer@example.test");
    await db.as(superuser, (q) => q("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [newcomer]));
    await db.as(user(alice), (q) => q(
      "insert into invitations (workspace_id, email, role, token_hash, invited_by) values ($1, 'newcomer@example.test', 'analyst', $2, $3)",
      [wsA, H("f"), alice]));
    await expect(db.as({ kind: "user", id: newcomer, aal: "aal1" }, (q) => q("select public.accept_invitation($1)", [H("f")])))
      .rejects.toThrow(/two-step sign-in required/);
    const [r] = await db.as({ kind: "user", id: newcomer, aal: "aal2" }, (q) => q("select public.accept_invitation($1) as ws", [H("f")]));
    expect(r!.ws).toBe(wsA);
  });
});

describe("workspaces that require two-step sign-in (migration 0028, ADR-059)", () => {
  let olga: string; // owner, two-step on
  let max: string; // manager, no two-step
  let ana: string; // analyst, no two-step
  let ws: string;
  const as = (id: string, aal?: "aal1" | "aal2") => ({ kind: "user" as const, id, ...(aal ? { aal } : {}) });

  beforeAll(async () => {
    olga = await db.createUser("olga@example.test");
    max = await db.createUser("max@example.test");
    ana = await db.createUser("ana@example.test");
    ws = (await db.as(user(olga), (q) => one(q, "select public.create_workspace('Test Agency 2FA', 'agency') as id"))).id;
    await db.as(superuser, async (q) => {
      await q("insert into memberships (workspace_id, user_id, role) values ($1, $2, 'manager'), ($1, $3, 'analyst')", [ws, max, ana]);
      await q("insert into clients (workspace_id, name) values ($1, 'Test Client 2FA')", [ws]);
      await q("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [olga]);
    });
  });

  const clientsSeen = (id: string, aal?: "aal1" | "aal2") =>
    db.as(as(id, aal), async (q) => (await q("select id from clients where workspace_id = $1", [ws])).length);

  it("only an owner who signed in with a code can change it, and it is audited; the column can't be updated directly", async () => {
    await expect(db.as(as(olga, "aal1"), (q) => q("select public.set_workspace_two_step($1, true)", [ws]))).rejects.toThrow(/two-step/);
    await expect(db.as(as(max, "aal2"), (q) => q("select public.set_workspace_two_step($1, true)", [ws]))).rejects.toThrow(/only owners/);
    await expect(db.as(as(olga, "aal2"), (q) => q("update workspaces set require_two_step = true where id = $1", [ws])))
      .rejects.toThrow(/permission denied/);
    await db.as(as(olga, "aal2"), (q) => q("update workspaces set name = 'Test Agency 2FA' where id = $1", [ws])); // other columns as before
    await db.as(as(olga, "aal2"), (q) => q("select public.set_workspace_two_step($1, true)", [ws]));
    await db.as(as(olga, "aal2"), (q) => q("select public.set_workspace_two_step($1, true)", [ws])); // no change, no entry
    const audit = await db.as(superuser, (q) => q("select action from audit_log where workspace_id = $1 and action like 'workspace.two_step%'", [ws]));
    expect(audit.map((a) => a.action)).toEqual(["workspace.two_step_required"]);
  });

  it("owners and managers without a code see nothing there, not even their own role; analysts are unaffected", async () => {
    expect(await clientsSeen(max, "aal1")).toBe(0);
    expect(await db.as(as(max, "aal1"), (q) => q("select role from memberships where user_id = $1", [max]))).toEqual([]);
    expect(await db.as(as(max, "aal1"), (q) => q("select id from workspaces where id = $1", [ws]))).toEqual([]);
    await expect(db.as(as(max, "aal1"), (q) => q("insert into clients (workspace_id, name) values ($1, 'Test Client X')", [ws])))
      .rejects.toThrow(/row-level security/);
    expect(await clientsSeen(ana, "aal1")).toBe(1);
    expect(await clientsSeen(max, "aal2")).toBe(1); // after setting it up and entering a code
    expect(await clientsSeen(olga, "aal2")).toBe(1);
  });

  it("tells owners and managers which of their workspaces require it", async () => {
    expect(await db.as(as(max, "aal1"), (q) => q("select * from public.two_step_requiring_workspaces() as name"))).toEqual([{ name: "Test Agency 2FA" }]);
    expect(await db.as(as(ana, "aal1"), (q) => q("select * from public.two_step_requiring_workspaces() as name"))).toEqual([]);
    await expect(db.as(anon, (q) => q("select * from public.two_step_requiring_workspaces()"))).rejects.toThrow(/permission denied/);
  });

  it("turning it off gives access back", async () => {
    await db.as(as(olga, "aal2"), (q) => q("select public.set_workspace_two_step($1, false)", [ws]));
    expect(await clientsSeen(max, "aal1")).toBe(1);
    expect(await db.as(as(max, "aal1"), (q) => q("select * from public.two_step_requiring_workspaces()"))).toEqual([]);
  });
});

describe("daily alerts (0029, ADR-063; stores 0030, ADR-064)", () => {
  it("the team reads its own workspace's alerts; nobody but the server writes them", async () => {
    await db.as(user(alice), async (q) => {
      expect((await q("select client_id from client_alerts where ad_account_id is not null")).map((r) => r.client_id).sort()).toEqual([clientA1, clientA2].sort());
      // A2's store was disconnected above, which deleted its alert.
      expect((await q("select client_id from client_alerts where store_connection_id is not null")).map((r) => r.client_id)).toEqual([clientA1]);
    });
    for (const sql of [
      "insert into client_alerts (workspace_id, client_id, ad_account_id, kind, date) select workspace_id, client_id, ad_account_id, 'spend_spike', '2026-01-03' from client_alerts limit 1",
      "update client_alerts set notified_at = now()",
      "delete from client_alerts",
      "insert into client_alert_deliveries (workspace_id, alert_id, user_id) select workspace_id, id, auth.uid() from client_alerts limit 1",
      "delete from client_alert_deliveries",
    ]) {
      await expect(db.as(user(alice), (q) => q(sql))).rejects.toThrow(/permission denied/);
    }
    // Per-client alert settings (0033, ADR-067): the team reads them, owners/managers change them; client viewers can't see them.
    await db.as(user(alice), async (q) => {
      await q("update client_alert_settings set spike_factor_pct = 300, disabled_kinds = '{spend_spike}' where client_id = $1", [clientA1]);
      expect((await q("select spike_factor_pct, disabled_kinds from client_alert_settings where client_id = $1", [clientA1]))[0])
        .toEqual({ spike_factor_pct: 300, disabled_kinds: ["spend_spike"] });
    });
    expect(await db.as(user(carol), (q) => q("select client_id from client_alert_settings"))).toEqual([]);
    expect(await db.as(user(bob), (q) => q("select client_id from client_alert_settings where workspace_id = $1", [wsA]))).toEqual([]);
    await expect(db.as(user(alice), (q) => q("update client_alert_settings set disabled_kinds = '{not_a_kind}' where client_id = $1", [clientA1])))
      .rejects.toThrow(/check constraint/);
    await expect(db.as(user(alice), (q) => q("update client_alert_settings set break_even_days = 8 where client_id = $1", [clientA1])))
      .rejects.toThrow(/check constraint/);
    // The email switch is each person's own, default on.
    await db.as(user(alice), async (q) => {
      expect((await q("select alerts_email from notification_settings")).map((r) => r.alerts_email)).toEqual([true]);
      await q("update notification_settings set alerts_email = false where user_id = $1", [alice]);
      expect((await q("select alerts_email from notification_settings")).map((r) => r.alerts_email)).toEqual([false]);
    });
    // WhatsApp (0036, ADR-071): own number, international format, required while on; the test-message clock is the server's.
    await db.as(user(alice), (q) => q("update notification_settings set alerts_whatsapp = true, whatsapp_number = '+999000000001' where user_id = $1", [alice]));
    await expect(db.as(user(alice), (q) => q("update notification_settings set whatsapp_number = '0500000001' where user_id = $1", [alice])))
      .rejects.toThrow(/check constraint/);
    await expect(db.as(user(alice), (q) => q("update notification_settings set whatsapp_number = null where user_id = $1", [alice])))
      .rejects.toThrow(/check constraint/);
    await expect(db.as(user(alice), (q) => q("update notification_settings set whatsapp_test_at = null where user_id = $1", [alice])))
      .rejects.toThrow(/permission denied/);
    await db.as(service, (q) => q("update notification_settings set whatsapp_test_at = now() where user_id = $1", [alice]));
    // Saving from the app is an upsert that sets every column it sends, the keys included.
    await db.as(user(alice), (q) => q(
      `insert into notification_settings (workspace_id, user_id, approvals_email, alerts_whatsapp, whatsapp_number) values ($1, $2, true, false, null)
       on conflict (workspace_id, user_id) do update set workspace_id = excluded.workspace_id, user_id = excluded.user_id,
         approvals_email = excluded.approvals_email, alerts_whatsapp = excluded.alerts_whatsapp, whatsapp_number = excluded.whatsapp_number`, [wsA, alice]));
    expect(await db.as(user(bob), (q) => q("select whatsapp_number from notification_settings where user_id = $1", [alice]))).toEqual([]);
    // Leaving the owner/manager role clears the number there; leaving the workspace deletes the settings (0037, ADR-072).
    const ws3 = (await db.as(user(alice), (q) => q("select public.create_workspace('Test Agency WA', 'agency') as id")))[0]!.id as string;
    const frank = await db.createUser("frank@example.test");
    await db.as(user(alice), (q) => q("insert into memberships (workspace_id, user_id, role) values ($1, $2, 'manager')", [ws3, frank]));
    await db.as(user(frank), (q) => q(
      "insert into notification_settings (workspace_id, user_id, alerts_whatsapp, whatsapp_number) values ($1, $2, true, '+999000000004')", [ws3, frank]));
    await db.as(user(alice), (q) => q("update memberships set role = 'analyst' where workspace_id = $1 and user_id = $2", [ws3, frank]));
    expect(await db.as(superuser, (q) => q("select alerts_whatsapp, whatsapp_number from notification_settings where workspace_id = $1 and user_id = $2", [ws3, frank])))
      .toEqual([{ alerts_whatsapp: false, whatsapp_number: null }]);
    await db.as(user(alice), (q) => q("delete from memberships where workspace_id = $1 and user_id = $2", [ws3, frank]));
    expect(await db.as(superuser, (q) => q("select 1 from notification_settings where workspace_id = $1 and user_id = $2", [ws3, frank]))).toEqual([]);
  });
});

describe("security hardening (migration 0039, ADR-076)", () => {
  const no = false; // run, then roll back

  it("is invite-only: a new person can't create a workspace; an existing owner still can", async () => {
    await db.as(superuser, (q) => q("update platform_config set open_signup = false"));
    try {
      const newcomer = await db.createUser("signup-0039@example.test");
      await expect(db.as(user(newcomer), (q) => q("select public.create_workspace('Test Agency New', 'agency')"), no)).rejects.toThrow(/invite-only/);
      await db.as(user(alice), (q) => q("select public.create_workspace('Test Agency A2', 'agency')"), no);
      await expect(db.as(user(alice), (q) => q("select * from platform_config"), no)).rejects.toThrow(/permission denied/);
    } finally {
      await db.as(superuser, (q) => q("update platform_config set open_signup = true"));
    }
  });

  it("the audit log takes only the app's own entries, as yourself, dated now, of a sane size", async () => {
    const ins = (actor: string, action: string, extra = "") => db.as(user(actor), (q) => q(
      `insert into audit_log (workspace_id, actor_kind, actor_user_id, action${extra ? ", created_at" : ""}) values ($1, 'user', $2, $3${extra ? ", $4" : ""})`,
      extra ? [wsA, actor, action, extra] : [wsA, actor, action]), no);
    await ins(carol, "client.viewed");
    await expect(ins(carol, "approval.approved")).rejects.toThrow(/row-level security/);
    await expect(ins(carol, "member.invited")).rejects.toThrow(/row-level security/);
    await ins(alice, "member.invited");
    await expect(ins(alice, "client.deleted")).rejects.toThrow(/row-level security/);
    await expect(ins(alice, "client.viewed", "2026-01-01T00:00:00Z")).rejects.toThrow(/row-level security/);
    await expect(db.as(user(alice), (q) => q(
      "insert into audit_log (workspace_id, actor_kind, actor_user_id, action, metadata) values ($1, 'user', $2, 'client.viewed', jsonb_build_object('x', repeat(md5(random()::text), 1000)))",
      [wsA, alice]), no)).rejects.toThrow(/row-level security/);
  });

  it("no direct deletes of clients or workspaces, no direct ad account writes; a client can only be renamed", async () => {
    await expect(db.as(user(alice), (q) => q("delete from clients where id = $1", [clientA2]), no)).rejects.toThrow(/permission denied/);
    await expect(db.as(user(alice), (q) => q("delete from workspaces where id = $1", [wsA]), no)).rejects.toThrow(/permission denied/);
    await expect(db.as(user(alice), (q) => q("update ad_accounts set external_id = 'other' where workspace_id = $1", [wsA]), no)).rejects.toThrow(/permission denied/);
    await expect(db.as(user(alice), (q) => q("update clients set workspace_id = $2 where id = $1", [clientA2, wsB]), no)).rejects.toThrow(/permission denied/);
    expect(await db.as(user(alice), (q) => q("update clients set name = 'Test Client A2b' where id = $1 returning id", [clientA2]), no)).toHaveLength(1);
  });

  it("owners can't add, demote or remove another owner directly, or move a seat to someone else", async () => {
    const coOwner = await db.createUser("co-owner-a@example.test");
    const stranger = await db.createUser("stranger-a@example.test");
    await db.as(superuser, (q) => q("insert into memberships (workspace_id, user_id, role) values ($1, $2, 'owner')", [wsA, coOwner]));
    try {
      expect(await db.as(user(alice), (q) => q("update memberships set role = 'analyst' where workspace_id = $1 and user_id = $2 returning 1", [wsA, coOwner]), no)).toEqual([]);
      expect(await db.as(user(alice), (q) => q("delete from memberships where workspace_id = $1 and user_id = $2 returning 1", [wsA, coOwner]), no)).toEqual([]);
      await expect(db.as(user(alice), (q) => q("insert into memberships (workspace_id, user_id, role) values ($1, $2, 'owner')", [wsA, stranger]), no))
        .rejects.toThrow(/row-level security/);
      await expect(db.as(user(alice), (q) => q("update memberships set role = 'owner' where workspace_id = $1 and user_id = $2", [wsA, carol]), no))
        .rejects.toThrow(/row-level security/);
      await expect(db.as(user(alice), (q) => q("update memberships set user_id = $3 where workspace_id = $1 and user_id = $2", [wsA, carol, stranger]), no))
        .rejects.toThrow(/permission denied/);
    } finally {
      await db.as(superuser, (q) => q("delete from memberships where workspace_id = $1 and user_id = $2", [wsA, coOwner]));
    }
  });

  it("the WhatsApp test limit can't be reset by deleting and re-adding your settings", async () => {
    await expect(db.as(user(alice), (q) => q("delete from notification_settings where user_id = $1", [alice]), no)).rejects.toThrow(/permission denied/);
    const dave = await db.createUser("dave-ns@example.test");
    await db.as(superuser, (q) => q("insert into memberships (workspace_id, user_id, role) values ($1, $2, 'manager')", [wsB, dave]));
    await expect(db.as(user(dave), (q) => q(
      "insert into notification_settings (workspace_id, user_id, whatsapp_test_at) values ($1, $2, null)", [wsB, dave]), no)).rejects.toThrow(/permission denied/);
    // The app's own save (an upsert of the allowed columns) still works, new row or existing.
    const save = `insert into notification_settings (workspace_id, user_id, approvals_email, alerts_email, alerts_whatsapp, whatsapp_number, updated_at)
      values ($1, $2, true, false, false, null, now())
      on conflict (workspace_id, user_id) do update set approvals_email = excluded.approvals_email, alerts_email = excluded.alerts_email,
        alerts_whatsapp = excluded.alerts_whatsapp, whatsapp_number = excluded.whatsapp_number, updated_at = excluded.updated_at`;
    await db.as(user(dave), (q) => q(save, [wsB, dave]), no);
    await db.as(user(alice), (q) => q(save, [wsA, alice]), no);
    await db.as(superuser, (q) => q("delete from memberships where workspace_id = $1 and user_id = $2", [wsB, dave]));
  });

  it("share links and invitations can be revoked but never revived", async () => {
    await db.as(user(alice), async (q) => {
      const [inv] = await q("update invitations set revoked_at = now() where workspace_id = $1 and email = 'seed-a@example.test' returning id", [wsA]);
      expect(inv).toBeDefined();
      expect(await q("update invitations set revoked_at = null where id = $1 returning id", [inv!.id])).toEqual([]);
    }, no);
    await expect(db.as(user(alice), (q) => q("update invitations set revoked_at = null where workspace_id = $1", [wsA]), no))
      .rejects.toThrow(/row-level security/);
  });

  it("a user's approval request must expire within 7 days, be dated now and carry no decision", async () => {
    const ins = (extra: string) => db.as(user(alice), (q) => q(
      `insert into approval_requests (workspace_id, client_id, kind, requested_by${extra ? ", " + extra.split("=")[0] : ""})
       values ($1, $2, 'campaign.launch', $3${extra ? ", " + extra.split("=")[1] : ""})`, [wsA, clientA1, alice]), no);
    await ins("");
    await expect(ins("expires_at=null")).rejects.toThrow(/row-level security/);
    await expect(ins("expires_at=now() + interval '30 days'")).rejects.toThrow(/row-level security/);
    await expect(ins("created_at=now() - interval '30 days'")).rejects.toThrow(/row-level security/);
    await expect(ins("decision_note='approved by the owner'")).rejects.toThrow(/row-level security/);
  });

  it("'changed by' is the signed-in person, whatever the request says", async () => {
    const [r] = await db.as(user(alice), (q) => q(
      "update report_schedules set recipients = '{reports-a2@example.test}', updated_by = $2 where client_id = $1 returning updated_by", [clientA1, bob]), no);
    expect(r!.updated_by).toBe(alice);
    const [o] = await db.as(user(alice), (q) => q("update client_onboarding set started_by = $2 where client_id = $1 returning started_by", [clientA1, bob]), no);
    expect(o!.started_by).not.toBe(bob);
  });

  it("only a confirmed email can accept an invitation", async () => {
    const unconfirmed = await db.createUser("unconfirmed-invitee@example.test");
    await db.as(superuser, (q) => q("update auth.users set email_confirmed_at = null where id = $1", [unconfirmed]));
    const hash = "0".repeat(60) + "0039";
    await db.as(user(alice), (q) => q(
      "insert into invitations (workspace_id, email, role, token_hash, invited_by) values ($1, 'unconfirmed-invitee@example.test', 'analyst', $2, $3)", [wsA, hash, alice]));
    await expect(db.as(user(unconfirmed), (q) => q("select public.accept_invitation($1)", [hash]), no)).rejects.toThrow(/different email/);
    await db.as(superuser, (q) => q("update auth.users set email_confirmed_at = now() where id = $1", [unconfirmed]));
    await db.as(user(unconfirmed), (q) => q("select public.accept_invitation($1)", [hash]), no);
  });
});

describe("Zid App Market (migration 0040, ADR-079)", () => {
  const no = false; // run, then roll back

  it("installs and plan state are server only; billing is readable by members and written by nobody else", async () => {
    await db.as(service, async (q) => {
      await q("insert into zid_market_stores (store_id, installed, last_event) values ('test-0040', true, 'app.market.application.install')");
      await q(`insert into zid_pending_installs (token_hash, store_id, secret_ref) values (repeat('a', 64), 'test-0040', 'vault:glio/zid/test-0040')`);
    }, no);
    for (const t of ["zid_market_stores", "zid_pending_installs"]) {
      await expect(db.as(user(alice), (q) => q(`select * from ${t}`), no)).rejects.toThrow(/permission denied/);
    }
    expect((await db.as(user(alice), (q) => q("select workspace_id, zid_store_id from workspace_billing"))).map((r) => r.zid_store_id))
      .toEqual(["seed-store-a"]);
    expect((await db.as(user(carol), (q) => q("select zid_store_id from workspace_billing"))).map((r) => r.zid_store_id))
      .toEqual(["seed-store-a"]);
    await expect(db.as(user(alice), (q) => q("delete from workspace_billing where workspace_id = $1", [wsA]), no)).rejects.toThrow(/permission denied/);
    await expect(db.as(user(alice), (q) => q("update workspace_billing set zid_store_id = 'x' where workspace_id = $1", [wsA]), no))
      .rejects.toThrow(/permission denied/);
    await expect(db.as(user(alice), (q) => q(
      "insert into workspace_billing (workspace_id, source, zid_store_id) values (public.create_workspace('Test Agency Z', 'agency'), 'zid', 'x')"), no))
      .rejects.toThrow(/permission denied/);
  });

  it("existing Zid credentials are marked as the private app's; the key and secret reference are checked", async () => {
    const rows = await db.as(superuser, (q) => q(
      "select distinct c.zid_app from store_credentials c join store_connections s on s.id = c.connection_id where s.platform = 'zid'"));
    expect(rows.map((r) => r.zid_app)).toEqual([null]); // seeded after the migration ran: nothing to mark
    await expect(db.as(service, (q) => q(
      "insert into zid_pending_installs (token_hash, store_id, secret_ref) values ('short', 's', 'vault:glio/zid/x')"), no)).rejects.toThrow(/check/);
    await expect(db.as(service, (q) => q(
      "insert into zid_pending_installs (token_hash, store_id, secret_ref) values (repeat('b', 64), 's', 'vault:glio/tiktok/x')"), no)).rejects.toThrow(/check/);
  });
});
