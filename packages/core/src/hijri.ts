/**
 * Hijri dates in the Umm al-Qura calendar (Saudi Arabia's official calendar), from "YYYY-MM-DD" Gregorian dates.
 * Uses the runtime's ICU data (Node and browsers ship it); Western digits like the rest of GLIO. Display only:
 * GLIO stores, syncs and reports by Gregorian date.
 */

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
