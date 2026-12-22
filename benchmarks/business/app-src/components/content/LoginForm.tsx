"use client";

import { useRouter } from "next/navigation";
import { type SubmitEvent, useState } from "react";

export function LoginForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, setPending] = useState(false);

  async function signIn(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
      });
      if (response.ok) {
        router.push("/account");
        // The client router may hold pages from before the session cookie was set.
        router.refresh();
        return;
      }
      setError(
        response.status === 401
          ? "The email address or the password is wrong."
          : "Signing in failed. Try again in a moment.",
      );
    } catch {
      setError("The store cannot be reached. Check your connection.");
    }
    setPending(false);
  }

  return (
    // "post" keeps the password out of the address bar if the form is sent before it is interactive.
    <form className="login-form" method="post" onSubmit={signIn} data-testid="login-form">
      <label className="field">
        <span>Email</span>
        <input className="input" name="email" type="email" autoComplete="username" required />
      </label>
      <label className="field">
        <span>Password</span>
        <input
          className="input"
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
      </label>
      {error ? (
        <p className="login-error" role="alert" data-testid="login-error">
          {error}
        </p>
      ) : null}
      <button type="submit" className="button" disabled={isPending}>
        {isPending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
