/**
 * Hijri dates in the Umm al-Qura calendar (Saudi Arabia's official calendar), from "YYYY-MM-DD" Gregorian dates.
 * Uses the runtime's ICU data (Node and browsers ship it); Western digits like the rest of GLIO. Display only:
 * GLIO stores, syncs and reports by Gregorian date.
 */

import { addDays } from "./dates.ts";

export type HijriLang = "ar" | "en";

const LOCALE: Record<HijriLang, string> = { ar: "ar-SA-u-ca-islamic-umalqura-nu-latn", en: "en-GB-u-ca-islamic-umalqura" };
const ERA: Record<HijriLang, string> = { ar: "هـ", en: "AH" };

interface HijriParts { day: number; month: string; year: number }

function parts(iso: string, lang: HijriLang): HijriParts {
  // Noon UTC: the calendar date never shifts with a timezone.
  const p = new Intl.DateTimeFormat(LOCALE[lang], { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" })
    .formatToParts(new Date(`${iso.slice(0, 10)}T12:00:00Z`));
  const get = (type: string) => p.find((x) => x.type === type)?.value ?? "";
  return { day: Number(get("day")), month: get("month"), year: Number(get("year")) };
}

/** "28 جمادى الآخرة 1448 هـ" / "28 Jumada II 1448 AH". */
export function hijriDate(iso: string, lang: HijriLang): string {
  const h = parts(iso, lang);
  return `${h.day} ${h.month} ${h.year} ${ERA[lang]}`;
}

/** "28 جمادى الآخرة" / "28 Jumada II": day and month, for tables. */
export function hijriDayMonth(iso: string, lang: HijriLang): string {
  const h = parts(iso, lang);
  return `${h.day} ${h.month}`;
}

/** A period, sharing the month and year where they are the same: "1 – 29 Jumada II 1448 AH". */
export function hijriPeriod(from: string, to: string, lang: HijriLang): string {
  const a = parts(from, lang);
  const b = parts(to, lang);
  const end = `${b.day} ${b.month} ${b.year} ${ERA[lang]}`;
  if (from === to) return end;
  if (a.year === b.year && a.month === b.month) return `${a.day} – ${end}`;
  if (a.year === b.year) return `${a.day} ${a.month} – ${end}`;
  return `${a.day} ${a.month} ${a.year} – ${end}`;
}

/** A Hijri calendar date as numbers: month 1 = Muharram, 9 = Ramadan, 12 = Dhu al-Hijjah. */
export interface HijriYmd { y: number; m: number; d: number }

const NUMERIC = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura-nu-latn", { timeZone: "UTC", day: "numeric", month: "numeric", year: "numeric" });

/** The Umm al-Qura date of a Gregorian day. */
export function hijriYmd(iso: string): HijriYmd {
  const p = NUMERIC.formatToParts(new Date(`${iso.slice(0, 10)}T12:00:00Z`));
  const get = (type: string) => Number(p.find((x) => x.type === type)?.value);
  return { y: get("year"), m: get("month"), d: get("day") };
}

const EPOCH_MS = Date.UTC(622, 6, 16); // 1 Muharram 1 AH, roughly; only a starting guess

/** The Gregorian day of a Hijri date, or null when that month has no such day (day 30 of a 29-day month). */
export function gregorianOfHijri(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d) || m < 1 || m > 12 || d < 1 || d > 30) return null;
  // Mean lengths put the guess within a couple of days; then look for the exact day.
  const guess = new Date(EPOCH_MS + Math.round((y - 1) * 354.36667 + (m - 1) * 29.530589 + (d - 1)) * 86_400_000)
    .toISOString().slice(0, 10);
  for (const off of [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5]) {
    const g = addDays(guess, off);
    const h = hijriYmd(g);
    if (h.y === y && h.m === m && h.d === d) return g;
  }
  return null;
}

/** First and last Gregorian day of a Hijri month. */
export function hijriMonthRange(y: number, m: number): { from: string; to: string } {
  const from = gregorianOfHijri(y, m, 1);
  const next = m === 12 ? gregorianOfHijri(y + 1, 1, 1) : gregorianOfHijri(y, m + 1, 1);
  if (!from || !next) throw new Error(`No Umm al-Qura dates for ${y}-${m}`);
  return { from, to: addDays(next, -1) };
}

/** "Ramadan 1447 AH" / "رمضان 1447 هـ". */
export function hijriMonthName(y: number, m: number, lang: HijriLang): string {
  const h = parts(hijriMonthRange(y, m).from, lang);
  return `${h.month} ${h.year} ${ERA[lang]}`;
}

const isLastOfMonth = (iso: string) => hijriYmd(addDays(iso, 1)).d === 1;

/**
 * The same Hijri dates one Hijri year earlier: Ramadan 1447 -> Ramadan 1446, about 11 days earlier in the Gregorian
 * calendar each year. A month's last day maps to the earlier year's last day of that month (months have 29 or 30 days).
 */
export function sameHijriDatesYearBefore(from: string, to: string): { from: string; to: string } {
  const shift = (iso: string, end: boolean): string => {
    const h = hijriYmd(iso);
    if (end && isLastOfMonth(iso)) return hijriMonthRange(h.y - 1, h.m).to;
    return gregorianOfHijri(h.y - 1, h.m, h.d) ?? gregorianOfHijri(h.y - 1, h.m, 29)!;
  };
  return { from: shift(from, false), to: shift(to, true) };
}
