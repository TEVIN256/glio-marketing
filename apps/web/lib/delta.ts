import { addDays, daysInclusive } from "@glio/core";

// The exact change calculation lives in @glio/reports (shared with report emails, ADR-062).
export { type Delta, type Direction, UP_IS_GOOD, figureDelta, figureRational } from "@glio/reports";

export interface Period { from: string; to: string }

/** The period of equal length just before `p`. */
export function previousPeriod(p: Period): Period {
  const days = daysInclusive(p.from, p.to);
  return { from: addDays(p.from, -days), to: addDays(p.from, -1) };
}

export type PresetKey = "7d" | "14d" | "30d" | "90d" | "mtd" | "lastm";
export const PRESET_KEYS: PresetKey[] = ["7d", "14d", "30d", "90d", "mtd", "lastm"];

/** Date presets ending yesterday (today is incomplete), in the dashboard's timezone. */
export function presetPeriod(key: PresetKey, today: string): Period {
  const yesterday = addDays(today, -1);
  const lastN = (n: number) => ({ from: addDays(yesterday, -(n - 1)), to: yesterday });
  switch (key) {
    case "7d": return lastN(7);
    case "14d": return lastN(14);
    case "30d": return lastN(30);
    case "90d": return lastN(90);
    case "mtd": {
      const first = `${today.slice(0, 8)}01`;
      return first > yesterday ? { from: first, to: first } : { from: first, to: yesterday };
    }
    case "lastm": {
      const to = addDays(`${today.slice(0, 8)}01`, -1);
      return { from: `${to.slice(0, 8)}01`, to };
    }
  }
}

/** Which preset (if any) a period equals, for highlighting the active one. */
export function matchPreset(p: Period, today: string): PresetKey | null {
  return PRESET_KEYS.find((k) => {
    const q = presetPeriod(k, today);
    return q.from === p.from && q.to === p.to;
  }) ?? null;
}
