"use client";

/** What this agent can do besides talking: built-in actions, the workspace's tools, connectors, and seeing. */
import type { AgentAction, Connector, ToolDef } from "@metaavatar/protocol";
import Link from "next/link";
import { useEffect, useState } from "react";
import { btn, Notice, Section, Tag, Toggle, ui } from "@/components/ui";
import { api } from "@/lib/api";
import { useEditor } from "../editor";
import k from "../../../knowledge/knowledge.module.css";

const ACTIONS: { id: AgentAction; label: string; help: string }[] = [
  {
    id: "show_card",
    label: "Show cards on screen",
    help: "The agent can put a short note, a few choices to pick from, or a link next to the avatar. Good for steps, addresses and quick quizzes.",
  },
  {
    id: "handoff_to_human",
    label: "Ask for a person",
    help: "When a visitor needs a person, the agent sends the request to your webhook (set under Embed and API). Without a webhook, it tells the visitor honestly that it can't.",
  },
  {
    id: "end_session",
    label: "End the conversation",
    help: "The agent says goodbye and closes the conversation when the visitor is done, instead of waiting in silence.",
  },
];

export default function ToolsPanel() {
  const { draft, update } = useEditor();
  const [tools, setTools] = useState<ToolDef[] | null>(null);
  const [connectors, setConnectors] = useState<Connector[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const kids = draft.audience === "kids";

  useEffect(() => {
    api.tools().then(setTools).catch((e: Error) => setError(e.message));
    api.connectors().then(setConnectors).catch((e: Error) => setError(e.message));
  }, []);

  const toggle = <K extends "actions" | "tools" | "connectors">(key: K, id: string, on: boolean) => {
    const now = draft[key] as string[];
    update({ [key]: on ? [...new Set([...now, id])] : now.filter((x) => x !== id) } as Partial<typeof draft>);
  };
  // Tools that were removed from the workspace are still listed on the agent until it is saved again.
  const missing = (tools ? draft.tools.filter((id) => !tools.some((t) => t.id === id)) : []).length +
    (connectors ? draft.connectors.filter((id) => !connectors.some((c) => c.id === id)) : []).length;

  return (
    <>
      {error && <Notice error>{error}</Notice>}
      <Section title="Built-in actions" help="Things the agent can do during a conversation, ready to use.">
        {ACTIONS.map((a) => (
          <Toggle key={a.id} id={`action-${a.id}`} label={a.label} help={a.help} checked={draft.actions.includes(a.id)} onChange={(on) => toggle("actions", a.id, on)} />
        ))}
      </Section>

      <Section
        title="Your tools"
        help={
          <>
            Let this agent look things up or take actions in your own systems. Tools are added on the <Link href="/tools">Tools</Link> page.
          </>
        }
      >
        {tools && tools.length === 0 ? (
          <div>
            <p className={ui.help}>The workspace has no tools yet.</p>
            <Link href="/tools" className={btn("default", true)}>
              Add a tool
            </Link>
          </div>
        ) : (
          <div>
            {(tools ?? []).map((t) => (
              <label key={t.id} className={k.pick}>
                  <input type="checkbox" checked={draft.tools.includes(t.id)} onChange={(e) => toggle("tools", t.id, e.target.checked)} />
                  <span className={k.pickTitle}>
                    <code>{t.name}</code> {t.confirm && <Tag>Asks first</Tag>}
                  </span>
                  <span className={k.pickMeta}>{t.description}</span>
                </label>
            ))}
          </div>
        )}
      </Section>

      <Section title="Connectors" help="Services connected through MCP. This agent may use the tools of the ones you tick.">
        {connectors && connectors.length === 0 ? (
          <div>
            <p className={ui.help}>The workspace has no connectors yet.</p>
            <Link href="/tools" className={btn("default", true)}>
              Add a connector
            </Link>
          </div>
        ) : (
          <div>
            {(connectors ?? []).map((c) => (
              <label key={c.id} className={k.pick}>
                  <input type="checkbox" checked={draft.connectors.includes(c.id)} onChange={(e) => toggle("connectors", c.id, e.target.checked)} />
                  <span className={k.pickTitle}>{c.name}</span>
                  <span className={k.pickMeta}>{c.allowedTools.length ? `Only: ${c.allowedTools.join(", ")}` : "All of its tools"}</span>
                </label>
            ))}
          </div>
        )}
        {missing > 0 && (
          <Notice>
            {missing === 1 ? "One tool or connector" : `${missing} tools or connectors`} this agent used {missing === 1 ? "has" : "have"} been removed from the workspace and will be skipped.{" "}
            <button
              type="button"
              className={btn("default", true)}
              onClick={() =>
                update({
                  tools: draft.tools.filter((id) => tools?.some((t) => t.id === id)),
                  connectors: draft.connectors.filter((id) => connectors?.some((c) => c.id === id)),
                })
              }
            >
              Tidy up
            </button>
          </Notice>
        )}
      </Section>

      <Section title="Camera and screen" help="Let visitors show the agent what they are looking at.">
        <Toggle
          id="vision"
          label="Visitors can show their camera or share their screen"
          help="Two buttons appear during a conversation. Nothing is shown to the agent until the visitor presses one, and the browser asks their permission each time. While the camera is on, the avatar looks towards the visitor (worked out in their browser; nothing is stored)."
          checked={draft.vision && !kids}
          onChange={(vision) => !kids && update({ vision })}
        />
        {kids && <Notice>Camera and screen sharing are always off for children's agents. Change the audience under Safety to use them.</Notice>}
        {draft.vision && !kids && <Notice>Images use more of your Gemini quota than voice alone. Tell visitors what the agent can see and why.</Notice>}
      </Section>
    </>
  );
}
