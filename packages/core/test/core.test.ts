import { describe, expect, it } from "vitest";
import {
  MoneyError, addDays, canonicalJson, daysInclusive, decimalToMinor, minorToDecimalString,
  sha256OfJson, splitWindows, todayIn,
} from "../src/index.ts";

describe("decimalToMinor: exact, never rounds", () => {
  it.each([
    ["12.34", "SAR", 1234n],
    ["12.3", "SAR", 1230n],
    ["12", "SAR", 1200n],
    ["0", "SAR", 0n],
    ["0.00", "SAR", 0n],
    ["12.340", "SAR", 1234n], // trailing zeros are not extra precision
    ["1.234", "KWD", 1234n],
    ["100", "JPY", 100n],
    ["99999999999.99", "SAR", 9999999999999n],
  ])("%s %s -> %s", (value, currency, expected) => {
    expect(decimalToMinor(value, currency)).toBe(expected);
  });

  it("accepts plain numbers without exponent", () => {
    expect(decimalToMinor(12.34, "SAR")).toBe(1234n);
  });

  it.each([
    ["12.345", "SAR"], // would need rounding
    ["100.5", "JPY"],
    ["-1", "SAR"],
    ["1e3", "SAR"],
    ["12,34", "SAR"],
    ["", "SAR"],
    ["abc", "SAR"],
  ])("rejects %s %s", (value, currency) => {
    expect(() => decimalToMinor(value, currency)).toThrow(MoneyError);
  });

  it("rejects exponent numbers and unknown currencies", () => {
    expect(() => decimalToMinor(1e21, "SAR")).toThrow(MoneyError);
    expect(() => decimalToMinor("1", "XXX")).toThrow(/Unknown currency/);
  });

  it("round-trips for display", () => {
    expect(minorToDecimalString(1234n, "SAR")).toBe("12.34");
    expect(minorToDecimalString(5n, "SAR")).toBe("0.05");
    expect(minorToDecimalString(1234n, "KWD")).toBe("1.234");
    expect(minorToDecimalString(100n, "JPY")).toBe("100");
  });
});

describe("canonical hashing", () => {
  it("ignores key order but not values", () => {
    const a = { b: 1, a: { y: [1, { q: 2, p: 1 }], x: "s" } };
    const b = { a: { x: "s", y: [1, { p: 1, q: 2 }] }, b: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(sha256OfJson(a)).toBe(sha256OfJson(b));
    expect(sha256OfJson(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256OfJson({ ...b, b: 2 })).not.toBe(sha256OfJson(b));
  });
});

describe("dates (UTC arithmetic)", () => {
  it("adds days across month and leap-year boundaries", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(daysInclusive("2026-01-01", "2026-01-31")).toBe(31);
  });

  it("splits a backfill range into windows", () => {
    expect(splitWindows("2026-01-01", "2026-03-05", 30)).toEqual([
      { from: "2026-01-01", to: "2026-01-30" },
      { from: "2026-01-31", to: "2026-03-01" },
      { from: "2026-03-02", to: "2026-03-05" },
    ]);
    expect(splitWindows("2026-01-01", "2026-01-01", 30)).toEqual([{ from: "2026-01-01", to: "2026-01-01" }]);
    expect(() => splitWindows("2026-02-01", "2026-01-01", 30)).toThrow();
    expect(() => splitWindows("2026-02-30", "2026-03-01", 30)).toThrow();
  });

  it("knows today's date in Riyadh, not UTC", () => {
    // 22:30 UTC on 1 Jan is already 2 Jan in Riyadh (UTC+3)
    expect(todayIn("Asia/Riyadh", new Date("2026-01-01T22:30:00Z"))).toBe("2026-01-02");
  });
});

describe("Hijri dates (Umm al-Qura)", () => {
  it("converts Gregorian dates to the official Saudi calendar, in both languages", async () => {
    const { hijriDate, hijriDayMonth } = await import("../src/hijri.ts");
    // Known Umm al-Qura dates: 1 Ramadan 1447 = 18 Feb 2026; 1 Muharram 1448 = 16 Jun 2026.
    expect(hijriDate("2026-02-18", "en")).toBe("1 Ramadan 1447 AH");
    expect(hijriDate("2026-06-16", "en")).toBe("1 Muharram 1448 AH");
    expect(hijriDate("2026-12-08", "ar")).toBe("28 جمادى الآخرة 1448 هـ");
    expect(hijriDate("2026-12-08", "en")).toBe("28 Jumada II 1448 AH");
    expect(hijriDayMonth("2026-12-08", "ar")).toBe("28 جمادى الآخرة");
    expect(hijriDate("2026-12-08T23:59:00Z", "en")).toBe("28 Jumada II 1448 AH"); // only the date part counts
  });

  it("writes periods compactly", async () => {
    const { hijriPeriod } = await import("../src/hijri.ts");
    expect(hijriPeriod("2026-12-08", "2026-12-08", "en")).toBe("28 Jumada II 1448 AH");
    expect(hijriPeriod("2026-11-11", "2026-12-08", "en")).toBe("1 – 28 Jumada II 1448 AH");
    expect(hijriPeriod("2026-11-01", "2026-11-30", "ar")).toBe("21 جمادى الأولى – 20 جمادى الآخرة 1448 هـ");
    expect(hijriPeriod("2026-06-01", "2026-06-30", "en")).toBe("15 Dhuʻl-Hijjah 1447 – 15 Muharram 1448 AH");
  });
  it("converts Hijri months to Gregorian days and finds the same Hijri dates a year earlier", async () => {
    const { gregorianOfHijri, hijriMonthName, hijriMonthRange, hijriYmd, sameHijriDatesYearBefore } = await import("../src/hijri.ts");
    expect(hijriYmd("2026-12-08")).toEqual({ y: 1448, m: 6, d: 28 });
    expect(gregorianOfHijri(1448, 6, 28)).toBe("2026-12-08");
    expect(gregorianOfHijri(1446, 9, 30)).toBeNull(); // Ramadan 1446 had 29 days
    expect(gregorianOfHijri(1447, 13, 1)).toBeNull();
    expect(hijriMonthRange(1446, 9)).toEqual({ from: "2025-03-01", to: "2025-03-29" });
    expect(hijriMonthRange(1447, 9)).toEqual({ from: "2026-02-18", to: "2026-03-19" });
    expect(hijriMonthRange(1447, 12)).toEqual({ from: "2026-05-18", to: "2026-06-15" });
    expect(hijriMonthName(1447, 9, "en")).toBe("Ramadan 1447 AH");
    expect(hijriMonthName(1447, 9, "ar")).toBe("رمضان 1447 هـ");
    // Whole Ramadan 1447 (30 days) -> whole Ramadan 1446 (29 days): the last day maps to the last day.
    expect(sameHijriDatesYearBefore("2026-02-18", "2026-03-19")).toEqual({ from: "2025-03-01", to: "2025-03-29" });
    // Ordinary dates move by one Hijri year (about 354 days).
    expect(sameHijriDatesYearBefore("2026-11-01", "2026-11-30")).toEqual({ from: "2025-11-12", to: "2025-12-11" });
    // Every day for 13 years converts back exactly.
    for (let d = "2019-01-01"; d < "2032-01-01"; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
      const h = hijriYmd(d);
      expect(gregorianOfHijri(h.y, h.m, h.d)).toBe(d);
    }
  });
});
