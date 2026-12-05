"use client";

import EmbedKeys from "@/components/EmbedKeys";
import { Section } from "@/components/ui";
import { useEditor } from "../editor";

export default function EmbedPanel() {
  const { agent } = useEditor();
  return (
    <Section
      title="Embed"
      help={
        <>
          Put {agent.draft.name} on a website. Visitors talk to the published version. Agent ID for the API: <code>{agent.id}</code>
        </>
      }
    >
      <EmbedKeys agentId={agent.id} />
    </Section>
  );
}
