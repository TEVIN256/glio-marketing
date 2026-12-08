import { hijriDate, hijriDayMonth, hijriPeriod } from "@glio/core";
import { riyadhDateTime } from "./sync-status";

/**
 * How dates are shown (ADR-060): Gregorian (default), Gregorian with the Hijri date, or Hijri. Each person's choice,
 * kept in a cookie like the language. Display only: GLIO stores, syncs and reports by Gregorian date in Riyadh time.
 * Plain module: no server imports.
 */
export type CalendarPref = "gregorian" | "both" | "hijri";
export const CALENDARS: CalendarPref[] = ["gregorian", "both", "hijri"];
export const CAL_COOKIE = "glio_cal";

export function parseCalendar(v: unknown): CalendarPref {
  return v === "both" || v === "hijri" ? v : "gregorian";
}

type Lang = "ar" | "en";

/** A moment, in Riyadh time: "2026-12-08 14:05", "2026-12-08 14:05 (28 Jumada II 1448 AH)", or "28 Jumada II 1448 AH 14:05". */
export function dateTimeLabel(iso: string, lang: Lang, cal: CalendarPref): string {
  const g = riyadhDateTime(iso);
  if (cal === "gregorian") return g;
  const h = hijriDate(g.slice(0, 10), lang);
  return cal === "both" ? `${g} (${h})` : `${h} ${g.slice(11)}`;
}

/** A calendar day ("YYYY-MM-DD"). */
export function dayLabel(date: string, lang: Lang, cal: CalendarPref): string {
  if (cal === "gregorian") return date;
  const h = hijriDate(date, lang);
  return cal === "both" ? `${date} (${h})` : h;
}

/** A short day for tables: the Hijri day and month, or null when Hijri isn't shown. */
export function hijriShort(date: string, lang: Lang, cal: CalendarPref): string | null {
  return cal === "gregorian" ? null : hijriDayMonth(date, lang);
}

/** A period: "2026-11-01 → 2026-11-30", with the Hijri period after it, or the Hijri period alone. */
export function periodLabel(from: string, to: string, lang: Lang, cal: CalendarPref): string {
  const g = `${from} → ${to}`;
  if (cal === "gregorian") return g;
  const h = hijriPeriod(from, to, lang);
  return cal === "both" ? `${g} (${h})` : h;
}

/** Formatters bound to one person's language and calendar. */
export function dateFormat(lang: Lang, cal: CalendarPref) {
  return {
    cal,
    dt: (iso: string) => dateTimeLabel(iso, lang, cal),
    day: (date: string) => dayLabel(date, lang, cal),
    hijri: (date: string) => hijriShort(date, lang, cal),
    period: (from: string, to: string) => periodLabel(from, to, lang, cal),
  };
}
export type DateFormat = ReturnType<typeof dateFormat>;
