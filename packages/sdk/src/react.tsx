/**
 * React component: the agent in a frame served by the platform. The simplest way to add an agent
 * to a React app; for your own interface around the avatar, use `mountAvatar` from "@metaavatar/sdk".
 *
 *   <MetaAvatar studioUrl="https://studio.example.com" embedKey="pk_..." accent="#0e7c66" />
 */
import type { CSSProperties } from "react";

export interface MetaAvatarProps {
  /** Address of Studio, which serves the agent's frame. */
  studioUrl: string;
  /** Publishable embed key ("pk_..."). */
  embedKey: string;
  /** Your colour for the start button, as #rrggbb. */
  accent?: string;
  /** A visitor token made by your server. */
  userToken?: string;
  title?: string;
  className?: string;
  style?: CSSProperties;
}

/** The address of an agent's frame. Options go after "#", so they are never sent to a server. */
export function frameUrl({ studioUrl, embedKey, accent, userToken }: Pick<MetaAvatarProps, "studioUrl" | "embedKey" | "accent" | "userToken">): string {
  const options = new URLSearchParams();
  if (accent && /^#[0-9a-f]{6}$/i.test(accent)) options.set("accent", accent);
  if (userToken) options.set("token", userToken);
  const hash = options.toString();
  return `${studioUrl.replace(/\/+$/, "")}/e/${encodeURIComponent(embedKey)}${hash ? `#${hash}` : ""}`;
}

export function MetaAvatar({ title = "Talk to our assistant", className, style, ...rest }: MetaAvatarProps) {
  return (
    <iframe
      src={frameUrl(rest)}
      title={title}
      className={className}
      allow="microphone; camera; display-capture; autoplay"
      style={{ width: 380, height: 600, border: 0, borderRadius: 16, ...style }}
    />
  );
}
