import { describe, expect, it } from "vitest";
import { parseCompare } from "@/lib/seasons";
import { dict } from "@/lib/i18n";

/** The "same Hijri dates last year" comparison on the dashboard (ADR-061). */
describe("seasons", () => {
  it("reads the URL safely", () => {
    expect(parseCompare("hy")).toBe("hijri_year");
    expect(parseCompare("x")).toBe("previous");
    expect(parseCompare(undefined)).toBe("previous");
  });

  it("has the wording in both languages", () => {
    for (const k of ["vsHijriYear", "compareWith", "comparePrevious", "compareHijriYear",
      "compareHijriShowing", "compareHijriNotSynced", "compareDaysDiffer", "compareSyncThat", "deckVsHijriYear",
      "deckNoComparisonHijri", "deckDaysDiffer"] as const) {
      expect(dict.ar[k]).toBeTruthy();
      expect(dict.en[k]).toBeTruthy();
    }
  });
});
