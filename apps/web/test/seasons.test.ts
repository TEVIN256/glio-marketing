import { describe, expect, it } from "vitest";
import { hijriMonthPeriod, hijriShortcuts, parseCompare, parseHijriMonthKey } from "@/lib/seasons";
import { dict } from "@/lib/i18n";

/** Hijri month picks and the "same Hijri dates last year" comparison on the dashboard (ADR-061). */
describe("seasons", () => {
  it("reads the URL safely", () => {
    expect(parseHijriMonthKey("1447-09")).toEqual({ y: 1447, m: 9 });
    expect(parseHijriMonthKey("1447-13")).toBeNull();
    expect(parseHijriMonthKey("1447-9")).toBeNull();
    expect(parseHijriMonthKey("0001-01")).toBeNull();
    expect(parseHijriMonthKey(["1447-09"])).toBeNull();
    expect(parseCompare("hy")).toBe("hijri_year");
    expect(parseCompare("x")).toBe("previous");
    expect(parseCompare(undefined)).toBe("previous");
  });

  it("turns a Hijri month into finished Gregorian days", () => {
    expect(hijriMonthPeriod(1447, 9, "2026-12-08")).toEqual({ from: "2026-02-18", to: "2026-03-19", partial: false });
    // This month: up to yesterday only.
    expect(hijriMonthPeriod(1448, 6, "2026-12-08")).toEqual({ from: "2026-11-11", to: "2026-12-07", partial: true });
    // Not started yet (by yesterday): nothing.
    expect(hijriMonthPeriod(1448, 9, "2026-12-08")).toBeNull();
    expect(hijriMonthPeriod(1448, 7, "2026-12-10")).toBeNull(); // 1 Rajab 1448 = 10 Dec 2026, today: not finished
  });

  it("offers this month so far, the two before, and the latest Ramadan and Dhu al-Hijjah, newest first", () => {
    const s = hijriShortcuts("2026-12-08", "en");
    expect(s.map((x) => [x.key, x.label, x.partial])).toEqual([
      ["1448-06", "Jumada II 1448 AH", true],
      ["1448-05", "Jumada I 1448 AH", false],
      ["1448-04", "Rabiʻ II 1448 AH", false],
      ["1447-12", "Dhuʻl-Hijjah 1447 AH", false],
      ["1447-09", "Ramadan 1447 AH", false],
    ]);
    // During Ramadan: Ramadan so far is this month, not repeated.
    const r = hijriShortcuts("2027-02-20", "ar");
    expect(r[0]).toMatchObject({ key: "1448-09", label: "رمضان 1448 هـ", partial: true });
    expect(r.filter((x) => x.key.endsWith("-09"))).toHaveLength(1);
    // Across a Hijri new year (Muharram): the months before are in the previous year.
    expect(hijriShortcuts("2026-06-20", "en").map((x) => x.key)).toEqual(["1448-01", "1447-12", "1447-11", "1447-09"]);
  });

  it("has the wording in both languages", () => {
    for (const k of ["vsHijriYear", "hijriMonths", "hijriSoFar", "compareWith", "comparePrevious", "compareHijriYear",
      "compareHijriShowing", "compareHijriNotSynced", "compareDaysDiffer", "compareSyncThat", "deckVsHijriYear",
      "deckNoComparisonHijri", "deckDaysDiffer"] as const) {
      expect(dict.ar[k]).toBeTruthy();
      expect(dict.en[k]).toBeTruthy();
    }
  });
});
