import type { CompareKey } from "@/lib/seasons";

export interface CompareBarProps {
  basePath: string;
  compare: CompareKey;
  /** Query params to keep (the period, chart metric). */
  keep: Record<string, string>;
  labels: { compareWith: string; previous: string; hijriYear: string };
}

/** Under the date range (ADR-061): what the figures are compared with. */
export function CompareBar({ basePath, compare, keep, labels }: CompareBarProps) {
  const { cmp: _drop, ...rest } = keep;
  const href = (q: Record<string, string>) => `${basePath}?${new URLSearchParams(q)}`;
  const link = (key: CompareKey, q: Record<string, string>, label: string) => (
    <a href={href(q)} className={compare === key ? "preset active" : "preset"} aria-current={compare === key ? "true" : undefined}>{label}</a>
  );
  return (
    <div className="range-bar">
      <nav className="presets" aria-label={labels.compareWith}>
        <span className="presets-label muted">{labels.compareWith}</span>
        {link("previous", rest, labels.previous)}
        {link("hijri_year", { ...rest, cmp: "hy" }, labels.hijriYear)}
      </nav>
    </div>
  );
}
