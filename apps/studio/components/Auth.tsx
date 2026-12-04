"use client";

/**
 * Who is signed in. Wraps Studio: nothing inside renders until the API has confirmed a signed-in
 * person, and anyone else is sent to the sign-in page. The check that actually protects data is
 * in the API (every route refuses callers it doesn't know); this only decides what to show.
 */
import type { User } from "@metaavatar/protocol";
import { usePathname } from "next/navigation";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { api, SIGNED_OUT_EVENT } from "@/lib/api";
import { Notice, btn } from "./ui";

interface Auth {
  user: User;
  signOut: () => Promise<void>;
}
const AuthContext = createContext<Auth | null>(null);

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error("useAuth must be used inside AuthGate");
  return auth;
}

/** Where to come back to after signing in: only paths inside Studio. */
export function safeNext(raw: string | null): string {
  return raw && raw.startsWith("/") && !raw.startsWith("//") && !raw.startsWith("/signin") ? raw : "/";
}

export function AuthGate({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toSignIn = useCallback(() => {
    // A full page load, so nothing from the signed-in session stays in memory.
    window.location.replace(`/signin?next=${encodeURIComponent(window.location.pathname)}`);
  }, []);

  const check = useCallback(() => {
    setError(null);
    api
      .authStatus()
      .then((st) => (st.user ? setUser(st.user) : toSignIn()))
      .catch((e: Error) => setError(e.message));
  }, [toSignIn]);

  useEffect(check, [check]);
  useEffect(() => {
    window.addEventListener(SIGNED_OUT_EVENT, toSignIn);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, toSignIn);
  }, [toSignIn]);

  const signOut = useCallback(async () => {
    await api.signOut().catch(() => undefined);
    window.location.replace("/signin");
  }, []);

  if (!user) {
    return (
      <div style={{ minHeight: "100dvh", display: "grid", placeItems: "center", padding: 24 }} data-path={path}>
        {error ? (
          <div style={{ maxWidth: 440, display: "grid", gap: 12 }}>
            <Notice error>{error}</Notice>
            <button type="button" className={btn("primary")} onClick={check}>
              Try again
            </button>
          </div>
        ) : (
          <p role="status" style={{ color: "var(--ink-3)" }}>
            Opening Studio…
          </p>
        )}
      </div>
    );
  }
  return <AuthContext.Provider value={{ user, signOut }}>{children}</AuthContext.Provider>;
}
