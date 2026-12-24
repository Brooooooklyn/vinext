import { fetchWidget } from "@/lib/backend";
import type { Widget, WidgetName } from "@/lib/types";
import { formatCount, formatDate, formatDollars } from "./format";
import { WidgetChart } from "./WidgetChart";

export async function WidgetCard({ name }: { name: WidgetName }) {
  const widget = await fetchWidget(name, { cache: "no-store" });
  const format = widget.unit === "USD" ? formatDollars : formatCount;
  const since = widget.series.at(0)?.date;

  return (
    <article className="widget" data-testid={`widget-${name}`}>
      <h2>{widget.title}</h2>
      <p className="widget-value">
        <strong>{format(widget.value)}</strong>
        <Change widget={widget} />
      </p>
      <WidgetChart series={widget.series} format={format} label={widget.title} />
      {since ? <p className="widget-range">Daily since {formatDate(since)}</p> : null}
      <table className="widget-breakdown">
        <tbody>
          {widget.breakdown.map(({ label, value }) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td className="numeric">{format(value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </article>
  );
}

function Change({ widget }: { widget: Widget }) {
  const { changePercent } = widget;
  // More open alerts are bad news. More of anything else is good news.
  const isGood = widget.name === "alerts" ? changePercent < 0 : changePercent > 0;
  const tone = changePercent === 0 ? "flat" : isGood ? "good" : "bad";
  const arrow = changePercent === 0 ? "" : changePercent > 0 ? "▲ " : "▼ ";
  return (
    <span className={`widget-change widget-change-${tone}`}>
      {arrow}
      {Math.abs(changePercent)}% vs. last week
    </span>
  );
}

/** Holds the place of a widget until its data arrives. */
export function WidgetSkeleton({ title }: { title: string }) {
  return (
    <div className="widget widget-skeleton" role="status" aria-label={`Loading ${title}`}>
      <span className="skeleton-line skeleton-title" />
      <span className="skeleton-line skeleton-value" />
      <span className="skeleton-line skeleton-chart" />
      <span className="skeleton-line" />
      <span className="skeleton-line" />
    </div>
  );
}
