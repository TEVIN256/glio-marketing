import { describe, expect, it } from "vitest";
import type { AlertItem } from "@glio/reports";
import { DEFAULT_ALERT_SETTINGS_ROW, alertLine, alertTitle, currentAlerts, latestAlerts, latestCheckDay, parseAlertSettingsForm, parseSpikeMultiple, spikeMultipleText } from "@/lib/alerts";
import { renderAlertsEmail } from "@/lib/alerts-email";
import { dict } from "@/lib/i18n";

/** Daily alerts wording and email (ADR-063, stores ADR-064). SYNTHETIC data. */
const item = (over: Partial<AlertItem>): AlertItem => ({
  id: "00000000-0000-4000-8000-000000000001", workspace_id: "00000000-0000-4000-8000-0000000000aa",
  client_id: "00000000-0000-4000-8000-0000000000cc", client_name: "Test Client A1", ad_account_id: "00000000-0000-4000-8000-0000000000dd", store_connection_id: null,
  platform: "tiktok", account_name: "Test Account <A1>", external_id: "tt-1", kind: "delivery_stopped", date: "2026-12-08",
  details: { currency: "SAR", spend_minor: "0", prior_total_minor: "70000", prior_days: 7, spent_days: 7 }, ...over,
});

describe("alert wording", () => {
  it("states the stored figures in both languages", () => {
    expect(alertLine(item({}), "en", dict.en)).toBe("No spend on 2026-12-08, after SAR 700.00 over the 7 days before (7 of them with spend).");
    expect(alertLine(item({}), "ar", dict.ar)).toBe("لا إنفاق في 2026-12-08، بعد إنفاق 700.00 ر.س في الأيام السبعة السابقة (منها 7 أيام فيها إنفاق).");
    const spike = item({ kind: "spend_spike", details: { currency: "SAR", spend_minor: "45000", prior_total_minor: "70000", spent_days: 7 } });
    expect(alertLine(spike, "en", dict.en)).toBe("Spent SAR 450.00 on 2026-12-08: 4.5× its daily average over the 7 days before (SAR 700.00 in total).");
    const failing = item({ kind: "sync_failing", details: { error_code: "TIKTOK_UNAUTHORIZED", last_succeeded_at: "2026-12-01T05:00:00.000Z", since: "2026-12-07" } });
    const line = alertLine(failing, "en", dict.en);
    expect(line).toContain("GLIO couldn't refresh this account's data (TIKTOK_UNAUTHORIZED). Last successful refresh: 2026-12-01 08:00.");
    expect(line).toMatch(/Ongoing since 2026-12-07\.$/);
    expect(alertLine(item({ kind: "sync_failing", details: { error_code: "X" } }), "en", dict.en)).toContain("Last successful refresh: none.");
    expect(alertTitle("spend_spike", dict.ar)).toBe("قفزة في الإنفاق");
  });

  it("below break-even states ROAS, break-even and the stored sums", () => {
    const be = item({ kind: "below_break_even", details: { currency: "SAR", spend_minor: "60000", value_minor: "120000", gross_margin_pct: "40.00", days: 3 } });
    expect(alertLine(be, "en", dict.en)).toBe(
      "ROAS 2.00 over the 3 days to 2026-12-08, below break-even 2.50 (gross margin 40%) on each of them: SAR 1,200.00 in purchase value for SAR 600.00 spent, as the platform has reported so far.");
    expect(alertLine(be, "ar", dict.ar)).toContain("العائد على الإنفاق 2.00 في آخر 3 أيام حتى 2026-12-08، أقل من نقطة التعادل 2.50 (هامش الربح 40%)");
    expect(alertTitle("below_break_even", dict.en)).toBe("Below break-even");
    const overall = item({ ad_account_id: null, store_connection_id: "s", platform: "zid", kind: "store_below_break_even",
      details: { currency: "SAR", spend_minor: "145000", value_minor: "300000", gross_margin_pct: "40.00", days: 3 } });
    expect(alertLine(overall, "en", dict.en)).toBe(
      "Overall ROAS 2.07 over the 3 days to 2026-12-08, below break-even 2.50 (gross margin 40%) on each of them: SAR 3,000.00 in store net sales for SAR 1,450.00 of ad spend on all channels.");
    expect(alertTitle("store_below_break_even", dict.ar)).toBe("العائد الإجمالي أقل من نقطة التعادل");
  });

  it("store alerts: sales not refreshing, orders stopped", () => {
    const store = { ad_account_id: null, store_connection_id: "00000000-0000-4000-8000-0000000000ee", platform: "zid", account_name: "Test Store A1", external_id: "zid-1" };
    const failing = item({ ...store, kind: "store_sync_failing", details: { error_code: "ZID_UNAUTHORIZED", last_synced_at: "2026-12-06T05:30:00.000Z", needs_reauth: true } });
    expect(alertLine(failing, "en", dict.en)).toBe(
      "GLIO couldn't refresh this store's sales (ZID_UNAUTHORIZED). Last successful refresh: 2026-12-06 08:30. Zid refused the store's sign-in: reconnect the store (the app may have been uninstalled).");
    const stale = item({ ...store, kind: "store_sync_failing", details: { error_code: null, last_synced_at: "2026-12-06T05:30:00.000Z", needs_reauth: false } });
    expect(alertLine(stale, "en", dict.en)).toBe("This store's sales haven't refreshed since 2026-12-06 08:30.");
    expect(alertLine(item({ ...store, kind: "store_sync_failing", details: { needs_reauth: true } }), "en", dict.en)).toContain("reconnect the store");
    const salla = { ...store, platform: "salla", external_id: "salla-1" };
    expect(alertLine(item({ ...salla, kind: "store_sync_failing", details: { error_code: "SALLA_TOKEN_FAILED", last_synced_at: null, needs_reauth: true } }), "ar", dict.ar))
      .toContain("فشل تبادل الرمز أو تجديده مع سلة");
    const sallaEmail = renderAlertsEmail({ workspaceId: "ws", workspaceName: "Test Agency A", items: [item({ ...salla, kind: "orders_stopped", details: { prior_orders: 70, prior_days: 7, orders: 0, cancelled_orders: 0 } })], appUrl: "https://app.example.test", contactEmail: "info@example.test" });
    expect(sallaEmail.text).toContain("- Test Client A1 · Salla: Test Store A1");
    const stopped = item({ ...store, kind: "orders_stopped", details: { prior_orders: 140, prior_days: 7, orders: 0, cancelled_orders: 0 } });
    expect(alertLine(stopped, "en", dict.en)).toBe("No orders on 2026-12-08, after 140 orders over the 7 days before (orders every day).");
    expect(alertLine(stopped, "ar", dict.ar)).toBe("لا طلبات في 2026-12-08، بعد 140 طلب في الأيام السبعة السابقة (مع طلبات في كل يوم منها).");
    const voided = item({ ...store, kind: "orders_stopped", details: { prior_orders: 140, prior_days: 7, orders: 0, cancelled_orders: 12 } });
    expect(alertLine(voided, "en", dict.en)).toMatch(/12 orders were cancelled that day: check the store's payments\.$/);
    expect(alertTitle("orders_stopped", dict.en)).toBe("Orders stopped");
    const dropped = item({ ...store, kind: "orders_dropped", details: { prior_orders: 140, prior_days: 7, orders: 5, cancelled_orders: 0 } });
    expect(alertLine(dropped, "en", dict.en)).toBe("Only 5 orders on 2026-12-08, against a daily average of 20.0 over the 7 days before (140 orders, with orders every day).");
    expect(alertLine(dropped, "ar", dict.ar)).toBe("5 طلب فقط في 2026-12-08، مقابل متوسط 20.0 طلب يوميًا في الأيام السبعة السابقة (140 طلب، مع طلبات في كل يوم منها).");
    const email = renderAlertsEmail({ workspaceId: "ws", workspaceName: "Test Agency A", items: [stopped], appUrl: "https://app.example.test", contactEmail: "info@example.test" });
    expect(email.text).toContain("- Test Client A1 · Zid: Test Store A1");
    expect(email.text).toContain("- Test Client A1 · زد: Test Store A1");
    expect(email.html).toContain("border-right:4px solid #b42318");
  });

  it("shows a continuing alert once, newest day first", () => {
    const rows = [
      { ad_account_id: "a", kind: "sync_failing" as const, date: "2026-12-07", details: {} },
      { ad_account_id: "a", kind: "sync_failing" as const, date: "2026-12-08", details: {} },
      { ad_account_id: "b", kind: "spend_spike" as const, date: "2026-12-08", details: {} },
    ];
    expect(latestAlerts(rows).map((r) => [r.ad_account_id, r.date])).toEqual([["a", "2026-12-08"], ["b", "2026-12-08"]]);
    // A store and an ad account with the same kind of problem are separate; refresh problems come first.
    const mixed = [
      { ad_account_id: "b", store_connection_id: null, kind: "spend_spike" as const, date: "2026-12-08", details: {} },
      { ad_account_id: null, store_connection_id: "s", kind: "orders_stopped" as const, date: "2026-12-07", details: {} },
      { ad_account_id: null, store_connection_id: "s", kind: "orders_stopped" as const, date: "2026-12-08", details: {} },
      { ad_account_id: null, store_connection_id: "s", kind: "store_sync_failing" as const, date: "2026-12-08", details: {} },
    ];
    expect(latestAlerts(mixed).map((r) => [r.ad_account_id ?? r.store_connection_id, r.kind, r.date])).toEqual([
      ["s", "store_sync_failing", "2026-12-08"], ["s", "orders_stopped", "2026-12-08"], ["b", "spend_spike", "2026-12-08"]]);
  });
});

describe("alerts email", () => {
  it("Arabic then English, escaped, numbers isolated, linking to the client's alerts", () => {
    const email = renderAlertsEmail({
      workspaceId: "ws", workspaceName: "Test Agency A\r\nBcc: x@example.test", items: [item({}), item({ kind: "spend_spike", details: { currency: "SAR", spend_minor: "45000", prior_total_minor: "70000" } })],
      appUrl: "https://app.example.test/", contactEmail: "info@example.test",
    });
    expect(email.subject).toBe("GLIO: تنبيهات تحتاج انتباهك · Alerts that need attention · Test Agency A Bcc: x@example.test");
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.html.indexOf("يحتاج انتباهك")).toBeLessThan(email.html.indexOf("Needs attention"));
    expect(email.html).toContain("Test Account &lt;A1&gt;");
    expect(email.html).not.toContain("<A1>");
    expect(email.html).toContain('href="https://app.example.test/w/00000000-0000-4000-8000-0000000000aa/c/00000000-0000-4000-8000-0000000000cc#alerts"');
    expect(email.html).toContain('<span dir="ltr" style="unicode-bidi:isolate">700.00</span>');
    expect(email.text).toContain("Spend jump: Spent SAR 450.00 on 2026-12-08");
    expect(email.text).toContain("Your account → Emails");
  });
});

