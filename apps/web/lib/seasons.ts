import { addDays, hijriMonthName, hijriMonthRange, hijriYmd } from "@glio/core";
import type { Period } from "./delta";

/**
 * Hijri months on the dashboard and the "same Hijri dates last year" comparison (ADR-061). Ramadan moves about
 * 11 days earlier each Gregorian year, so a season is only comparable with itself by its Hijri dates.
 * Periods are still Gregorian days in Riyadh time; these helpers only choose them.
 */

export type CompareKey = "previous" | "hijri_year";
/** In the URL: absent = previous period, `cmp=hy` = same Hijri dates last year. */
export const parseCompare = (v: unknown): CompareKey => (v === "hy" ? "hijri_year" : "previous");

const KEY = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** "1447-09" (Ramadan 1447) -> { y, m }, for `?h=` in the URL. */
export function parseHijriMonthKey(v: unknown): { y: number; m: number } | null {
  const k = typeof v === "string" ? KEY.exec(v) : null;
  if (!k) return null;
  const y = Number(k[1]);
  return y >= 1400 && y <= 1500 ? { y, m: Number(k[2]) } : null;
}

export const hijriMonthKey = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

/** A Hijri month as a dashboard period, up to yesterday (today isn't finished); null if it hasn't started by then. */
export function hijriMonthPeriod(y: number, m: number, today: string): (Period & { partial: boolean }) | null {
  const yesterday = addDays(today, -1);
  let r: Period;
  try {
    r = hijriMonthRange(y, m);
  } catch {
    return null;
  }
  if (r.from > yesterday) return null;
  return r.to > yesterday ? { from: r.from, to: yesterday, partial: true } : { ...r, partial: false };
}

export interface HijriShortcut { key: string; label: string; period: Period; partial: boolean }

/**
 * Quick picks: this Hijri month so far, the two before it, and the latest Ramadan and Dhu al-Hijjah (Hajj and
 * Eid al-Adha) that have started, newest first.
 */
export function hijriShortcuts(today: string, lang: "ar" | "en"): HijriShortcut[] {
  const cur = hijriYmd(addDays(today, -1));
  const back = (n: number) => {
    const i = cur.y * 12 + (cur.m - 1) - n;
    return { y: Math.floor(i / 12), m: (i % 12) + 1 };
  };
  const wanted = [back(0), back(1), back(2), { y: cur.m >= 9 ? cur.y : cur.y - 1, m: 9 }, { y: cur.m >= 12 ? cur.y : cur.y - 1, m: 12 }];
  const seen = new Set<string>();
  const out: HijriShortcut[] = [];
  for (const { y, m } of wanted) {
    const key = hijriMonthKey(y, m);
    const p = seen.has(key) ? null : hijriMonthPeriod(y, m, today);
    seen.add(key);
    if (p) out.push({ key, label: hijriMonthName(y, m, lang), period: { from: p.from, to: p.to }, partial: p.partial });
  }
  return out.sort((a, b) => (a.period.from < b.period.from ? 1 : -1));
}
