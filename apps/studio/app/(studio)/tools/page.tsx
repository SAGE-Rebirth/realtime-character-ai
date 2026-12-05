"use client";

/** Tools: what agents can do in your systems. Your own web addresses, connectors, and a log of every call. */
import type { ActivityItem, Connector, ToolDef, ToolParam } from "@metaavatar/protocol";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { btn, Field, Notice, PageHeader, Section, Tag, Toggle, ui } from "@/components/ui";
import { useUndo } from "@/components/Undo";
import { api, timeAgo } from "@/lib/api";
import s from "./tools.module.css";

type Param = ToolParam;
const EMPTY_TOOL = { name: "", description: "", url: "", parameters: [] as Param[], confirm: false };
const NAME_HELP = "Lowercase letters, digits and underscores, starting with a letter. For example check_order.";
const NAME_OK = /^[a-z][a-z0-9_]{1,40}$/;

function ToolForm({ tool, onDone }: { tool: ToolDef | null; onDone: () => void }) {
  const [form, setForm] = useState(tool ? { name: tool.name, description: tool.description, url: tool.url, parameters: tool.parameters, confirm: tool.confirm } : EMPTY_TOOL);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setParam = (i: number, change: Partial<Param>) =>
    setForm({ ...form, parameters: form.parameters.map((p, j) => (j === i ? { ...p, ...change } : p)) });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!NAME_OK.test(form.name)) return setError(`The tool's name isn't valid. ${NAME_HELP}`);
    const bad = form.parameters.find((p) => !NAME_OK.test(p.name));
    if (bad) return setError(`The value name "${bad.name}" isn't valid. ${NAME_HELP}`);
    setBusy(true);
    setError(null);
    try {
      await api.saveTool(form, tool?.id);
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form className={s.form} onSubmit={submit}>
      <h3 className={s.formTitle}>{tool ? `Edit ${tool.name}` : "New tool"}</h3>
      {error && <Notice error>{error}</Notice>}
      <Field label="Name" htmlFor="tool-name" help={`What the agent calls it. ${NAME_HELP}`}>
        <input id="tool-name" className={ui.input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={41} placeholder="check_order" autoFocus />
      </Field>
      <Field label="When to use it" htmlFor="tool-desc" help="The agent reads this to decide when to call the tool and what comes back. Be specific.">
        <textarea id="tool-desc" className={ui.textarea} rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} required maxLength={500} placeholder="Looks up the delivery status of an order by its order number." />
      </Field>
      <Field label="Web address" htmlFor="tool-url" help="Your server. It receives a POST with the values below as JSON and answers with text (or JSON) for the agent to use.">
        <input id="tool-url" type="url" className={ui.input} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} required maxLength={500} placeholder="https://api.example.com/hooks/check-order" />
      </Field>
      <div className={s.params}>
        <span className={ui.fieldLabel}>Values the agent sends</span>
        {form.parameters.length === 0 && <p className={ui.help}>None. Add one for each thing your server needs, such as an order number.</p>}
        {form.parameters.map((p, i) => (
          <div key={i} className={s.param}>
            <input className={ui.input} value={p.name} onChange={(e) => setParam(i, { name: e.target.value })} placeholder="order_number" aria-label={`Value ${i + 1} name`} required maxLength={41} />
            <select className={ui.select} value={p.type} onChange={(e) => setParam(i, { type: e.target.value as Param["type"] })} aria-label={`Value ${i + 1} type`}>
              <option value="string">Text</option>
              <option value="number">Number</option>
              <option value="boolean">Yes or no</option>
            </select>
            <input className={ui.input} value={p.description} onChange={(e) => setParam(i, { description: e.target.value })} placeholder="What it is, for the agent" aria-label={`Value ${i + 1} description`} maxLength={200} />
            <label className={s.req}>
              <input type="checkbox" checked={p.required} onChange={(e) => setParam(i, { required: e.target.checked })} /> Needed
            </label>
            <button type="button" className={btn("quiet", true)} onClick={() => setForm({ ...form, parameters: form.parameters.filter((_, j) => j !== i) })} aria-label={`Remove value ${i + 1}`}>
              Remove
            </button>
          </div>
        ))}
        {form.parameters.length < 12 && (
          <div>
            <button type="button" className={btn("default", true)} onClick={() => setForm({ ...form, parameters: [...form.parameters, { name: "", type: "string", description: "", required: true }] })}>
              Add a value
            </button>
          </div>
        )}
      </div>
      <Toggle
        id="tool-confirm"
        label="Ask the visitor first"
        help="Before every call, a question appears on the visitor's screen and the tool only runs if they allow it. Use this for anything that changes something: a booking, a refund, sending a message."
        checked={form.confirm}
        onChange={(confirm) => setForm({ ...form, confirm })}
      />
      <div className={s.actions}>
        <button type="submit" className={btn("primary")} disabled={busy}>
          {busy ? "Saving…" : tool ? "Save changes" : "Add tool"}
        </button>
        <button type="button" className={btn("quiet")} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function TryTool({ tool }: { tool: ToolDef }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult(await api.tryTool(tool.id, values).catch((err: Error) => ({ ok: false, text: err.message })));
    setBusy(false);
  };
  return (
    <form className={s.try} onSubmit={run}>
      {tool.parameters.map((p) => (
        <input key={p.name} className={ui.input} placeholder={p.name} aria-label={p.name} value={values[p.name] ?? ""} onChange={(e) => setValues({ ...values, [p.name]: e.target.value })} />
      ))}
      <button type="submit" className={btn("default", true)} disabled={busy}>
        {busy ? "Calling…" : "Call it now"}
      </button>
      {result && (
        <p className={s.result} data-ok={result.ok} role="status">
          <strong>{result.ok ? "It answered:" : "It didn't work:"}</strong> {result.text}
        </p>
      )}
    </form>
  );
}

