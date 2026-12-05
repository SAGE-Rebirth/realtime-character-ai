import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MetaAvatarClient, MetaAvatarError } from "./index";
import { frameUrl } from "./react";
import { createVisitorToken, verifySignature } from "./server";

function recorder(answer: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return answer(url, init);
  }) as typeof fetch;
  return { calls, fetchFn };
}

describe("browser client", () => {
  it("asks for the agent and starts its published version with the embed key, without cookies", async () => {
    const { calls, fetchFn } = recorder((url) =>
      Response.json(url.includes("/embed/info") ? { agentId: "ava", name: "Ava" } : { sessionId: "ses_1", livekitUrl: "ws://lk", token: "t" }, { status: url.includes("/sessions") ? 201 : 200 }),
    );
    const client = new MetaAvatarClient({ apiUrl: "https://api.example.com/", embedKey: "pk_abc", fetch: fetchFn });
    expect(await client.info()).toMatchObject({ agentId: "ava" });
    expect(await client.startSession("ava", { endUserToken: "eu_x.y" })).toMatchObject({ sessionId: "ses_1" });
    expect(calls[0]!.url).toBe("https://api.example.com/embed/info?key=pk_abc");
    expect(calls[1]!.url).toBe("https://api.example.com/sessions");
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({ agentId: "ava", version: "published", embedKey: "pk_abc", endUserToken: "eu_x.y" });
    expect(calls.every((c) => c.init?.credentials === "omit")).toBe(true);
  });

  it("refuses a secret key in the browser, and reports the API's reason when it says no", async () => {
    expect(() => new MetaAvatarClient({ apiUrl: "https://api.example.com", embedKey: "mak_secret" })).toThrow(/publishable/);
    const { fetchFn } = recorder(() => Response.json({ error: "site_not_allowed" }, { status: 403 }));
    const client = new MetaAvatarClient({ apiUrl: "https://api.example.com", embedKey: "pk_abc", fetch: fetchFn });
    await expect(client.info()).rejects.toMatchObject({ status: 403, code: "site_not_allowed" });
    const down = new MetaAvatarClient({
      apiUrl: "https://api.example.com",
      embedKey: "pk_abc",
      fetch: (async () => {
        throw new TypeError("network");
      }) as typeof fetch,
    });
    await expect(down.info()).rejects.toBeInstanceOf(MetaAvatarError);
  });
});

describe("server helpers", () => {
  it("makes a visitor token with the secret key", async () => {
    const { calls, fetchFn } = recorder(() => Response.json({ token: "eu_a.b", expiresAt: "2026-01-01T00:00:00.000Z" }, { status: 201 }));
    const got = await createVisitorToken({ apiUrl: "https://api.example.com", apiKey: "mak_k", endUser: "user-42", fetch: fetchFn });
    expect(got.token).toBe("eu_a.b");
    expect((calls[0]!.init?.headers as Record<string, string>).authorization).toBe("Bearer mak_k");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ endUser: "user-42", ttlMinutes: 60 });
    const refused = recorder(() => new Response("", { status: 401 }));
    await expect(createVisitorToken({ apiUrl: "https://api.example.com", apiKey: "bad", endUser: "u", fetch: refused.fetchFn })).rejects.toThrow(/401/);
  });

  it("accepts a request signed the way the platform signs, and nothing else", () => {
    const secret = "whsec_test";
    const body = JSON.stringify({ type: "session.ended", data: { sessionId: "ses_1" } });
    const now = 1_800_000_000_000;
    const timestamp = String(now / 1000);
    // The same scheme as `sign` in services/api/src/integrations.ts.
    const signature = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
    expect(verifySignature({ secret, body, timestamp, signature, now })).toBe(true);
    expect(verifySignature({ secret, body: `${body} `, timestamp, signature, now })).toBe(false);
    expect(verifySignature({ secret: "whsec_other", body, timestamp, signature, now })).toBe(false);
    expect(verifySignature({ secret, body, timestamp, signature: signature.replace(/.$/, "0"), now })).toBe(signature.endsWith("0"));
    // A captured request replayed ten minutes later is refused.
    expect(verifySignature({ secret, body, timestamp, signature, now: now + 600_000 })).toBe(false);
    expect(verifySignature({ secret, body, timestamp: undefined, signature, now })).toBe(false);
    expect(verifySignature({ secret, body, timestamp: "soon", signature, now })).toBe(false);
  });
});

describe("react frame", () => {
  it("keeps the colour and the visitor token after the #, out of server logs", () => {
    expect(frameUrl({ studioUrl: "https://studio.example.com/", embedKey: "pk_abc" })).toBe("https://studio.example.com/e/pk_abc");
    const url = frameUrl({ studioUrl: "https://studio.example.com", embedKey: "pk_abc", accent: "#0e7c66", userToken: "eu_a.b" });
    expect(url).toBe("https://studio.example.com/e/pk_abc#accent=%230e7c66&token=eu_a.b");
    expect(frameUrl({ studioUrl: "https://s.example", embedKey: "pk_abc", accent: "red" })).toBe("https://s.example/e/pk_abc");
  });
});
