import type { DbOrderRow, OrderRow } from "@/lib/types";
import { formatLabel } from "./format";

export type Status = OrderRow["payment"] | OrderRow["fulfillment"] | DbOrderRow["status"];

const TONES: Record<Status, "good" | "active" | "waiting" | "bad"> = {
  paid: "good",
  delivered: "good",
  packed: "active",
  shipped: "active",
  pending: "waiting",
  unfulfilled: "waiting",
  refunded: "bad",
  returned: "bad",
  failed: "bad",
};

export function StatusBadge({ status }: { status: Status }) {
  return <span className={`status status-${TONES[status]}`}>{formatLabel(status)}</span>;
}
