import type { ReactNode } from "react";
import { AdminNav } from "./AdminNav";
import "./admin.css";
import "./status.css";

/** The frame of the back-office pages: navigation, title, and the page's own controls. */
export function AdminShell({
  title,
  description,
  actions,
  testId,
  children,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
  testId: string;
  children: ReactNode;
}) {
  return (
    <div className="container page admin" data-testid={testId}>
      <AdminNav />
      <header className="admin-header">
        <div>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        {actions}
      </header>
      {children}
    </div>
  );
}
