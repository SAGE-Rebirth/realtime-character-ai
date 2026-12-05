import { describe, expect, it } from "vitest";
import { FaceFollower, lookTargetFor } from "./face";

describe("following the viewer's face", () => {
  it("turns a face's place in the camera picture into where the avatar should look", () => {
    const frame = { width: 640, height: 480 };
    expect(lookTargetFor({ x: 270, y: 190, width: 100, height: 100 }, frame)).toEqual({ x: 0, y: 0 });
    // A face on the left of the (unmirrored) picture is to the avatar's right, and up is up.
    const left = lookTargetFor({ x: 0, y: 0, width: 100, height: 100 }, frame)!;
    expect(left.x).toBeGreaterThan(0.6);
    expect(left.y).toBeGreaterThan(0.5);
    const right = lookTargetFor({ x: 600, y: 440, width: 200, height: 200 }, frame)!;
    expect(right).toEqual({ x: -1, y: -1 });
    expect(lookTargetFor({ x: 0, y: 0, width: 1, height: 1 }, { width: 0, height: 0 })).toBeNull();
  });

  it("does nothing where the browser has no face detector", () => {
    expect(FaceFollower.start({} as MediaStreamTrack, () => undefined)).toBeNull();
  });
});
