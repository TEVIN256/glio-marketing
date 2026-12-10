import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asServer, TestDb, service, superuser, user } from "@glio/db/test-harness";
import { type FetchLike, TikTokConnector } from "@glio/connectors";
import { InMemorySecretStore, type SqlExecutor, reconcile, runSync } from "@glio/sync";
import { PAGE_1, PAGE_2, tiktokAccountTotals } from "../../connectors/test/fixtures/tiktok-report.ts";
import { type CommentaryModel, type Figure, type ReportModel, allowedNumbers, comparisonPeriodOf, createReportSnapshot, extractNumbers } from "../src/index.ts";

/**
 * M5 GATE: every number stated in a generated (Arabic and English) report is
 * verifiable against the stored report_snapshot, and every figure traces to
 * the raw platform payloads it came from.
 */

let db: TestDb;
let exec: SqlExecutor;
let owner: string;
let wsId: string;
let clientId: string;
let accountId: string;
const secrets = new InMemorySecretStore();
const PERIOD = { dateFrom: "2026-01-01", dateTo: "2026-01-03" };

const fetch: FetchLike = async (url) => {
  const p = new URL(url).searchParams;
  const body = p.get("data_level") === "AUCTION_ADVERTISER"
    ? tiktokAccountTotals({ spend: "337.89", impressions: "30600", clicks: "635", conversion: "29" })
    : Number(p.get("page")) === 1 ? PAGE_1 : PAGE_2;
  return { status: 200, json: async () => ({ ...(structuredClone(body) as object), request_id: randomUUID() }) };
};

/** A model that writes from the figures it is given, like a well-behaved LLM. */
const honestModel: CommentaryModel = {
  name: "test-honest",
  async generate({ user: input }) {
    const figs = JSON.parse(input).figures as Array<{ id: string; display_en?: string; display_ar?: string }>;
    const d = (id: string) => figs.find((f) => f.id === id)!;
    return {
      ar: `خلال الفترة بلغ إنفاق تيك توك ${d("tiktok.spend").display_ar} مع ${d("tiktok.impressions").display_ar} ظهور و${d("tiktok.clicks").display_ar} نقرة، وبلغت نسبة النقر ${d("tiktok.ctr").display_ar}.`,
      en: `TikTok spend was ${d("tiktok.spend").display_en} with ${d("tiktok.impressions").display_en} impressions and ${d("tiktok.clicks").display_en} clicks; CTR was ${d("tiktok.ctr").display_en}.`,
    };
  },
};
/** A model that invents numbers every time. */
const inventingModel: CommentaryModel = {
  name: "test-inventing",
  async generate() {
    return { ar: "ارتفع الإنفاق بنسبة 18٪ مقارنة بالأسبوع الماضي.", en: "Spend rose 18% versus last week, to roughly SAR 340." };
  },
};

beforeAll(async () => {
  db = await TestDb.create();
  exec = { query: (t, p) => db.as(service, (q) => q(t, p)), transaction: (fn) => db.as(service, fn) };
  owner = await db.createUser("report-owner@example.test");
  wsId = (await db.as(user(owner), async (q) => (await q("select public.create_workspace('Test Agency Reports', 'agency') as id"))[0]!)).id;
  await db.as(user(owner), async (q) => {
    clientId = (await q("insert into clients (workspace_id, name) values ($1, 'Test Client P1') returning id", [wsId]))[0]!.id;
    accountId = (await asServer(q,
      "insert into ad_accounts (workspace_id, client_id, platform, external_id, currency) values ($1, $2, 'tiktok', 'test-advertiser-1', 'SAR') returning id",
      [wsId, clientId],
    ))[0]!.id;
  });
  await secrets.put("secret://test/report", "test-token-report");
  await exec.query("insert into ad_account_credentials (ad_account_id, workspace_id, secret_ref) values ($1, $2, 'secret://test/report')", [accountId, wsId]);
  const deps = { db: exec, connector: new TikTokConnector({ fetch }), secrets, retry: { sleep: async () => {} } };
  const sync = await runSync(deps, { adAccountId: accountId, kind: "manual", ...PERIOD });
  expect(sync.status).toBe("succeeded");
  expect((await reconcile({ ...deps, log: () => {} }, { syncRunId: sync.syncRunId })).status).toBe("ok");
});

