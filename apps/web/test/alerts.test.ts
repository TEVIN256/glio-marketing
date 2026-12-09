import { describe, expect, it } from "vitest";
import type { AlertItem } from "@glio/reports";
import { alertLine, alertTitle, latestAlerts } from "@/lib/alerts";
import { renderAlertsEmail } from "@/lib/alerts-email";
import { dict } from "@/lib/i18n";

/** Daily alerts wording and email (ADR-063). SYNTHETIC data. */
const item = (over: Partial<AlertItem>): AlertItem => ({
  id: "00000000-0000-4000-8000-000000000001", workspace_id: "00000000-0000-4000-8000-0000000000aa",
  client_id: "00000000-0000-4000-8000-0000000000cc", client_name: "Test Client A1", ad_account_id: "00000000-0000-4000-8000-0000000000dd",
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

  it("shows a continuing alert once, newest day first", () => {
    const rows = [
      { ad_account_id: "a", kind: "sync_failing" as const, date: "2026-12-07", details: {} },
      { ad_account_id: "a", kind: "sync_failing" as const, date: "2026-12-08", details: {} },
      { ad_account_id: "b", kind: "spend_spike" as const, date: "2026-12-08", details: {} },
    ];
    expect(latestAlerts(rows).map((r) => [r.ad_account_id, r.date])).toEqual([["a", "2026-12-08"], ["b", "2026-12-08"]]);
  });
});

describe("alerts email", () => {
  it("Arabic then English, escaped, numbers isolated, linking to the client's alerts", () => {
    const email = renderAlertsEmail({
      workspaceId: "ws", workspaceName: "Test Agency A\r\nBcc: x@example.test", items: [item({}), item({ kind: "spend_spike", details: { currency: "SAR", spend_minor: "45000", prior_total_minor: "70000" } })],
      appUrl: "https://app.example.test/", contactEmail: "info@example.test",
    });
    expect(email.subject).toBe("GLIO: حسابات تحتاج انتباهك · Ad accounts that need attention · Test Agency A Bcc: x@example.test");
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
