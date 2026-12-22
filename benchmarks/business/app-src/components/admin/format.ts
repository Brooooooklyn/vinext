// The locale and the time zone are fixed, so that every server renders the same text.
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const wholeMoney = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const integer = new Intl.NumberFormat("en-US");
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const dateTime = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

/** Integer cents as "$1,234.50". */
export const formatCents = (cents: number) => money.format(cents / 100);
/** Dollars as "$1,235". */
export const formatDollars = (dollars: number) => wholeMoney.format(dollars);
export const formatCount = (count: number) => integer.format(count);
/** "Nov 30, 2026" */
export const formatDate = (value: string | Date) => date.format(new Date(value));
/** "Nov 30, 11:59" */
export const formatDateTime = (value: string | Date) => dateTime.format(new Date(value));
/** "low-stock" as "Low stock". */
export const formatLabel = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1).replaceAll("-", " ");
