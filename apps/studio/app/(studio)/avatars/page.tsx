"use client";

import type { AvatarRef } from "@metaavatar/protocol";
import { useState } from "react";
import type { AvatarRuntime } from "@metaavatar/avatar-runtime";
import AvatarPicker from "@/components/AvatarPicker";
import GesturePad from "@/components/GesturePad";
import Stage from "@/components/Stage";
import { usePersisted } from "@/lib/usePersisted";
import Link from "next/link";
import { btn, PageHeader, Section, ui } from "@/components/ui";
import s from "./avatars.module.css";

export default function AvatarsPage() {
  const [preview, setPreview, previewLoaded] = usePersisted<AvatarRef>("avatars.preview", {
    kind: "procedural",
    style: "default",
  });
  const [runtime, setRuntime] = useState<AvatarRuntime | null>(null);
  return (
    <div className={s.page}>
      <PageHeader
        title="Avatars"
        lead="The bodies your agents perform with. Pick one to see it on the stage, add your own VRM characters or make a portrait in the Forge, and assign them to agents under Appearance."
      />
      <div className={s.grid}>
        <div className={s.side}>
          <Section title="Library">
            <AvatarPicker value={preview} onPreview={setPreview} />
          </Section>
          <Section title="Body language" help="Play each gesture and expression on the avatar shown on the stage.">
            <GesturePad runtime={runtime} />
          </Section>
          <Section title="Create from a photo" help="Turn a photo or a character drawing into an avatar, with consent checks for real people.">
            <p className={ui.help}>
              The Forge makes a talking portrait from one picture of a face in about a minute. For a full-body 3D
              character, VRoid Studio (free) makes stylised characters you can export as VRM and add above.
            </p>
            <div>
              <Link href="/forge" className={btn("primary")}>
                Open the Avatar Forge
              </Link>
            </div>
          </Section>
        </div>
        <div className={s.stage}>
          {previewLoaded && <Stage agentId={null} agentName="Preview" avatar={preview} framing="full" variant="fill" onRuntime={setRuntime} />}
        </div>
      </div>
    </div>
  );
}