afterAll(async () => {
  await db?.destroy();
});

/**
 * Independent verifier: reads ONLY what was stored, and checks
 *  (1) every number in the stored Arabic and English commentary appears in
 *      the stored snapshot's figure displays (or the period dates);
 *  (2) every base figure equals the sum of the matching rows inside the raw
 *      payloads it cites, parsed straight from the stored JSON;
 *  (3) derived figures are consistent with the stored base figures.
 */
async function verifySnapshot(snapshotId: string) {
  const [s] = await exec.query(
    `select s.report, s.report_sha256, c.text_ar, c.text_en
     from report_snapshots s join ai_commentary c on c.id = s.commentary_id where s.id = $1`,
    [snapshotId],
  );
  const report = s!.report as ReportModel;
  // Channel figures, plus (ADR-054) the top campaigns and store figures stored with the report.
  const quotable = [...report.figures, ...(report.campaigns?.top ?? []).flatMap((c) => c.figures), ...(report.store?.figures ?? [])];
  const allowed = allowedNumbers(quotable.flatMap((f) => (f.display ? [f.display.en, f.display.ar] : [])), report.period);
  const unverifiable = [...extractNumbers(s!.text_ar), ...extractNumbers(s!.text_en)].filter((n) => !allowed.has(n));
  expect(unverifiable, "numbers in the commentary not found in the snapshot").toEqual([]);

  const byId = new Map(report.figures.map((f) => [f.id, f] as [string, Figure]));
  for (const f of report.figures.filter((x) => x.status === "value" && ["spend", "impressions", "clicks", "conversions"].includes(x.metric))) {
    const raws = await exec.query("select payload from raw_platform_payloads where id = any($1::bigint[])", [f.rawPayloadIds]);
    expect(raws.length, `${f.id}: cited raw payloads missing`).toBe(f.rawPayloadIds.length);
    let total = 0n;
    for (const r of raws) {
      for (const item of r.payload.data.list) {
        const day = String(item.dimensions.stat_time_day).slice(0, 10);
        if (day < report.period.from || day > report.period.to) continue;
        const m = item.metrics;
        if (f.metric === "spend") total += BigInt(String(m.spend).replace(".", ""));
        if (f.metric === "impressions") total += BigInt(m.impressions);
        if (f.metric === "clicks") total += BigInt(m.clicks);
        if (f.metric === "conversions") total += BigInt(m.conversion);
      }
    }
    const v = f.value!;
    const stored = v.kind === "money" ? v.minor : v.kind === "count" || v.kind === "decimal" ? v.value : "";
    expect({ id: f.id, value: stored }).toEqual({ id: f.id, value: total.toString() });
  }
  const ctr = byId.get("tiktok.ctr")!;
  if (ctr.status === "value" && ctr.value!.kind === "ratio") {
    expect(ctr.value!.numerator).toBe((byId.get("tiktok.clicks")!.value as { value: string }).value);
    expect(ctr.value!.denominator).toBe((byId.get("tiktok.impressions")!.value as { value: string }).value);
  }
  return report;
}

