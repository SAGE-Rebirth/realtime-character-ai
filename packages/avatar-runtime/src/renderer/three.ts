/** ThreeRenderer: an avatar (3D model, built-in character or portrait) rendered with three.js on the viewer's device. */
import type { AgentState, AvatarRef, Emotion, Gesture } from "@metaavatar/protocol";
import { MotionController } from "../animation/motion";
import { PortraitAvatar } from "../avatar/portrait";
import { ProceduralAvatar } from "../avatar/procedural";
import type { AvatarModel } from "../avatar/types";
import { VrmAvatar } from "../avatar/vrm";
import { AvatarScene } from "../scene";
import type { AvatarRenderer, Framing, RenderFrame } from "./types";

export class ThreeRenderer implements AvatarRenderer {
  readonly kind = "3d" as const;
  private scene: AvatarScene;
  private avatar: AvatarModel | null = null;
  private motion = new MotionController();
  private loadSeq = 0;

  constructor(canvas: HTMLCanvasElement, framing: Framing = "upper") {
    this.scene = new AvatarScene(canvas);
    this.scene.setFraming(framing);
  }

  async setAvatar(ref: AvatarRef, onProgress?: (fraction: number) => void): Promise<void> {
    // The same picture with new marks (someone adjusting them in the Forge): no need to load it again.
    if (ref.kind === "portrait" && this.avatar instanceof PortraitAvatar && this.avatar.url === ref.url) {
      this.loadSeq++;
      this.avatar.setRig(ref.rig);
      return;
    }
    const seq = ++this.loadSeq;
    const next =
      ref.kind === "vrm"
        ? await VrmAvatar.load(ref.url, this.scene.camera, onProgress)
        : ref.kind === "portrait"
          ? await PortraitAvatar.load(ref.url, ref.rig, this.scene.camera)
          : new ProceduralAvatar();
    // A newer setAvatar call started while this one was loading: its avatar wins, drop this one.
    if (seq !== this.loadSeq) {
      next.dispose();
      return;
    }
    if (this.avatar) this.scene.scene.remove(this.avatar.root);
    this.avatar?.dispose();
    this.avatar = next;
    this.scene.scene.add(next.root);
    this.scene.setSubjectEyeHeight(next.eyeHeight);
  }

  setFraming(framing: Framing): void {
    this.scene.setFraming(framing);
  }

  setAgentState(state: AgentState): void {
    this.motion.setState(state);
  }

  setEmotion(emotion: Emotion, intensity?: number, holdSec?: number): void {
    this.motion.setEmotion(emotion, intensity, holdSec);
  }

  playGesture(gesture: Gesture, intensity?: number): void {
    this.motion.playGesture(gesture, intensity);
  }

  interrupt(): void {
    this.motion.interrupt();
  }

  setLookTarget(target: { x: number; y: number } | null): void {
    this.motion.lookTarget = target;
  }

  render({ dt, visemes, energy }: RenderFrame): void {
    if (!this.avatar) return;
    const { pose, face } = this.motion.update(dt, energy);
    this.avatar.applyPose(pose);
    this.avatar.applyFace(face, visemes);
    this.avatar.update(dt);
    this.scene.render();
  }

  capture(framing: Framing = "portrait"): string {
    const before = this.scene.getFraming();
    this.scene.setFraming(framing);
    this.scene.render();
    // Read the canvas in the same task as the render, before the browser clears the buffer.
    const url = this.scene.canvas.toDataURL("image/png");
    this.scene.setFraming(before);
    return url;
  }

  selfCheck(): { mouthOpens: boolean; restStaysStill: boolean } | null {
    const avatar = this.avatar;
    if (!(avatar instanceof PortraitAvatar)) return null;
    const gl = this.scene.renderer.getContext();
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const shot = (open: boolean) => {
      avatar.holdStill(open);
      this.scene.render();
      // Read in the same task as the render, before the browser clears the buffer.
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const shut = shot(false);
    const open = shot(true);
    // Average change per pixel inside a box (in drawing-buffer pixels, y up).
    const change = (x0: number, y0: number, x1: number, y1: number) => {
      let sum = 0;
      let n = 0;
      for (let y = Math.max(0, Math.floor(y0)); y < Math.min(h, Math.ceil(y1)); y++) {
        for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, Math.ceil(x1)); x++) {
          const i = (y * w + x) * 4;
          sum += Math.abs(shut[i]! - open[i]!) + Math.abs(shut[i + 1]! - open[i + 1]!) + Math.abs(shut[i + 2]! - open[i + 2]!);
          n++;
        }
      }
      return n ? sum / n : 0;
    };
    const mouth = avatar.onScreen(avatar.mouthPoint);
    const mx = ((mouth.x + 1) / 2) * w;
    const my = ((mouth.y + 1) / 2) * h;
    const box = Math.max(6, Math.min(w, h) * 0.04);
    return {
      // Just below the mouth line, where the gap opens.
      mouthOpens: change(mx - box, my - box * 1.6, mx + box, my) > 6,
      restStaysStill: change(0, h * 0.94, w, h) < 0.5,
    };
  }

  benchmark(frames = 120): { avgMs: number; maxMs: number } {
    const gl = this.scene.renderer.getContext();
    const silent = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    const times: number[] = [];
    for (let i = 0; i < frames; i++) {
      const t0 = performance.now();
      this.render({ dt: 1 / 60, visemes: { ...silent, aa: (i % 10) / 10 }, energy: 0.5 });
      gl.finish();
      times.push(performance.now() - t0);
    }
    return { avgMs: times.reduce((a, b) => a + b, 0) / times.length, maxMs: Math.max(...times) };
  }

  dispose(): void {
    this.avatar?.dispose();
    this.scene.dispose();
  }
}
