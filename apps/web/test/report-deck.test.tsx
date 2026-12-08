import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type ChannelTotals, buildReport, buildStoreFigures, headlineSpend } from "@glio/reports";
import { ReportDeck, deckPeriod } from "@/components/ReportDeck";
import { dict } from "@/lib/i18n";

/** The report as slides (blue GLIO template): numbers come only from the stored figures, each linked to its source. SYNTHETIC data. */
const ch = (scope: string, spend: bigint, value: bigint, conv: bigint, clicks: bigint, imps: bigint): ChannelTotals => ({
  scope, currency: "SAR", rows: 30, spendMinor: spend, impressions: imps, clicks, conversionsScaled: conv * 10_000n,
  purchaseValueMinor: value, rawPayloadIds: [1], reconciliation: "ok",
});
const tiktok = ch("tiktok", 2_998_000n, 37_140_200n, 2951n, 88_000n, 2_400_000n);
const snap = ch("snapchat", 450_600n, 3_226_900n, 261n, 8_410n, 610_000n);
const total: ChannelTotals = { ...ch("total", 3_448_600n, 40_367_100n, 3212n, 96_410n, 3_010_000n) };
const report = buildReport({ period: { from: "2026-11-01", to: "2026-11-30" }, channels: [tiktok, snap], total, digits: "latn" });
// Top campaigns (ADR-052): 11 spent, the 8 highest are stored with figures built like channel figures. SYNTHETIC.
const campRow = (id: string, platform: string, spend: bigint, value: bigint, conv: bigint) =>
  ({ id, platform, totals: ch(`campaign:${platform}:${id}`, spend, value, conv, conv * 30n, conv * 900n) });
const CAMPS = [
  { ...campRow("tc-001", "tiktok", 1_120_000n, 15_400_000n, 1210n), name: "Test Campaign A1 – Always-on conversions, broad audience, KSA all regions" },
  { ...campRow("tc-002", "tiktok", 820_000n, 9_900_000n, 860n), name: "Test Campaign A2 – Retargeting" },
  { ...campRow("tc-003", "tiktok", 610_000n, 7_100_000n, 590n), name: "حملة تجريبية ٣ – الجمعة البيضاء" },
  { ...campRow("sc-001", "snapchat", 450_600n, 3_226_900n, 261n), name: "Test Campaign S1" },
  { ...campRow("tc-004", "tiktok", 300_000n, 2_800_000n, 210n), name: "Test Campaign A4 – New in November" },
  { ...campRow("tc-005", "tiktok", 98_000n, 650_000n, 51n), name: null },
  { ...campRow("tc-006", "tiktok", 40_000n, 0n, 0n), name: "Test Campaign A6 – Awareness" },
  { ...campRow("tc-007", "tiktok", 10_000n, 90_000n, 4n), name: "Test Campaign A7" },
];
const campaigns = {
  count: 11,
  top: CAMPS.map((c) => ({
    scope: c.totals.scope, platform: c.platform, name: c.name,
    figures: buildReport({ period: { from: "2026-11-01", to: "2026-11-30" }, channels: [c.totals], total: null, digits: "latn" }).figures,
  })),
};
// The same campaigns in October: tc-004 didn't run then.
const prevCampaigns = CAMPS.map((c) => ({
  scope: c.totals.scope,
  figures: c.id === "tc-004" ? [] : buildReport({
    period: { from: "2026-10-02", to: "2026-10-31" }, total: null, digits: "latn",
    channels: [{ ...c.totals, spendMinor: (c.totals.spendMinor as bigint) * 9n / 10n, purchaseValueMinor: (c.totals.purchaseValueMinor as bigint) * 8n / 10n }],
  }).figures,
}));
// Store sales (ADR-053): a synthetic Zid store; overall ROAS divides by the report's total ad spend.
const storeBlock = {
  platform: "zid", name: "Test Store A1", cancelledOrders: 37, partialRefunds: 2,
  figures: buildStoreFigures({ currency: "SAR", orders: 4836n, netSalesMinor: 57_602_000n, storePayloadIds: [9] }, headlineSpend(report.figures), "latn"),
};
const prevStoreFigures = (spend: ReturnType<typeof headlineSpend>) =>
  buildStoreFigures({ currency: "SAR", orders: 4100n, netSalesMinor: 48_000_000n, storePayloadIds: [8] }, spend, "latn");