describe("alert settings form (ADR-067)", () => {
  const form = (v: Record<string, string>) => (name: string) => v[name] ?? null;
  const base = { spike_multiple: "2", spike_min_major: "100", break_even_days: "3", break_even_min_spend_major: "300", orders_min_prior: "35" };
  const allOn = Object.fromEntries(["sync_failing", "store_sync_failing", "orders_stopped", "orders_dropped", "delivery_stopped", "store_below_break_even", "below_break_even", "spend_spike"].map((k) => [`on_${k}`, "on"]));

  it("parses the defaults back to the defaults, and unchecked kinds as switched off", () => {
    expect(parseAlertSettingsForm(form({ ...base, ...allOn }))).toEqual(DEFAULT_ALERT_SETTINGS_ROW);
    const { on_spend_spike: _a, on_orders_stopped: _b, ...some } = allOn;
    expect(parseAlertSettingsForm(form({ ...base, ...some }))!.disabled_kinds).toEqual(["orders_stopped", "spend_spike"]);
    expect(parseAlertSettingsForm(form({ ...base, spike_min_major: "1,500" }))!.spike_min_major).toBe(1500);
  });

  it("rejects values out of range", () => {
    for (const bad of [{ spike_multiple: "1.4" }, { spike_multiple: "11" }, { spike_multiple: "2.25" }, { break_even_days: "8" },
      { break_even_days: "1" }, { orders_min_prior: "6" }, { spike_min_major: "0" }, { break_even_min_spend_major: "-5" }, { spike_min_major: "1e3" }]) {
      expect(parseAlertSettingsForm(form({ ...base, ...bad })), JSON.stringify(bad)).toBeNull();
    }
  });

  it("spike multiple: one decimal, 1.5x to 10x", () => {
    expect(parseSpikeMultiple("2.5")).toBe(250);
    expect(parseSpikeMultiple("2,5")).toBe(250);
    expect(parseSpikeMultiple("10")).toBe(1000);
    expect(spikeMultipleText(250)).toBe("2.5");
    expect(spikeMultipleText(300)).toBe("3");
  });
});

