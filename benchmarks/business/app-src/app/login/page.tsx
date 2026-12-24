import type { Metadata } from "next";
import { LoginForm } from "@/components/content/LoginForm";
import "@/components/content/content.css";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    <div className="container page content login" data-testid="login-page">
      <header className="page-header">
        <h1>Sign in</h1>
        <p>See your orders, addresses and loyalty points.</p>
      </header>
      <LoginForm />
    </div>
  );
}
