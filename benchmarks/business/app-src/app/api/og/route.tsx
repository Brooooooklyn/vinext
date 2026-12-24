import { ImageResponse } from "next/og";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

/** The preview card of a page when its link is shared. */
export function GET(request: NextRequest) {
  const title = (request.nextUrl.searchParams.get("title") ?? "Northwind Supply").slice(0, 100);

  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 72,
        color: "#f8fafc",
        backgroundColor: "#0f172a",
        backgroundImage: "linear-gradient(135deg, #0f172a 0%, #1e3a8a 100%)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", fontSize: 32 }}>
        <div
          style={{
            width: 56,
            height: 56,
            marginRight: 20,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 14,
            color: "#0f172a",
            backgroundColor: "#fbbf24",
          }}
        >
          N
        </div>
        Northwind Supply
      </div>
      <div style={{ display: "flex", fontSize: 92, lineHeight: 1.1, letterSpacing: -2 }}>
        {title}
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          fontSize: 28,
          color: "#cbd5e1",
        }}
      >
        <span>Gear that lasts, repaired for free</span>
        <span>northwind.example</span>
      </div>
    </div>,
    { width: 1200, height: 630 },
  );
}
