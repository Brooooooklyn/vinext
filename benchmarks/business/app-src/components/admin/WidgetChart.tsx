import type { Widget } from "@/lib/types";
import { formatDate } from "./format";

const WIDTH = 252;
const HEIGHT = 56;
const GAP = 2;

/** Daily values as bars, with the latest day in the accent colour. Hovering a bar shows its value. */
export function WidgetChart({
  series,
  format,
  label,
}: {
  series: Widget["series"];
  format: (value: number) => string;
  label: string;
}) {
  const max = Math.max(1, ...series.map(({ value }) => value));
  const step = WIDTH / series.length;
  return (
    <svg
      className="widget-chart"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={`${label} per day, at most ${format(max)}`}
    >
      {series.map(({ date, value }, index) => {
        const height = Math.max(1, Math.round((value / max) * HEIGHT));
        return (
          <rect
            key={date}
            className={index === series.length - 1 ? "latest" : undefined}
            x={index * step}
            y={HEIGHT - height}
            width={step - GAP}
            height={height}
            rx={2}
          >
            <title>{`${formatDate(date)}: ${format(value)}`}</title>
          </rect>
        );
      })}
    </svg>
  );
}
