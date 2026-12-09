/**
 * What the dashboard compares with (ADR-061): the period just before, or the same Hijri dates last year. Ramadan
 * moves about 11 days earlier each Gregorian year, so a season is only comparable with itself by its Hijri dates.
 */
export type CompareKey = "previous" | "hijri_year";
/** In the URL: absent = previous period, `cmp=hy` = same Hijri dates last year. */
export const parseCompare = (v: unknown): CompareKey => (v === "hy" ? "hijri_year" : "previous");
