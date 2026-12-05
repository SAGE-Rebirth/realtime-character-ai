"use client";

/**
 * The public embed page: one agent on a stage, for visitors who are not signed in. A website shows
 * it in an <iframe>. The key in the address is publishable; the API decides what it may open.
 */
import type { EmbedInfo } from "@metaavatar/protocol";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import Stage from "@/components/Stage";
import { api } from "@/lib/api";
import s from "./embed.module.css";

/** The site showing this page in a frame, if any. The API checks it against the key's allowed sites. */
function parentSite(): string | undefined {
  if (window.self === window.top) return undefined;
  const fromBrowser = window.location.ancestorOrigins?.[0];
  if (fromBrowser) return fromBrowser;
  try {
    return document.referrer ? new URL(document.referrer).origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Options the embedding page passes after the "#" in the address (so they never reach a server
 * log): its accent colour, and a visitor token made by its own server.
 */
function frameOptions(): { accent?: string; token?: string } {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const accent = params.get("accent") ?? "";
  const token = params.get("token") ?? "";
  return {
    accent: /^#[0-9a-f]{6}$/i.test(accent) ? accent : undefined,
    token: /^eu_[\w-]+\.[\w-]+$/.test(token) ? token : undefined,
  };
}

/** Black or white, whichever reads better on the colour. */
function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return (r! * 299 + g! * 587 + b! * 114) / 1000 > 150 ? "#1d1a14" : "#ffffff";
}

export default function EmbedFrame() {
  const { key } = useParams<{ key: string }>();
  const [info, setInfo] = useState<EmbedInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const { accent } = frameOptions();
    if (accent) {
      document.documentElement.style.setProperty("--embed-accent", accent);
      document.documentElement.style.setProperty("--embed-accent-ink", inkOn(accent));
    }
    api
      .embedInfo(key, parentSite())
      .then((i) => {
        setInfo(i);
        document.title = i.name;
      })
      .catch((e: { code?: string; message: string }) =>
        setError(
          e.code === "site_not_allowed"
            ? "This assistant isn't set up for this website."
            : e.code === "unauthorized" || e.code === "not_published" || e.code === "not_found"
              ? "This assistant isn't available right now."
              : e.message,
        ),
      );
  }, [key]);

  const startSession = useCallback(() => {
    if (!info) throw new Error("not ready");
    return api.embedSession(info.agentId, key, parentSite(), frameOptions().token);
  }, [info, key]);

  if (error) {
    return (
      <main className={s.page}>
        <p className={s.message} role="alert">
          {error}
        </p>
      </main>
    );
  }
  if (!info) {
    return (
      <main className={s.page}>
        <p className={s.message} role="status">
          Loading…
        </p>
      </main>
    );
  }
  return (
    <main className={s.page}>
      <Stage agentId={info.agentId} version="published" agentName={info.name} avatar={info.avatar} framing={info.framing} variant="fill" startSession={startSession} />
    </main>
  );
}
