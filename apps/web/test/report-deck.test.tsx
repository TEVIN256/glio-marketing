import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type ChannelTotals, buildReport } from "@glio/reports";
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

  it("preview (local only)", () => {
    if (!process.env.PREVIEW_OUT) return;
    const css = readFileSync(join(import.meta.dirname, "../app/globals.css"), "utf8");
    for (const lang of ["en", "ar"] as const) {
      const body = renderToStaticMarkup(
        <ReportDeck report={{ ...report, campaigns, comparison: { campaigns: prevCampaigns, period: { from: "2026-10-02", to: "2026-10-31" }, figures: buildReport({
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
