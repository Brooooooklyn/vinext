import { formatLabel } from "@/components/admin/format";
import type { Badge } from "@/lib/types";

export function ProductBadge({ badge }: { badge: Badge | null }) {
  return badge ? <span className={`badge badge-${badge}`}>{formatLabel(badge)}</span> : null;
}
