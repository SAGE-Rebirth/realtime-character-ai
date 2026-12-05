"use client";

/**
 * Embed keys: publishable keys that put one agent's published version on a website. Used on the
 * workspace's "Embed and API" page (all agents) and in an agent's Embed panel (that agent).
 */
import type { AgentSummary, EmbedKey } from "@metaavatar/protocol";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api, timeAgo } from "@/lib/api";
import s from "./embed.module.css";
import { btn, Field, Notice, Tag, ui } from "./ui";
import { useUndo } from "./Undo";

/** The floating "talk to us" button: two lines of HTML a site owner pastes before </body>. */
export function snippet(key: string, origin: string): string {
  return `<script src="${origin}/widget.js" async></script>\n<meta-avatar embed-key="${key}" label="Talk to us"></meta-avatar>`;
}

/** The agent placed directly in the page, at a size the site owner chooses. */
export function frameSnippet(key: string, origin: string): string {
  return `<iframe src="${origin}/e/${key}" allow="microphone; camera; display-capture; autoplay" title="Talk to our assistant" style="width:380px;height:600px;border:0;border-radius:16px"></iframe>`;
}

function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={btn("default", true)}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
    >
      {copied ? "Copied" : label}
    </button>
  );
}

export default function EmbedKeys({ agentId }: { agentId?: string }) {
  const offerUndo = useUndo();
  const [keys, setKeys] = useState<EmbedKey[] | null>(null);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [chosen, setChosen] = useState(agentId ?? "");
  const [sites, setSites] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  const load = useCallback(() => {
    api
      .embedKeys(agentId)
      .then(setKeys)
      .catch((e: Error) => setError(e.message));
  }, [agentId]);
  useEffect(() => {
    load();
    api
      .agents()
      .then((list) => {
        setAgents(list);
        setChosen((c) => c || list.find((a) => a.publishedVersion !== null)?.id || list[0]?.id || "");
      })
      .catch(() => undefined);
  }, [load]);

  const agent = (id: string) => agents.find((a) => a.id === id);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      const origins = sites.split(/[\s,]+/).filter(Boolean);
      await api.createEmbedKey(chosen, origins);
      setSites("");
      load();
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };
  const remove = (key: EmbedKey) => {
    setHidden((h) => new Set([...h, key.id]));
    offerUndo({
      message: "Embed removed. Pages using it will stop working.",
      undo: () => setHidden((h) => new Set([...h].filter((id) => id !== key.id))),
      commit: async () => {
        await api.removeEmbedKey(key.id);
        load();
      },
      onError: (e) => setError(e.message),
    });
  };

  const shown = (keys ?? []).filter((k) => !hidden.has(k.id));
  return (
    <div className={s.wrap}>
      {error && <Notice error>{error}</Notice>}
      {keys && shown.length === 0 && <p className={ui.help}>No embeds yet. Create one below, then paste its code into your page.</p>}
      {shown.map((k) => {
        const a = agent(k.agentId);
        return (
          <article key={k.id} className={s.card}>
            <header className={s.head}>
              <div className={s.headMain}>
                <strong>{a?.name ?? k.agentId}</strong>
                <span className={ui.help}>
                  {k.origins.length ? `Only on ${k.origins.join(", ")}` : "Works on any website"} · created {timeAgo(k.createdAt)}
                </span>
              </div>
              {a && a.publishedVersion === null && <Tag tone="warn">Not published yet</Tag>}
              <button type="button" className={btn("quiet", true)} onClick={() => remove(k)}>
                Remove
              </button>
            </header>
            <pre className={s.code}>
              <code>{snippet(k.key, origin)}</code>
            </pre>
            <div className={s.actions}>
              <Copy text={snippet(k.key, origin)} label="Copy button code" />
              <Copy text={frameSnippet(k.key, origin)} label="Copy in-page code" />
              <a className={btn("quiet", true)} href={`/e/${k.key}`} target="_blank" rel="noreferrer">
                Open preview
              </a>
            </div>
            {a && a.publishedVersion === null && (
              <p className={ui.help}>
                Visitors get the published version, and this agent has none yet. <Link href={`/agents/${k.agentId}/versions`}>Publish it</Link> to make the embed work.
              </p>
            )}
          </article>
        );
      })}

      <form className={s.form} onSubmit={create}>
        <h3 className={s.formTitle}>New embed</h3>
        {!agentId && (
          <Field label="Agent" htmlFor="embed-agent">
            <select id="embed-agent" className={ui.select} value={chosen} onChange={(e) => setChosen(e.target.value)} required>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.publishedVersion === null ? " (not published)" : ""}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field
          label="Websites allowed to show it"
          htmlFor="embed-sites"
          help="One address per line, for example https://www.example.com. Leave empty to allow any website (fine for testing)."
        >
          <textarea id="embed-sites" className={ui.textarea} rows={2} value={sites} onChange={(e) => setSites(e.target.value)} placeholder="https://www.example.com" />
        </Field>
        <div>
          <button type="submit" className={btn("primary")} disabled={busy || !chosen}>
            {busy ? "Creating…" : "Create embed"}
          </button>
        </div>
      </form>
    </div>
  );
}
