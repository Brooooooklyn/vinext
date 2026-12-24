import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { formatCount, formatDate, formatLabel } from "@/components/admin/format";
import "@/components/content/content.css";
import { USER_ID_HEADER } from "@/lib/auth";
import { fetchUser } from "@/lib/backend";

export const metadata: Metadata = { title: "Your account" };

export default async function AccountPage() {
  // proxy.ts has verified the session and sets this header.
  const userId = (await headers()).get(USER_ID_HEADER);
  if (!userId) redirect("/login");

  const user = await fetchUser(userId, { cache: "no-store" });
  if (!user) notFound();
  const { address, preferences } = user;

  return (
    <div className="container page content" data-testid="account-page">
      <header className="page-header">
        <h1 data-testid="account-name">{user.name}</h1>
        <p>
          {formatLabel(user.tier)} member since {formatDate(user.memberSince)}
        </p>
      </header>
      <div className="account-grid">
        <section className="panel">
          <h2>Contact</h2>
          <dl>
            <dt>Email</dt>
            <dd>{user.email}</dd>
            <dt>Phone</dt>
            <dd>{user.phone}</dd>
          </dl>
        </section>
        <section className="panel">
          <h2>Shipping address</h2>
          <address>
            {address.line1}
            <br />
            {address.city}, {address.region} {address.postalCode}
            <br />
            {address.country}
          </address>
        </section>
        <section className="panel">
          <h2>Preferences</h2>
          <dl>
            <dt>Newsletter</dt>
            <dd>{preferences.newsletter ? "On" : "Off"}</dd>
            <dt>SMS alerts</dt>
            <dd>{preferences.smsAlerts ? "On" : "Off"}</dd>
            <dt>Language</dt>
            <dd>{preferences.language}</dd>
            <dt>Currency</dt>
            <dd>{preferences.currency}</dd>
          </dl>
        </section>
        <section className="panel">
          <h2>Loyalty</h2>
          <p className="panel-figure">{formatCount(user.loyaltyPoints)} points</p>
          <h3>Recent orders</h3>
          <ul>
            {user.recentOrderIds.map((id) => (
              <li key={id}>#{id}</li>
            ))}
          </ul>
          <Link href="/orders">See all orders</Link>
        </section>
      </div>
    </div>
  );
}