describe("current alerts (review fix)", () => {
  // 2026-12-09 10:00 Riyadh: the latest checks looked at 2026-12-08.
  const now = new Date("2026-12-09T07:00:00Z");
  const row = (acct: string, kind: string, date: string, client_id = "c1") =>
    ({ ad_account_id: acct, store_connection_id: null, kind, date, details: {}, client_id }) as unknown as Parameters<typeof latestAlerts>[0][number] & { client_id: string };

  it("the latest check day is yesterday from 09:00 Riyadh, the day before until then", () => {
    expect(latestCheckDay(now)).toBe("2026-12-08");
    expect(latestCheckDay(new Date("2026-12-09T05:30:00Z"))).toBe("2026-12-07"); // 08:30 Riyadh
    expect(latestCheckDay(new Date("2026-12-08T21:30:00Z"))).toBe("2026-12-07"); // 00:30 on the 9th in Riyadh
  });

  it("drops alerts the latest check didn't raise again, and kinds the client switched off", () => {
    const rows = [
      row("a", "spend_spike", "2026-12-07"), // resolved: not raised on the 8th
      row("b", "sync_failing", "2026-12-07"), row("b", "sync_failing", "2026-12-08"), // continuing
      row("c", "delivery_stopped", "2026-12-08", "c2"), // switched off for c2
    ];
    const out = currentAlerts(rows, { now, disabledKinds: (c) => (c === "c2" ? ["delivery_stopped"] : []) });
    expect(out.map((r) => [r.ad_account_id, r.date])).toEqual([["b", "2026-12-08"]]);
  });
});