const commentary = {
  en: "TikTok carried the month: most of the spend returned 12.39x in purchases. Snapchat stayed above break-even at 7.16x.",
  ar: "تيك توك قاد الشهر: أغلب الإنفاق أعاد 12.39x مشتريات. وبقي سناب شات فوق نقطة التعادل عند 7.16x.",
  source: "llm" as const,
};

describe("report deck", () => {
  it("has a cover, results, by-channel, one slide per channel and the commentary, with every figure linked to its source", () => {
    const html = renderToStaticMarkup(
      <ReportDeck report={report} commentary={commentary} clientName="Test Client A1" lang="en" t={dict.en} figureHref={(id) => `/src/${id}`} />,
    );
    expect(html.match(/class="deck-slide/g)).toHaveLength(6); // cover, results, by channel, TikTok, Snapchat, what it means
    expect(html).toContain("1 – 30 November 2026");
    expect(html).toContain("Test Client A1");
    expect(html).toContain('href="/src/total.spend"');
    expect(html).toContain('href="/src/snapchat.roas"');
    expect(html).toContain(report.figures.find((f) => f.id === "total.spend")!.display!.en);
    expect(html).toContain("6 / 6");
    expect(html).toContain("own totals · every number traceable in GLIO");
    expect(html).toContain(`${report.figures.find((f) => f.id === "total.roas")!.display!.en}×`);
  });

  it("a single-channel report skips the channel slides; Arabic renders right-to-left with Arabic months", () => {
    const one = buildReport({ period: { from: "2026-11-01", to: "2026-11-30" }, channels: [tiktok], total: null, digits: "latn" });
    const html = renderToStaticMarkup(<ReportDeck report={one} commentary={commentary} clientName="عميل تجريبي" lang="ar" t={dict.ar} />);
    expect(html.match(/class="deck-slide/g)).toHaveLength(3);
    expect(html).toContain('dir="rtl"');
    expect(deckPeriod("2026-11-01", "2026-11-30", "ar")).toContain("نوفمبر");
    expect(html).not.toContain("<a "); // shared view: no figure links
    expect(html).toContain('src="/glio-logo-glow.png"'); // the brand logo artwork, not typed text
  });

  it("shows the Hijri period on the cover when the viewer asked for it, and leads with it in Hijri mode", () => {
    const props = { report, commentary, clientName: "Test Client A1", t: dict.en } as const;
    const greg = renderToStaticMarkup(<ReportDeck {...props} lang="en" />);
    expect(greg).not.toContain("period-alt");
    expect(greg).not.toContain("Jumada");
    const both = renderToStaticMarkup(<ReportDeck {...props} lang="en" calendar="both" />);
    expect(both).toContain('<div class="period">1 – 30 November 2026</div><div class="period period-alt">21 Jumada I – 20 Jumada II 1448 AH</div>');
    expect(both.match(/Jumada/g)).toHaveLength(2); // only on the cover; slide kickers stay Gregorian
    const hijri = renderToStaticMarkup(<ReportDeck {...props} lang="ar" t={dict.ar} calendar="hijri" />);
    expect(hijri).toContain('<div class="period">21 جمادى الأولى – 20 جمادى الآخرة 1448 هـ</div><div class="period period-alt">1 – 30 نوفمبر 2026</div>');
    expect(hijri.match(/جمادى الأولى/g)!.length).toBeGreaterThan(1); // kickers use the Hijri period too
  });

  it("shows the change vs the previous period from the stored comparison, or says why there is none", () => {
    const prevRep = buildReport({
      period: { from: "2026-10-02", to: "2026-10-31" },
      channels: [ch("tiktok", 2_400_000n, 30_000_000n, 2500n, 80_000n, 2_100_000n), ch("snapchat", 500_000n, 3_000_000n, 280n, 9_000n, 650_000n)],
      total: ch("total", 2_900_000n, 33_000_000n, 2780n, 89_000n, 2_750_000n), digits: "latn",
    });
    const withPrev = { ...report, comparison: { period: prevRep.period, figures: prevRep.figures } };
    const html = renderToStaticMarkup(<ReportDeck report={withPrev} commentary={commentary} clientName="Test Client A1" lang="en" t={dict.en} />);
    expect(html).toContain("vs 2 – 31 October 2026");
    expect(html).toContain('class="deck-delta good"'); // purchase value up
    expect(html).toContain('class="deck-delta neutral"'); // spend: neither good nor bad
    expect(html).toContain("18.9%"); // spend 29,000 → 34,486

    const missing = renderToStaticMarkup(
      <ReportDeck report={{ ...report, comparisonMissing: "not_synced" }} commentary={commentary} clientName="Test Client A1" lang="en" t={dict.en} />,
    );
    expect(missing).toContain(dict.en.deckNoComparison.replace("'", "&#x27;"));
    expect(missing).not.toContain("deck-delta");
  });

  it("compares Ramadan with last Ramadan by its Hijri dates, and says when the periods differ in length or weren't synced", () => {
    const ramadan = { from: "2026-02-18", to: "2026-03-19" }; // Ramadan 1447: 30 days
    const lastRamadan = { from: "2025-03-01", to: "2025-03-29" }; // Ramadan 1446: 29 days
    const cur = buildReport({ period: ramadan, channels: [tiktok], total: null, digits: "latn" });
    const prevFigs = buildReport({ period: lastRamadan, channels: [ch("tiktok", 2_000_000n, 20_000_000n, 2000n, 70_000n, 2_000_000n)], total: null, digits: "latn" }).figures;
    const html = renderToStaticMarkup(<ReportDeck report={{ ...cur, comparisonBasis: "hijri_year", comparison: { period: lastRamadan, figures: prevFigs } }}
      commentary={commentary} clientName="Test Client A1" lang="en" t={dict.en} />);
    expect(html).toContain("vs the same Hijri dates last year (1 – 29 Ramadan 1446 AH)");
    expect(html).toContain("The periods differ in length (30 vs 29 days); totals aren&#x27;t adjusted.");
    expect(html).toContain("18 February – 19 March 2026"); // the viewer's calendar for this period
    const missing = renderToStaticMarkup(<ReportDeck report={{ ...cur, comparisonBasis: "hijri_year", comparisonMissing: "not_synced" }}
      commentary={commentary} clientName="Test Client A1" lang="ar" t={dict.ar} />);
    expect(missing).toContain("لا توجد مقارنة بنفس التواريخ الهجرية من العام الماضي (1 – 29 رمضان 1446 هـ)");
    expect(missing).not.toContain("مختلفتان في الطول");
    // An ordinary report never mentions length (the previous period always has the same number of days).
    const plain = renderToStaticMarkup(<ReportDeck report={report} commentary={commentary} clientName="Test Client A1" lang="en" t={dict.en} />);
    expect(plain).not.toContain("differ in length");
  });

  it("lists the top campaigns by spend with their change, links and how many campaigns there were", () => {
    const prev = buildReport({ period: { from: "2026-10-02", to: "2026-10-31" }, channels: [tiktok, snap], total, digits: "latn" });
    const withCamps = { ...report, campaigns, comparison: { period: prev.period, figures: prev.figures, campaigns: prevCampaigns } };
    const html = renderToStaticMarkup(
      <ReportDeck report={withCamps} commentary={commentary} clientName="Test Client A1" lang="en" t={dict.en} figureHref={(id) => `/src/${id}`} />,
    );
    expect(html.match(/class="deck-slide/g)).toHaveLength(7); // + Top Campaigns, before What It Means
    expect(html).toContain("Top Campaigns");
    expect(html).toContain('href="/src/campaign:tiktok:tc-001.roas"');
    expect(html).toContain("Top 8 of 11 campaigns that spent in the period, by spend");
    expect(html).toContain("Campaign tc-005"); // no name synced
    expect(html.match(/deck-camp-new/g)).toHaveLength(1); // tc-004 didn't run in October
    expect(html).toContain("25.0%"); // purchase value: October was 80% of November
    expect(html).toContain("6 / 7");

    // One campaign would only repeat The Results: no slide. Older reports have no campaigns at all.
    const single = renderToStaticMarkup(<ReportDeck report={{ ...report, campaigns: { count: 1, top: campaigns.top.slice(0, 1) } }} commentary={commentary} clientName="Test Client A1" lang="en" t={dict.en} />);
    expect(single).not.toContain("Top Campaigns");
  });

  it("shows store sales after The Results with overall ROAS over all ad spend, or says how many store days are missing", () => {
    const prev = buildReport({ period: { from: "2026-10-02", to: "2026-10-31" }, channels: [tiktok, snap], total, digits: "latn" });
    const html = renderToStaticMarkup(
      <ReportDeck report={{ ...report, store: storeBlock, comparison: { period: prev.period, figures: prev.figures, store: prevStoreFigures(headlineSpend(prev.figures)) } }}
        commentary={commentary} clientName="Test Client A1" lang="en" t={dict.en} figureHref={(id) => `/src/${id}`} />,
    );
    expect(html.match(/class="deck-slide/g)).toHaveLength(7);
    expect(html.indexOf("Store Sales")).toBeLessThan(html.indexOf("By Channel"));
    expect(html).toContain('href="/src/store.overall_roas"');
    expect(html).toContain("16.70×"); // 576,020 / 34,486
    expect(html).toContain("SAR 34,486.00)"); // the spend it divides by, in the note
    expect(html).toContain("20.0%"); // net sales 480,000 → 576,020
    expect(html).toContain("Cancelled orders (37) are left out.");
    expect(html).toContain("3 / 7"); // store slide; By Channel moves to 4
    expect(html).toContain("4 / 7");

    const missing = renderToStaticMarkup(
      <ReportDeck report={{ ...report, storeMissing: { daysWithData: 12, periodDays: 30 } }} commentary={commentary} clientName="Test Client A1" lang="en" t={dict.en} />,
    );
    expect(missing).toContain("Store sales not included: GLIO has 12 of the period");
    expect(missing).not.toContain("Store Sales");
  });

  it("preview (local only)", () => {
    if (!process.env.PREVIEW_OUT) return;
    const css = readFileSync(join(import.meta.dirname, "../app/globals.css"), "utf8");
    for (const lang of ["en", "ar"] as const) {
      const body = renderToStaticMarkup(
        <ReportDeck report={{ ...report, campaigns, store: storeBlock, comparison: { store: prevStoreFigures(headlineSpend(report.figures)), campaigns: prevCampaigns, period: { from: "2026-10-02", to: "2026-10-31" }, figures: buildReport({
          period: { from: "2026-10-02", to: "2026-10-31" },
          channels: [ch("tiktok", 2_400_000n, 30_000_000n, 2500n, 80_000n, 2_100_000n), ch("snapchat", 500_000n, 3_000_000n, 280n, 9_000n, 650_000n)],
          total: ch("total", 2_900_000n, 33_000_000n, 2780n, 89_000n, 2_750_000n), digits: "latn",
        }).figures } }} commentary={commentary} clientName="Test Client A1" lang={lang} t={dict[lang]} figureHref={(id) => `#${id}`} />,
      );
      writeFileSync(`${process.env.PREVIEW_OUT}/deck-${lang}.html`,
        // Wrapped like the app's report page (shell, header, hint) so printing it shows what the user's browser prints.
        `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><style>${css}</style></head><body style="background:#e8edf4;padding:24px;max-width:1240px;margin:auto">`
        + `<div class="app-shell"><aside class="sidebar">nav</aside><div class="app-main"><main><div class="page report-page deck-page">`
        + `<div class="page-header"><h1>Report</h1><button>Print / PDF</button></div><p class="fine-print no-print">hint</p>${body}`
        + `<section class="card no-print">share</section></div></main><footer class="app-footer">footer</footer></div></div></body></html>`);
    }
  });
});