describe("M5 gate", () => {
  it("an AI-written Arabic + English report: every stated number is verifiable against the snapshot and the raw payloads", async () => {
    const r = await createReportSnapshot({ db: exec, model: honestModel }, { clientId, ...PERIOD, createdBy: owner });
    expect(r.commentary.source).toBe("llm");
    const report = await verifySnapshot(r.snapshotId);
    expect(report.figures.find((f) => f.id === "tiktok.spend")!.display).toEqual({ en: "SAR 337.89", ar: "337.89 ر.س" });
    expect(report.channels).toEqual([{ scope: "tiktok", currency: "SAR", reconciliation: "ok" }]);
  });

  it("a model that invents numbers never reaches the client: rejected twice, template used, attempts logged", async () => {
    const r = await createReportSnapshot({ db: exec, model: inventingModel }, { clientId, ...PERIOD, createdBy: owner });
    expect(r.commentary.source).toBe("template");
    await verifySnapshot(r.snapshotId);
    const [c] = await exec.query("select source, model, attempts from ai_commentary where id = $1", [r.commentaryId]);
    expect(c!.source).toBe("template");
    expect(c!.model).toBe("test-inventing");
    expect(c!.attempts.map((a: any) => [a.kind, a.ok])).toEqual([["llm", false], ["llm_strict", false], ["template", true]]);
    expect(c!.attempts[0].violations).toContain("en: number not in input: 18");
  });

  it("Arabic-Indic digits work end to end", async () => {
    const r = await createReportSnapshot({ db: exec, model: honestModel }, { clientId, ...PERIOD, createdBy: owner, digits: "arab" });
    expect(r.commentary.ar).toContain("٣٣٧٫٨٩ ر.س");
    await verifySnapshot(r.snapshotId);
  });

  it("stores the exact model input with its hash, the prompt version and the report hash", async () => {
    const r = await createReportSnapshot({ db: exec, model: honestModel }, { clientId, ...PERIOD, createdByLabel: "scheduler" });
    const [row] = await exec.query(
      `select c.input, c.input_sha256, c.prompt_version, c.system_prompt_sha256, s.report_sha256, s.created_by_label
       from report_snapshots s join ai_commentary c on c.id = s.commentary_id where s.id = $1`,
      [r.snapshotId],
    );
    expect(row).toMatchObject({ input_sha256: r.commentary.inputSha256, prompt_version: "commentary-v2", report_sha256: r.reportSha256, created_by_label: "scheduler" });
    expect(row!.input).toEqual(r.commentary.input);
    expect(row!.system_prompt_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a reviewer can go from any figure to the raw payload it came from (as a signed-in user)", async () => {
    const [snap] = await db.as(user(owner), (q) => q("select report from report_snapshots order by created_at limit 1"));
    const spend = (snap!.report as ReportModel).figures.find((f) => f.id === "tiktok.spend")!;
    const raws = await db.as(user(owner), (q) => q("select id, endpoint from raw_platform_payloads where id = any($1::bigint[])", [spend.rawPayloadIds]));
    expect(raws.length).toBe(spend.rawPayloadIds.length);
  });
});

describe("report periods", () => {
  it("refuses a period that ends today or later (Riyadh): reports cover finished days only", async () => {
    const { todayIn } = await import("@glio/core");
    await expect(createReportSnapshot({ db: exec, model: honestModel }, { clientId, dateFrom: "2026-01-01", dateTo: todayIn("Asia/Riyadh"), createdByLabel: "scheduler" }))
      .rejects.toMatchObject({ code: "REPORT_PERIOD_NOT_OVER" });
  });
});

describe("previous period comparison (ADR-051)", () => {
  it("is left out (with the reason) until GLIO has synced the whole previous period, then stored with the report", async () => {
    const a = await createReportSnapshot({ db: exec, model: honestModel }, { clientId, ...PERIOD, createdByLabel: "scheduler" });
    expect(a.report.comparison).toBeUndefined();
    expect(a.report.comparisonMissing).toBe("not_synced");

    // The account is connected (active) and a succeeded sync covers 2025-12-29..2026-01-03 (the 3 days before and the report).
    await exec.query("update ad_accounts set status = 'active' where id = $1", [accountId]);
    await exec.query(
      `insert into sync_runs (workspace_id, client_id, ad_account_id, platform, kind, date_from, date_to, status)
       values ($1, $2, $3, 'tiktok', 'backfill', '2025-12-29', '2026-01-03', 'succeeded')`, [wsId, clientId, accountId]);
    const b = await createReportSnapshot({ db: exec, model: honestModel }, { clientId, ...PERIOD, createdByLabel: "scheduler" });
    expect(b.report.comparisonMissing).toBeUndefined();
    expect(b.report.comparison!.period).toEqual({ from: "2025-12-29", to: "2025-12-31" });
    expect(b.report.comparison!.figures).toEqual([]); // no delivery in those 3 days: no figures, so no change is shown
    // The listed campaigns are looked up in the previous period too; they didn't run then, so they have no figures.
    expect(b.report.comparison!.campaigns).toEqual([
      { scope: "campaign:tiktok:test-campaign-001", figures: [] }, { scope: "campaign:tiktok:test-campaign-002", figures: [] },
    ]);
    // The commentary is still written (and verified) from this period's figures only.
    await verifySnapshot(b.snapshotId);
  });
});

describe("same Hijri dates last year (ADR-061)", () => {
  it("compares with the same Hijri dates a Hijri year earlier, once that period is synced", async () => {
    // 1-3 Jan 2026 = 12-14 Rajab 1447; the same dates in 1446 are 12-14 Jan 2025.
    const want = { from: "2025-01-12", to: "2025-01-14" };
    expect(comparisonPeriodOf({ from: PERIOD.dateFrom, to: PERIOD.dateTo }, "hijri_year")).toEqual(want);
    expect(comparisonPeriodOf({ from: PERIOD.dateFrom, to: PERIOD.dateTo })).toEqual({ from: "2025-12-29", to: "2025-12-31" });
    const a = await createReportSnapshot({ db: exec, model: honestModel }, { clientId, ...PERIOD, createdByLabel: "scheduler", compare: "hijri_year" });
    expect(a.report.comparisonBasis).toBe("hijri_year");
    expect(a.report.comparisonMissing).toBe("not_synced"); // synced from 2025-12-29 only (above)
    await exec.query(
      `insert into sync_runs (workspace_id, client_id, ad_account_id, platform, kind, date_from, date_to, status)
       values ($1, $2, $3, 'tiktok', 'manual', '2025-01-01', '2025-01-31', 'succeeded')`, [wsId, clientId, accountId]);
    const b = await createReportSnapshot({ db: exec, model: honestModel }, { clientId, ...PERIOD, createdByLabel: "scheduler", compare: "hijri_year" });
    expect(b.report.comparisonBasis).toBe("hijri_year");
    expect(b.report.comparisonMissing).toBeUndefined();
    expect(b.report.comparison!.period).toEqual(want);
    // The commentary never sees the comparison or its basis: same input as a plain report of the period.
    const plain = await createReportSnapshot({ db: exec, model: honestModel }, { clientId, ...PERIOD, createdByLabel: "scheduler" });
    expect(plain.report.comparisonBasis).toBeUndefined();
    expect(b.commentary.inputSha256).toBe(plain.commentary.inputSha256);
    await verifySnapshot(b.snapshotId);
  });
});

describe("top campaigns (ADR-052)", () => {
  it("lists the campaigns by spend, each figure equal to its own rows in the raw payloads it cites", async () => {
    const r = await createReportSnapshot({ db: exec, model: honestModel }, { clientId, ...PERIOD, createdByLabel: "scheduler" });
    const c = r.report.campaigns!;
    expect(c.count).toBe(2);
    expect(c.top.map((x) => [x.scope, x.platform, x.name])).toEqual([
      ["campaign:tiktok:test-campaign-001", "tiktok", "Test Campaign One"], // SAR 220.49
      ["campaign:tiktok:test-campaign-002", "tiktok", "Test Campaign Two"], // SAR 117.30
    ]);
    for (const camp of c.top) {
      const id = camp.scope.split(":")[2];
      for (const f of camp.figures.filter((x) => ["spend", "clicks", "conversions"].includes(x.metric))) {
        expect(f.id).toBe(`${camp.scope}.${f.metric}`);
        const raws = await exec.query("select payload from raw_platform_payloads where id = any($1::bigint[])", [f.rawPayloadIds]);
        let total = 0n;
        for (const raw of raws) for (const item of raw.payload.data.list) {
          if (item.dimensions.campaign_id !== id) continue;
          const m = item.metrics;
          total += f.metric === "spend" ? BigInt(String(m.spend).replace(".", "")) : BigInt(f.metric === "clicks" ? m.clicks : m.conversion);
        }
        const v = f.value!;
        expect({ id: f.id, value: v.kind === "money" ? v.minor : (v as { value: string }).value }).toEqual({ id: f.id, value: total.toString() });
      }
    }
    // Campaign totals add up to the channel figure.
    const spend = (figs: Figure[]) => BigInt((figs.find((f) => f.metric === "spend")!.value as { minor: string }).minor);
    expect(c.top.reduce((t, x) => t + spend(x.figures), 0n)).toBe(spend(r.report.figures.filter((f) => f.scope === "tiktok")));
    // Campaign ROAS is purchase value / spend of that campaign only.
    const roas = c.top[0]!.figures.find((f) => f.metric === "roas")!.value as { numerator: string; denominator: string };
    expect([roas.numerator, roas.denominator]).toEqual(["245250", "22049"]);
    // The stored report is hashed with its campaigns, and the commentary stays verifiable.
    await verifySnapshot(r.snapshotId);
  });
});

describe("store sales (ADR-053)", () => {
  it("are left out (saying how many days GLIO has) until the store is synced for every day, then stored with overall ROAS", async () => {
    const [conn] = await exec.query(
      `insert into store_connections (workspace_id, client_id, platform, external_store_id, name, currency)
       values ($1, $2, 'zid', 'test-store-1', 'Test Store P1', 'SAR') returning id`, [wsId, clientId]);
    const [pay] = await exec.query(
      `insert into store_payloads (workspace_id, client_id, connection_id, platform, endpoint, request_params, payload, payload_sha256)
       values ($1, $2, $3, 'zid', '/v1/managers/store/orders', '{}', '{"orders": "synthetic"}', $4) returning id`,
      [wsId, clientId, conn!.id, "a".repeat(64)]);
    const day = (date: string, orders: number, gross: number, refunded: number, cancelled: number, partial: number) => exec.query(
      `insert into store_sales_daily (workspace_id, client_id, connection_id, platform, date, currency, orders, gross_sales_minor,
         cancelled_orders, refunded_orders, refunded_minor, partially_refunded_orders, net_sales_minor, raw_payload_id)
       values ($1, $2, $3, 'zid', $4, 'SAR', $5, $6, $7, $8, $9, $10, $11, $12)`,
      [wsId, clientId, conn!.id, date, orders, gross, cancelled, refunded > 0 ? 1 : 0, refunded, partial, gross - refunded, pay!.id]);
    await day("2026-01-01", 10, 150_000, 0, 1, 0);
    await day("2026-01-02", 0, 0, 0, 0, 0);

    const a = await createReportSnapshot({ db: exec, model: honestModel }, { clientId, ...PERIOD, createdByLabel: "scheduler" });
    expect(a.report.store).toBeUndefined();
    expect(a.report.storeMissing).toEqual({ daysWithData: 2, periodDays: 3 });

    await day("2026-01-03", 5, 80_000, 5_000, 0, 1);
    const b = await createReportSnapshot({ db: exec, model: honestModel }, { clientId, ...PERIOD, createdByLabel: "scheduler" });
    expect(b.report.storeMissing).toBeUndefined();
    const st = b.report.store!;
    expect([st.platform, st.name, st.cancelledOrders, st.partialRefunds]).toEqual(["zid", "Test Store P1", 1, 1]);
    const get = (m: string) => st.figures.find((f) => f.metric === m)!;
    expect(get("store_net_sales").value).toEqual({ kind: "money", minor: "225000", currency: "SAR" }); // 1,500 + 0 + (800 - 50)
    expect(get("store_orders").value).toEqual({ kind: "count", value: "15" });
    expect(get("store_aov").display!.en).toContain("150.00");
    // Overall ROAS = store net sales / ALL ad spend (here TikTok only: SAR 337.89), citing both sources.
    const roas = get("overall_roas");
    expect(roas.value).toMatchObject({ numerator: "225000", denominator: "33789", display: "6.66" });
    expect(roas.storePayloadIds).toEqual([Number(pay!.id)]);
    expect(roas.rawPayloadIds).toEqual(b.report.figures.find((f) => f.id === "tiktok.spend")!.rawPayloadIds);
    // The previous period (synced for ads, see ADR-051 above) has no store days: no store comparison.
    expect(b.report.comparison!.store).toBeUndefined();
    await verifySnapshot(b.snapshotId);
  });
});

describe("snapshots are permanent", () => {
  it("cannot be edited or deleted, by anyone", async () => {
    for (const t of ["report_snapshots", "ai_commentary"]) {
      await expect(exec.query(`update ${t} set created_at = now()`)).rejects.toThrow(/permission denied|cannot be changed/);
      await expect(exec.query(`delete from ${t}`)).rejects.toThrow(/cannot be changed/);
      await expect(db.as(superuser, (q) => q(`update ${t} set created_at = now()`))).rejects.toThrow(/cannot be changed/);
    }
  });

  it("signed-in users can read them but never write them", async () => {
    await expect(db.as(user(owner), (q) => q("delete from report_snapshots"))).rejects.toThrow(/permission denied/);
  });
});