describe("WhatsApp alerts (ADR-071)", () => {
  it("numbers are stored in international form; Saudi numbers must be mobiles", async () => {
    // SYNTHETIC: the Saudi shapes need real-looking digits; these are never sent anywhere (no sender here).
    const { normalizeWhatsAppNumber } = await import("@/lib/whatsapp");
    expect(normalizeWhatsAppNumber("050 000 0004")).toBe("+966500000004");
    expect(normalizeWhatsAppNumber("500000004")).toBe("+966500000004");
    expect(normalizeWhatsAppNumber("00966500000004")).toBe("+966500000004");
    expect(normalizeWhatsAppNumber("+966 50-000-0004")).toBe("+966500000004");
    expect(normalizeWhatsAppNumber("٠٥٠٠٠٠٠٠٠٤")).toBe("+966500000004");
    expect(normalizeWhatsAppNumber("+447700900004")).toBe("+447700900004");
    expect(normalizeWhatsAppNumber("+966110000004")).toBeNull(); // a landline
    expect(normalizeWhatsAppNumber("12345")).toBeNull();
    expect(normalizeWhatsAppNumber("not a number")).toBeNull();
  });

  it("the message says how many alerts (and how many urgent) and which workspace, nothing about clients", async () => {
    const { alertCountPhrase, whatsappAlertParams } = await import("@/lib/whatsapp");
    expect([1, 2, 3, 10, 11].map(alertCountPhrase)).toEqual([
      "تنبيه جديد يحتاج انتباهك", "تنبيهان جديدان يحتاجان انتباهك", "3 تنبيهات جديدة تحتاج انتباهك",
      "10 تنبيهات جديدة تحتاج انتباهك", "11 تنبيهًا جديدًا يحتاج انتباهك",
    ]);
    expect(whatsappAlertParams({ workspaceName: "Test Agency", items: [{ kind: "orders_stopped" }, { kind: "spend_spike" }] }))
      .toEqual(["تنبيهان جديدان يحتاجان انتباهك (العاجل منها: 1)", "Test Agency"]);
  });
});
