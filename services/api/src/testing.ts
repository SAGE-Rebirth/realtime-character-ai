/** Helpers for tests: an app that is already signed in, and the worker's view of a conversation. */
import type { Hono } from "hono";
import { type ApiConfig, deriveServiceToken } from "./app";

export const TEST_ORIGIN = "http://localhost:3100";
export const OWNER = { email: "owner@example.com", name: "Olive Owner", password: "correct horse battery" };

type App = Pick<Hono, "request">;

/** The session cookie from a sign-up or sign-in response, ready to send back. */
export function cookieOf(res: Response): string {
  return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

/** Creates the owner account and returns the app with every request sent as that person. */
export async function signedIn<T extends App>(app: T): Promise<T & { cookie: string; raw: T }> {
  const res = await app.request("/auth/signup", {
    method: "POST",
    body: JSON.stringify(OWNER),
    headers: { "content-type": "application/json", origin: TEST_ORIGIN },
  });
  if (res.status !== 201) throw new Error(`test sign-up failed: ${res.status}`);
  const cookie = cookieOf(res);
  const request = ((input: string, init: RequestInit = {}) =>
    app.request(input, { ...init, headers: { cookie, origin: TEST_ORIGIN, ...(init.headers as Record<string, string>) } })) as T["request"];
  return { ...app, request, cookie, raw: app };
}

/** What the worker collects for a conversation: the agent's settings and the visitor's notes. */
export async function sessionSettings(app: App, cfg: ApiConfig, sessionId: string) {
  const res = await app.request(`/internal/sessions/${sessionId}`, {
    headers: { authorization: `Bearer ${deriveServiceToken(cfg.livekitApiSecret)}` },
  });
  if (res.status !== 200) throw new Error(`no settings for ${sessionId}: ${res.status}`);
  return (await res.json()) as { agent: { id: string; memory: boolean; knowledge: string[] }; endUser?: string; memories?: string[] };
}
