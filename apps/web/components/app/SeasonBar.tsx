import type { CompareKey, HijriShortcut } from "@/lib/seasons";

export interface SeasonBarProps {
  basePath: string;
  shortcuts: HijriShortcut[];
  /** The Hijri month on screen (`?h=`), if one was picked. */
  activeKey: string | null;
  compare: CompareKey;
  /** Query params kept by the month links (chart metric, comparison). */
  keepForMonths: Record<string, string>;
  /** Query params kept by the comparison links (the period, chart metric). */
  keepForCompare: Record<string, string>;
  labels: { hijriMonths: string; soFar: string; compareWith: string; previous: string; hijriYear: string };
}

/** Under the date range (ADR-061): Hijri month quick picks, and what the figures are compared with. */
export function SeasonBar({ basePath, shortcuts, activeKey, compare, keepForMonths, keepForCompare, labels }: SeasonBarProps) {
  const href = (q: Record<string, string>) => `${basePath}?${new URLSearchParams(q)}`;
  const { cmp: _drop, ...keepNoCmp } = keepForCompare;
  return (
    <div className="range-bar season-bar">
      <nav className="presets" aria-label={labels.hijriMonths}>
        <span className="presets-label muted">{labels.hijriMonths}</span>
        {shortcuts.map((s) => (
          <a key={s.key} href={href({ ...keepForMonths, h: s.key })} className={activeKey === s.key ? "preset active" : "preset"}
            aria-current={activeKey === s.key ? "true" : undefined}>
            {s.label}{s.partial ? ` ${labels.soFar}` : ""}
          </a>
        ))}
      </nav>
      <nav className="presets" aria-label={labels.compareWith}>
        <span className="presets-label muted">{labels.compareWith}</span>
        <a href={href(keepNoCmp)} className={compare === "previous" ? "preset active" : "preset"} aria-current={compare === "previous" ? "true" : undefined}>
          {labels.previous}
        </a>
        <a href={href({ ...keepNoCmp, cmp: "hy" })} className={compare === "hijri_year" ? "preset active" : "preset"}
          aria-current={compare === "hijri_year" ? "true" : undefined}>
          {labels.hijriYear}
        </a>
      </nav>
    </div>
  );
}
