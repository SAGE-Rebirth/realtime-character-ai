"use client";

/** Settings: your own account, the people in the workspace, and API keys. */
import type { ApiKeyInfo, User } from "@metaavatar/protocol";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/Auth";
import { btn, Field, Notice, Section, Tag, ui } from "@/components/ui";
import { useUndo } from "@/components/Undo";
import { API_URL, api, timeAgo } from "@/lib/api";
import s from "./settings.module.css";

function Password() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) return setMessage({ error: true, text: "The two new passwords don't match." });
    setBusy(true);
    setMessage(null);
    try {
      await api.changePassword(current, next);
      setCurrent("");
      setNext("");
      setAgain("");
      setMessage({ error: false, text: "Password changed. Other devices have been signed out." });
    } catch (err) {
      setMessage({ error: true, text: (err as Error).message });
    }
    setBusy(false);
  };

  return (
    <form className={s.form} onSubmit={submit}>
      {message && <Notice error={message.error}>{message.text}</Notice>}
      <Field label="Current password" htmlFor="pw-current">
        <input id="pw-current" type="password" className={ui.input} value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
      </Field>
      <Field label="New password" htmlFor="pw-next" help="At least 8 characters.">
        <input id="pw-next" type="password" className={ui.input} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required minLength={8} maxLength={200} />
      </Field>
      <Field label="New password again" htmlFor="pw-again">
        <input id="pw-again" type="password" className={ui.input} value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required maxLength={200} />
      </Field>
      <div>
        <button type="submit" className={btn()} disabled={busy}>
          {busy ? "Changing…" : "Change password"}
        </button>
      </div>
    </form>
  );
}

function Team() {
  const { user } = useAuth();
  const offerUndo = useUndo();
  const [people, setPeople] = useState<User[] | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [busy, setBusy] = useState(false);
  const owner = user.role === "owner";

  const load = useCallback(() => {
    api
      .users()
      .then(setPeople)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.addUser(form.email, form.name, form.password);
      setForm({ name: "", email: "", password: "" });
      setAdding(false);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };

  const remove = (person: User) => {
    setHidden((h) => new Set([...h, person.id]));
    offerUndo({
      message: `${person.name} removed from the workspace`,
      undo: () => setHidden((h) => new Set([...h].filter((id) => id !== person.id))),
      commit: async () => {
        await api.removeUser(person.id);
        load();
      },
      onError: (e) => setError(e.message),
    });
  };

  return (
    <>
      {error && <Notice error>{error}</Notice>}
      <ul className={s.people}>
        {(people ?? []).filter((p) => !hidden.has(p.id)).map((p) => (
          <li key={p.id} className={s.person}>
            <div className={s.personMain}>
              <strong>
                {p.name}
                {p.id === user.id && " (you)"}
              </strong>
              <span className={s.help}>{p.email}</span>
            </div>
            <Tag tone={p.role === "owner" ? "live" : "default"}>{p.role === "owner" ? "Owner" : "Member"}</Tag>
            {owner && p.role !== "owner" && (
              <button type="button" className={btn("quiet", true)} onClick={() => remove(p)}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {owner ? (
        adding ? (
          <form className={s.form} onSubmit={add}>
            <Field label="Name" htmlFor="tm-name">
              <input id="tm-name" className={ui.input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={80} autoFocus />
            </Field>
            <Field label="Email" htmlFor="tm-email">
              <input id="tm-email" type="email" className={ui.input} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required maxLength={200} autoComplete="off" />
            </Field>
            <Field label="Starting password" htmlFor="tm-pw" help="At least 8 characters. Tell them this password yourself and ask them to change it after signing in.">
              <input id="tm-pw" type="text" className={ui.input} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={8} maxLength={200} autoComplete="off" />
            </Field>
            <div className={s.actions}>
              <button type="submit" className={btn("primary")} disabled={busy}>
                {busy ? "Adding…" : "Add person"}
              </button>
              <button type="button" className={btn("quiet")} onClick={() => setAdding(false)}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div>
            <button type="button" className={btn()} onClick={() => setAdding(true)}>
              Add a person
            </button>
          </div>
        )
      ) : (
        <p className={s.help}>Only the owner can add or remove people.</p>
      )}
    </>
  );
}

function ApiKeys() {
  const offerUndo = useUndo();
  const [keys, setKeys] = useState<ApiKeyInfo[] | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<{ name: string; secret: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .apiKeys()
      .then(setKeys)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const made = await api.createApiKey(name);
      setFresh({ name: made.key.name, secret: made.secret });
      setCopied(false);
      setName("");
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const revoke = (key: ApiKeyInfo) => {
    setHidden((h) => new Set([...h, key.id]));
    offerUndo({
      message: `Key "${key.name}" revoked`,
      undo: () => setHidden((h) => new Set([...h].filter((id) => id !== key.id))),
      commit: async () => {
        await api.revokeApiKey(key.id);
        load();
      },
      onError: (e) => setError(e.message),
    });
  };

  const shown = (keys ?? []).filter((k) => !hidden.has(k.id));
  return (
    <>
      {error && <Notice error>{error}</Notice>}
      {fresh && (
        <div className={s.secret} role="status">
          <p>
            <strong>Copy the key for "{fresh.name}" now.</strong> It is shown this once and can't be looked up later.
          </p>
          <code className={s.secretValue}>{fresh.secret}</code>
          <div className={s.actions}>
            <button
              type="button"
              className={btn("primary", true)}
              onClick={() => void navigator.clipboard.writeText(fresh.secret).then(() => setCopied(true))}
            >
              {copied ? "Copied" : "Copy key"}
            </button>
            <button type="button" className={btn("quiet", true)} onClick={() => setFresh(null)}>
              I've saved it
            </button>
          </div>
        </div>
      )}
      {shown.length > 0 && (
        <ul className={s.people}>
          {shown.map((k) => (
            <li key={k.id} className={s.person}>
              <div className={s.personMain}>
                <strong>{k.name}</strong>
                <span className={s.help}>
                  <code>{k.prefix}…</code> · created {timeAgo(k.createdAt)} · {k.lastUsedAt ? `last used ${timeAgo(k.lastUsedAt)}` : "never used"}
                </span>
              </div>
              <button type="button" className={btn("quiet", true)} onClick={() => revoke(k)}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className={s.inline} onSubmit={create}>
        <input className={ui.input} value={name} onChange={(e) => setName(e.target.value)} placeholder="What is this key for? e.g. Website backend" aria-label="Name for the new key" required maxLength={60} />
        <button type="submit" className={btn()}>
          Create key
        </button>
      </form>
      <p className={s.help}>
        Send it as a header from your server: <code>Authorization: Bearer mak_…</code> to <code>{API_URL}</code>. Never put it in a web page; for websites, use an embed key (Embed and API).
      </p>
    </>
  );
}

export default function Accounts() {
  const { user } = useAuth();
  return (
    <>
      <Section title="Your account" help={`Signed in as ${user.name} (${user.email}).`}>
        <Password />
      </Section>
      <Section title="People" help="Everyone here can build and publish agents. One workspace is shared by all.">
        <Team />
      </Section>
      <Section title="API keys" help="Secret keys for calling the API from your own server or scripts.">
        <ApiKeys />
      </Section>
    </>
  );
}
