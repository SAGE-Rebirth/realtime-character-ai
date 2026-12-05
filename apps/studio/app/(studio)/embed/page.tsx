"use client";

/** Embed and API: put a published agent on a website, or call the platform from your own server. */
import Link from "next/link";
import { useEffect } from "react";
import EmbedKeys from "@/components/EmbedKeys";
import e from "@/components/embed.module.css";
import { PageHeader, Section, Tag } from "@/components/ui";
import Webhooks from "@/components/Webhooks";
import { API_URL } from "@/lib/api";

const ROUTES: [string, string, string][] = [
  ["GET", "/agents", "List agents"],
  ["GET", "/agents/{id}", "One agent: draft, published version, versions"],
  ["PUT", "/agents/{id}/draft", "Save the draft"],
  ["POST", "/agents/{id}/publish", "Publish the draft as a new live version"],
  ["POST", "/sessions", "Start a conversation; returns a LiveKit address and token"],
  ["POST", "/knowledge/text", "Add a document from text"],
  ["POST", "/knowledge/search", "Search the documents"],
  ["POST", "/embed/tokens", "Make a visitor token, so an embedded agent knows which of your users it is talking to"],
  ["GET", "/tools", "List your tools (also POST, PUT /tools/{id}, DELETE /tools/{id})"],
  ["GET", "/activity", "Recent tool calls, webhook deliveries and hand-offs"],
  ["GET", "/memory?agentId={id}", "What an agent remembers about visitors"],
];

export default function EmbedPage() {
  useEffect(() => {
    document.title = "Embed and API · MetaAvatar Studio";
  }, []);
  return (
    <div style={{ maxWidth: 860, display: "flex", flexDirection: "column", gap: 18 }}>
      <PageHeader title="Embed and API" lead="Put a published agent on your website, or work with the platform from your own server." />
      <Section
        title="Website embeds"
        help="Each embed is a piece of HTML for one agent. Visitors always talk to the agent's published version, never your draft."
      >
        <EmbedKeys />
        <details style={{ marginTop: 14 }}>
          <summary>Options for the button</summary>
          <table className={e.apiTable} style={{ marginTop: 8 }}>
            <tbody>
              {[
                ["label", "The words on the button. Default: Talk to us."],
                ["color", "Your colour as #rrggbb, for the button and the start button inside."],
                ["position", "left or right (default) corner of the page."],
                ["mode", "inline places the agent in the page where the tag is, instead of a floating button. Use width and height to size it."],
                ["user-token", "A visitor token from your server (POST /embed/tokens with an API key). With it, memory is tied to your own user, and nobody can pretend to be them."],
              ].map(([name, what]) => (
                <tr key={name}>
                  <td>
                    <code>{name}</code>
                  </td>
                  <td>{what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </Section>
      <Section title="Webhooks and signing" help="Hear about what happens in conversations, and make sure calls to your server really come from this workspace.">
        <Webhooks />
      </Section>
      <Section
        title="API"
        help={
          <>
            Everything Studio does goes through the API at <code>{API_URL}</code>. Create a secret key under{" "}
            <Link href="/settings">Settings</Link> and send it from your server as <code>Authorization: Bearer mak_…</code>.
          </>
        }
      >
        <table className={e.apiTable}>
          <thead>
            <tr>
              <th scope="col">Method</th>
              <th scope="col">Path</th>
              <th scope="col">What it does</th>
            </tr>
          </thead>
          <tbody>
            {ROUTES.map(([method, path, what]) => (
              <tr key={method + path}>
                <td>
                  <code>{method}</code>
                </td>
                <td>
                  <code>{path}</code>
                </td>
                <td>{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>The full list is in the project README under "API".</p>
      </Section>
      <Section title="Still to come" help="Not built yet.">
        <p>
          <Tag>Planned</Tag> Agents that join Google Meet, Zoom or Teams as a participant. A JavaScript and React SDK is in the project under <code>packages/sdk</code>.
        </p>
      </Section>
    </div>
  );
}
