import { describe, expect, it } from "vitest";
import { CALENDARS, dateFormat, dateTimeLabel, dayLabel, hijriShort, parseCalendar, periodLabel } from "@/lib/dates";
import { dict } from "@/lib/i18n";

/** Date display option (ADR-060): Gregorian by default, Gregorian with Hijri, or Hijri. Display only. */
describe("date display", () => {
  it("reads the setting safely and defaults to Gregorian", () => {
    expect(parseCalendar("both")).toBe("both");
    expect(parseCalendar("hijri")).toBe("hijri");
    expect(parseCalendar(undefined)).toBe("gregorian");
    expect(parseCalendar("islamic")).toBe("gregorian");
    expect(CALENDARS).toEqual(["gregorian", "both", "hijri"]);
  });

  it("formats a moment in Riyadh time, taking the Hijri date from the Riyadh day", () => {
    const iso = "2026-12-08T11:05:00Z"; // 14:05 in Riyadh
    expect(dateTimeLabel(iso, "en", "gregorian")).toBe("2026-12-08 14:05");
    expect(dateTimeLabel(iso, "en", "both")).toBe("2026-12-08 14:05 (28 Jumada II 1448 AH)");
    expect(dateTimeLabel(iso, "ar", "hijri")).toBe("28 جمادى الآخرة 1448 هـ 14:05");
    // 22:30 UTC is already the next day in Riyadh (UTC+3): both calendars move together.
    expect(dateTimeLabel("2026-12-08T22:30:00Z", "en", "both")).toBe("2026-12-09 01:30 (29 Jumada II 1448 AH)");
  });

  it("formats days and periods", () => {
    expect(dayLabel("2026-12-08", "en", "gregorian")).toBe("2026-12-08");
    expect(dayLabel("2026-12-08", "en", "both")).toBe("2026-12-08 (28 Jumada II 1448 AH)");
    expect(dayLabel("2026-12-08", "en", "hijri")).toBe("28 Jumada II 1448 AH");
    expect(hijriShort("2026-12-08", "en", "gregorian")).toBeNull();
    expect(hijriShort("2026-12-08", "ar", "both")).toBe("28 جمادى الآخرة");
    expect(periodLabel("2026-11-11", "2026-12-08", "en", "gregorian")).toBe("2026-11-11 → 2026-12-08");
    expect(periodLabel("2026-11-11", "2026-12-08", "en", "both")).toBe("2026-11-11 → 2026-12-08 (1 – 28 Jumada II 1448 AH)");
    expect(periodLabel("2026-11-11", "2026-12-08", "en", "hijri")).toBe("1 – 28 Jumada II 1448 AH");
    const df = dateFormat("en", "both");
    expect(df.cal).toBe("both");
    expect(df.day("2026-12-08")).toBe(dayLabel("2026-12-08", "en", "both"));
  });

  it("has the setting's wording in both languages", () => {
    for (const k of ["datesTitle", "datesIntro", "calendarGregorian", "calendarBoth", "calendarHijri", "datesNote", "datesSave", "datesSaved"] as const) {
      expect(dict.ar[k]).toBeTruthy();
      expect(dict.en[k]).toBeTruthy();
    }
  });
});
