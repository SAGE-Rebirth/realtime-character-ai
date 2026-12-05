"use client";

/** Webhook address and signing secret: how your server hears about conversations and checks our calls. */
import type { WebhookSettings } from "@metaavatar/protocol";
import { type FormEvent, useEffect, useState } from "react";
import { api } from "@/lib/api";
import s from "./embed.module.css";
import { btn, Field, Notice, ui } from "./ui";

export default function Webhooks() {
  const [settings, setSettings] = useState<WebhookSettings | null>(null);
  const [url, setUrl] = useState("");
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [rotating, setRotating] = useState(false);

  useEffect(() => {
    api
      .webhooks()
      .then((w) => {
        setSettings(w);
        setUrl(w.url);
      })
      .catch((e: Error) => setMessage({ error: true, text: e.message }));
  }, []);

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ error: false, text: await work() });
    } catch (err) {
      setMessage({ error: true, text: (err as Error).message });
    }
    setBusy(false);
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const next = await api.setWebhook(url.trim());
      setSettings(next);
      setUrl(next.url);
      return next.url ? "Saved. Events will be sent to this address." : "Webhooks are off.";
    });
  };
  const test = () =>
    void run(async () => {
      const { delivered } = await api.testWebhook();
      if (!delivered) throw new Error("Your server didn't accept the test event. Check the address and that it answers with a 2xx status. Details are in the activity log on the Tools page.");
      return "Your server received the test event.";
    });
  const rotate = () =>
    void run(async () => {
      const next = await api.rotateSigningSecret();
      setSettings(next);
      setRotating(false);
      setShow(true);
      return "New signing secret created. Update it on your server now: calls signed with the old one will no longer verify.";
    });

  if (!settings) return message ? <Notice error>{message.text}</Notice> : null;
  return (
    <div className={s.wrap}>
      {message && <Notice error={message.error}>{message.text}</Notice>}
      <form className={s.form} style={{ borderTop: 0, paddingTop: 0 }} onSubmit={save}>
        <Field
          label="Webhook address"
          htmlFor="webhook-url"
          help="Your server is told here when a conversation ends (session.ended) and when a visitor needs a person (handoff.requested). Leave empty to switch webhooks off."
        >
          <input id="webhook-url" type="url" className={ui.input} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.example.com/hooks/agents" maxLength={500} />
        </Field>
        <div className={s.actions}>
          <button type="submit" className={btn("primary")} disabled={busy || url.trim() === settings.url}>
            Save
          </button>
          <button type="button" className={btn()} disabled={busy || !settings.url} onClick={test}>
            Send a test event
          </button>
        </div>
      </form>
      <div className={s.card}>
        <div className={s.head}>
          <div className={s.headMain}>
            <strong>Signing secret</strong>
            <span className={ui.help}>
              Every tool call and webhook carries <code>x-metaavatar-timestamp</code> and <code>x-metaavatar-signature</code>. The signature is{" "}
              <code>sha256=</code> followed by the HMAC-SHA256 of <code>timestamp + "." + body</code> with this secret. Check it on your server before trusting a request.
            </span>
          </div>
        </div>
        <pre className={s.code}>
          <code>{show ? settings.secret : `${settings.secret.slice(0, 10)}${"•".repeat(24)}`}</code>
        </pre>
        <div className={s.actions}>
          <button type="button" className={btn("default", true)} onClick={() => setShow(!show)}>
            {show ? "Hide" : "Show"}
          </button>
          <button
            type="button"
            className={btn("default", true)}
            onClick={() =>
              void navigator.clipboard.writeText(settings.secret).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              })
            }
          >
            {copied ? "Copied" : "Copy"}
          </button>
          {rotating ? (
            <>
              <span className={ui.help}>Tools and webhooks stop verifying on your server until you update it there.</span>
              <button type="button" className={btn("danger", true)} disabled={busy} onClick={rotate}>
                Yes, replace it
              </button>
              <button type="button" className={btn("quiet", true)} onClick={() => setRotating(false)}>
                Keep it
              </button>
            </>
          ) : (
            <button type="button" className={btn("quiet", true)} onClick={() => setRotating(true)}>
              Replace secret
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