function Tools({ onChange }: { onChange: () => void }) {
  const offerUndo = useUndo();
  const [tools, setTools] = useState<ToolDef[] | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<ToolDef | "new" | null>(null);
  const [trying, setTrying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api
      .tools()
      .then(setTools)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const remove = (tool: ToolDef) => {
    setHidden((h) => new Set([...h, tool.id]));
    offerUndo({
      message: `Tool "${tool.name}" removed`,
      undo: () => setHidden((h) => new Set([...h].filter((id) => id !== tool.id))),
      commit: async () => {
        await api.deleteTool(tool.id);
        load();
      },
      onError: (e) => setError(e.message),
    });
  };

  const shown = (tools ?? []).filter((t) => !hidden.has(t.id));
  return (
    <>
      {error && <Notice error>{error}</Notice>}
      {tools && shown.length === 0 && !editing && <p className={ui.help}>No tools yet. A tool lets an agent look something up or do something in your own system while it talks.</p>}
      <ul className={s.list}>
        {shown.map((t) => (
          <li key={t.id} className={s.item}>
            <div className={s.itemHead}>
              <div className={s.itemMain}>
                <strong>
                  <code>{t.name}</code>
                </strong>
                <span className={ui.help}>{t.description}</span>
                <span className={ui.help}>
                  {t.url} · {t.parameters.length ? `sends ${t.parameters.map((p) => p.name).join(", ")}` : "sends no values"}
                </span>
              </div>
              {t.confirm && <Tag>Asks first</Tag>}
              <button type="button" className={btn("quiet", true)} aria-expanded={trying === t.id} onClick={() => setTrying(trying === t.id ? null : t.id)}>
                Try it
              </button>
              <button type="button" className={btn("quiet", true)} onClick={() => setEditing(t)}>
                Edit
              </button>
              <button type="button" className={btn("quiet", true)} onClick={() => remove(t)}>
                Remove
              </button>
            </div>
            {trying === t.id && <TryTool tool={t} />}
          </li>
        ))}
      </ul>
      {editing ? (
        <ToolForm
          key={editing === "new" ? "new" : editing.id}
          tool={editing === "new" ? null : editing}
          onDone={() => {
            setEditing(null);
            load();
            onChange();
          }}
        />
      ) : (
        <div>
          <button type="button" className={btn("primary")} onClick={() => setEditing("new")}>
            New tool
          </button>
        </div>
      )}
    </>
  );
}

function Connectors() {
  const offerUndo = useUndo();
  const [list, setList] = useState<Connector[] | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", url: "", token: "", allowed: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api
      .connectors()
      .then(setList)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.saveConnector({ name: form.name, url: form.url, token: form.token, allowedTools: form.allowed.split(/[\s,]+/).filter(Boolean) });
      setForm({ name: "", url: "", token: "", allowed: "" });
      setAdding(false);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };
  const remove = (c: Connector) => {
    setHidden((h) => new Set([...h, c.id]));
    offerUndo({
      message: `Connector "${c.name}" removed`,
      undo: () => setHidden((h) => new Set([...h].filter((id) => id !== c.id))),
      commit: async () => {
        await api.deleteConnector(c.id);
        load();
      },
      onError: (e) => setError(e.message),
    });
  };

  const shown = (list ?? []).filter((c) => !hidden.has(c.id));
  return (
    <>
      {error && <Notice error>{error}</Notice>}
      {list && shown.length === 0 && !adding && <p className={ui.help}>No connectors yet.</p>}
      <ul className={s.list}>
        {shown.map((c) => (
          <li key={c.id} className={s.item}>
            <div className={s.itemHead}>
              <div className={s.itemMain}>
                <strong>{c.name}</strong>
                <span className={ui.help}>
                  {c.url} · {c.allowedTools.length ? `only ${c.allowedTools.join(", ")}` : "all of its tools"} · {c.hasToken ? "token saved" : "no token"}
                </span>
              </div>
              <button type="button" className={btn("quiet", true)} onClick={() => remove(c)}>
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
      {adding ? (
        <form className={s.form} onSubmit={add}>
          <h3 className={s.formTitle}>New connector</h3>
          <Field label="Name" htmlFor="con-name">
            <input id="con-name" className={ui.input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={60} placeholder="Team calendar" autoFocus />
          </Field>
          <Field label="Server address" htmlFor="con-url" help="The MCP server's address (streamable HTTP), usually ending in /mcp.">
            <input id="con-url" type="url" className={ui.input} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} required maxLength={500} placeholder="https://mcp.example.com/mcp" />
          </Field>
          <Field label="Access token" htmlFor="con-token" help="Sent to the server as a bearer token. Leave empty if it needs none. It is saved and never shown again.">
            <input id="con-token" type="password" className={ui.input} value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} maxLength={500} autoComplete="off" />
          </Field>
          <Field label="Tools agents may use" htmlFor="con-allowed" help="Names of the server's tools, separated by spaces or commas. Leave empty to allow all of them.">
            <input id="con-allowed" className={ui.input} value={form.allowed} onChange={(e) => setForm({ ...form, allowed: e.target.value })} placeholder="list_events create_event" />
          </Field>
          <div className={s.actions}>
            <button type="submit" className={btn("primary")} disabled={busy}>
              {busy ? "Adding…" : "Add connector"}
            </button>
            <button type="button" className={btn("quiet")} onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div>
          <button type="button" className={btn()} onClick={() => setAdding(true)}>
            New connector
          </button>
        </div>
      )}
    </>
  );
}

const KIND: Record<ActivityItem["kind"], string> = { tool: "Tool", connector: "Connector", webhook: "Webhook", handoff: "Asked for a person" };

function Activity({ stamp }: { stamp: number }) {
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  useEffect(() => {
    const load = () => api.activity().then(setItems).catch(() => undefined);
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [stamp]);
  if (!items) return null;
  if (items.length === 0) return <p className={ui.help}>Nothing yet. Every call an agent makes shows up here.</p>;
  return (
    <div className={s.tableWrap}>
      <table className={s.table}>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">What</th>
            <th scope="col">Result</th>
            <th scope="col">Details</th>
          </tr>
        </thead>
        <tbody>
          {items.slice(0, 50).map((a) => (
            <tr key={a.id}>
              <td>{timeAgo(a.at)}</td>
              <td>
                {KIND[a.kind]} <code>{a.name}</code>
                {a.agentId && <span className={ui.help}> · {a.agentId}</span>}
              </td>
              <td>{a.ok ? <Tag tone="live">Worked</Tag> : <Tag tone="warn">Failed</Tag>}</td>
              <td className={s.detail}>
                {a.detail}
                {a.ms > 0 && ` (${a.ms} ms)`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ToolsPage() {
  const [stamp, setStamp] = useState(0);
  useEffect(() => {
    document.title = "Tools · MetaAvatar Studio";
  }, []);
  return (
    <div className={s.page}>
      <PageHeader title="Tools" lead="What agents can look up and do in your own systems. Add a tool here, then switch it on for an agent under its Tools tab." />
      <Section
        title="Your tools"
        help="Each tool is a web address on your server. Every call is signed with your signing secret (Embed and API), so your server can check it came from here."
      >
        <Tools onChange={() => setStamp((n) => n + 1)} />
      </Section>
      <Section title="Connectors" help="Servers that speak MCP (Model Context Protocol), such as a calendar or a help desk. Their tools become available to the agents you choose.">
        <Connectors />
      </Section>
      <Section title="Activity" help="The most recent calls made on your agents' behalf, newest first.">
        <Activity stamp={stamp} />
      </Section>
    </div>
  );
}
