import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminShell } from "@/components/admin/AdminShell";
import { RefreshButton } from "@/components/admin/RefreshButton";
import { WidgetCard, WidgetSkeleton } from "@/components/admin/WidgetCard";
import type { WidgetName } from "@/lib/types";

export const metadata: Metadata = {
  title: "Dashboard",
  robots: { index: false },
};

// Live figures: never prerender or cache this page.
export const dynamic = "force-dynamic";

const WIDGETS: { name: WidgetName; title: string }[] = [
  { name: "revenue", title: "Net revenue" },
  { name: "orders", title: "Orders" },
  { name: "traffic", title: "Sessions" },
  { name: "alerts", title: "Open alerts" },
];

export default function DashboardPage() {
  return (
    <AdminShell
      title="Dashboard"
      description="How the store is doing today."
      actions={<RefreshButton />}
      testId="dashboard-page"
    >
      <div className="widget-grid">
        {WIDGETS.map(({ name, title }) => (
          // Every widget arrives when its own service has answered.
          <Suspense key={name} fallback={<WidgetSkeleton title={title} />}>
            <WidgetCard name={name} />
          </Suspense>
        ))}
      </div>
    </AdminShell>
  );
}
