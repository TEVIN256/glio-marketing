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
    expect(html).not.toContain("href="); // shared view: no links
  });

  it("preview (local only)", () => {
    if (!process.env.PREVIEW_OUT) return;
    const css = readFileSync(join(import.meta.dirname, "../app/globals.css"), "utf8");
    for (const lang of ["en", "ar"] as const) {
      const body = renderToStaticMarkup(
        <ReportDeck report={report} commentary={commentary} clientName="Test Client A1" lang={lang} t={dict[lang]} figureHref={(id) => `#${id}`} />,
      );
      writeFileSync(`${process.env.PREVIEW_OUT}/deck-${lang}.html`,
        `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><style>${css}</style></head><body style="background:#e8edf4;padding:24px;max-width:1240px;margin:auto">${body}</body></html>`);
    }
  });
});
