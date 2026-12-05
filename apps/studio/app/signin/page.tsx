"use client";

/**
 * Sign in. On a brand-new workspace the same page creates the first account (the owner) instead;
 * after that, the owner adds people under Settings and this page only signs in.
 */
import { type FormEvent, useEffect, useState } from "react";
import { safeNext } from "@/components/Auth";
import { btn, Field, Notice, ui } from "@/components/ui";
import { api } from "@/lib/api";
import s from "./signin.module.css";

export default function SignInPage() {
  const [setup, setSetup] = useState<boolean | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enter = () => {
    const next = safeNext(new URLSearchParams(window.location.search).get("next"));
    window.location.replace(next);
  };

  useEffect(() => {
    document.title = "Sign in · MetaAvatar Studio";
    api
      .authStatus()
      .then((st) => (st.user ? enter() : setSetup(st.needsSetup)))
      .catch((e: Error) => {
        setError(e.message);
        setSetup(false);
      });
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (setup && password !== again) return setError("The two passwords don't match.");
    if (setup && password.length < 8) return setError("Use at least 8 characters for the password.");
    setBusy(true);
    setError(null);
    try {
      if (setup) await api.signUp(email, name, password);
      else await api.signIn(email, password);
      enter();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <main className={s.page}>
      <form className={s.card} onSubmit={submit} aria-busy={busy}>
        <div className={s.brand}>
          <svg width="30" height="30" viewBox="0 0 26 26" aria-hidden>
            <rect width="26" height="26" rx="7" fill="var(--stage-1)" />
            <ellipse cx="13" cy="19.5" rx="8" ry="2.6" fill="rgba(255,232,200,.35)" />
            <circle cx="13" cy="10.5" r="4.2" fill="#ffe2bd" />
          </svg>
          <span>MetaAvatar Studio</span>
        </div>
        {setup === null ? (
          <p role="status" className={s.lead}>
            One moment…
          </p>
        ) : (
          <>
            <h1 className={s.title}>{setup ? "Create your account" : "Sign in"}</h1>
            <p className={s.lead}>
              {setup
                ? "You're the first person here, so this account will own the workspace. You can add other people later under Settings."
                : "Use the email and password for this workspace."}
            </p>
            {error && <Notice error>{error}</Notice>}
            {setup && (
              <Field label="Your name" htmlFor="name">
                <input id="name" className={ui.input} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required maxLength={80} autoFocus />
              </Field>
            )}
            <Field label="Email" htmlFor="email">
              <input id="email" type="email" className={ui.input} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required maxLength={200} autoFocus={!setup} />
            </Field>
            <Field label="Password" htmlFor="password" help={setup ? "At least 8 characters. A few unrelated words work well." : undefined}>
              <input id="password" type="password" className={ui.input} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={setup ? "new-password" : "current-password"} required minLength={setup ? 8 : 1} maxLength={200} />
            </Field>
            {setup && (
              <Field label="Password again" htmlFor="again">
                <input id="again" type="password" className={ui.input} value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required maxLength={200} />
              </Field>
            )}
            <button type="submit" className={btn("primary")} disabled={busy}>
              {busy ? "One moment…" : setup ? "Create account" : "Sign in"}
            </button>
            {!setup && <p className={s.foot}>No account? Ask the workspace owner to add you under Settings.</p>}
          </>
        )}
      </form>
    </main>
  );
}
