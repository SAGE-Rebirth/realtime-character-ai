/**
 * Server SDK (Node): for your backend, never for a web page, because it uses secrets.
 *
 * - createVisitorToken: vouch for which of your users a visitor is, so an embedded agent's memory
 *   is tied to them and can't be claimed by someone else.
 * - verifySignature: check that a tool call or webhook really came from your workspace.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface VisitorTokenOptions {
  /** Address of the platform API. */
  apiUrl: string;
  /** A secret API key ("mak_...") from Studio's Settings. */
  apiKey: string;
  /** Your own stable id for the user. Use an internal id, not a name or an email. */
  endUser: string;
  /** How long the token works. Default 60 minutes. */
  ttlMinutes?: number;
  fetch?: typeof fetch;
}

/** Asks the platform for a visitor token. Pass it to the widget's `user-token` or the SDK's `endUserToken`. */
export async function createVisitorToken(options: VisitorTokenOptions): Promise<{ token: string; expiresAt: string }> {
  const res = await (options.fetch ?? fetch)(`${options.apiUrl.replace(/\/+$/, "")}/embed/tokens`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${options.apiKey}` },
    body: JSON.stringify({ endUser: options.endUser, ttlMinutes: options.ttlMinutes ?? 60 }),
  });
  if (!res.ok) throw new Error(`The platform refused to make a visitor token (${res.status}).`);
  return (await res.json()) as { token: string; expiresAt: string };
}

export interface SignedRequest {
  /** Your workspace's signing secret ("whsec_..."), from Studio: Embed and API. */
  secret: string;
  /** The request body exactly as received, before any JSON parsing. */
  body: string;
  /** The `x-metaavatar-timestamp` header. */
  timestamp: string | undefined;
  /** The `x-metaavatar-signature` header. */
  signature: string | undefined;
  /** How old a request may be, in seconds. Default 300. Older ones are refused (replays). */
  toleranceSec?: number;
  /** The current time in ms (tests). */
  now?: number;
}

/** True when the request was signed with your secret and is recent. */
export function verifySignature({ secret, body, timestamp, signature, toleranceSec = 300, now = Date.now() }: SignedRequest): boolean {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > toleranceSec) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`);
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
