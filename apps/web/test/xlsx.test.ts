import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { onboardingXlsx } from "@/lib/onboarding";
import { buildXlsx, columnName, crc32, sheetName, xmlText } from "@/lib/xlsx";

/** The handover workbook (ADR-057): a valid zip of XML parts, text-only cells, Arabic sheets right to left. SYNTHETIC data. */

/** Read every entry of a zip through its central directory, checking each CRC. */
function unzip(buf: Buffer): Record<string, string> {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = inflateRawSync(buf.subarray(start, start + size));
    expect(crc32(data), name).toBe(crc);
    out[name] = data.toString("utf8");
    p += 46 + nameLen;
  }
  return out;
}

const item = (key: string, status: string, reference: string | null, note: string | null = null) => ({
  item_key: key, position: 0, status, waiting_on: "client", blocks_launch: true, reference, note, evidence: null,
  status_source: "manual", updated_at: "2026-12-05T10:00:00Z",
}) as Parameters<typeof onboardingXlsx>[0]["items"][number];

describe("xlsx writer", () => {
  it("names columns, escapes text and drops characters XML forbids", () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "AB", "ZZ", "AAA"]);
    expect(xmlText('a<b>&"c"\u0001\u0008\tline\nnext\uD800')).toBe("a&lt;b&gt;&amp;&quot;c&quot;\tline\nnext");
    expect(xmlText("x".repeat(40_000))).toHaveLength(32_767);
    expect(sheetName("Q1: plan/[draft]?")).toBe("Q1  plan  draft");
    expect(sheetName("a".repeat(40))).toHaveLength(31);
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });

  it("writes the same bytes for the same content, with every part listed", () => {
    const sheet = { name: "S", rows: [["a", { v: "b", s: "header" as const }]] };
    const a = buildXlsx([sheet, { ...sheet }]);
    expect(a.equals(buildXlsx([sheet, { ...sheet }]))).toBe(true);
    const parts = unzip(a);
    expect(Object.keys(parts).sort()).toEqual([
      "[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/workbook.xml",
      "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml",
    ]);
    expect(parts["xl/workbook.xml"]).toContain('<sheet name="S" sheetId="1"');
    expect(parts["xl/workbook.xml"]).toContain('<sheet name="S 2" sheetId="2"'); // tab names must be unique
  });
});

describe("onboarding handover workbook", () => {
  const build = (rtl: boolean, accounts = true) => unzip(onboardingXlsx({
    clientName: "عميل تجريبي A1", template: "Zid store", storeUrl: "https://shop.example.test/", exportedAt: "2026-12-07T09:30:00.000Z", rtl,
    items: [
      item("gtm", "configured", "GTM-ABC123", '=HYPERLINK("http://evil.example.test")'),
      item("ga4", "verified", " G-TEST12345 "),
      item("mmp", "out_of_scope", null),
    ],
    accounts: accounts ? [{ platform: "tiktok", name: "Test Client A1 TikTok", externalId: "7000000000000000001", currency: "SAR", status: "active" }] : [],
    stores: accounts ? [{ platform: "zid", name: null, externalId: "100001", currency: "SAR", status: "needs_reauth" }] : [],
    t: (k) => `[${k}]`, label: (k) => k.toUpperCase(), statusLabel: (s) => s, waitingLabel: (w) => w,
  }));

  it("lists the checklist with its header frozen, and keeps formulas as text", () => {
    const s = build(false)["xl/worksheets/sheet1.xml"]!;
    expect(s).not.toContain("<f>"); // no formula cells anywhere
    expect(s).toContain('t="inlineStr" s="7"><is><t xml:space="preserve">=HYPERLINK(&quot;http://evil.example.test&quot;)</t>');
    expect(s).toContain("عميل تجريبي A1");
    expect(s).toContain('ySplit="6" topLeftCell="A7"');
    expect(s).not.toContain("rightToLeft");
    expect(s).toContain('<c r="A6" t="inlineStr" s="1"><is><t xml:space="preserve">[onbItem]</t>'); // header style
    expect(s).toContain('<mergeCell ref="B3:H3"/>');
    expect(s).toContain('<c r="B8" t="inlineStr" s="3"><is><t xml:space="preserve">verified</t>'); // verified in green
  });

  it("lists connected accounts, the store and every ID entered in the checklist", () => {
    const parts = build(true);
    expect(parts["xl/workbook.xml"]).toContain('<sheet name="xlsSheetAccounts" sheetId="2"');
    const s = parts["xl/worksheets/sheet2.xml"]!;
    expect(s).toContain('rightToLeft="1"');
    const text = [...s.matchAll(/<t xml:space="preserve">([^<]*)<\/t>/g)].map((m) => m[1]);
    expect(text).toEqual([
      "[xlsPlatform]", "[xlsName]", "[xlsAccountId]", "[xlsCurrency]", "[xlsStatusGlio]", "[xlsSource]",
      "TikTok", "Test Client A1 TikTok", "7000000000000000001", "SAR", "[xlsAcc_active]", "[xlsSrcConnected]",
      "Zid", "100001", "SAR", "[xlsAcc_needs_reauth]", "[xlsSrcConnected]",
      "GTM", "GTM-ABC123", "configured", "[xlsSrcChecklist]",
      "GA4", "G-TEST12345", "verified", "[xlsSrcChecklist]",
    ]);
  });

  it("says so when no account or ID is recorded", () => {
    const parts = unzip(onboardingXlsx({
      clientName: "Test Client A1", template: "Custom site", storeUrl: null, exportedAt: "2026-12-07T09:30:00.000Z", rtl: false,
      items: [item("mmp", "not_started", null)], accounts: [], stores: [],
      t: (k) => `[${k}]`, label: (k) => k, statusLabel: (s) => s, waitingLabel: (w) => w,
    }));
    expect(parts["xl/worksheets/sheet2.xml"]).toContain("[xlsNoAccounts]");
  });
});
