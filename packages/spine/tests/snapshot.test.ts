import { readFileSync } from "node:fs";
import { AtlasAttachmentLoader, SkeletonJson, TextureAtlas } from "@esotericsoftware/spine-threejs";
import { describe, expect, it } from "vite-plus/test";
import { boneSkeletonPosition } from "../src/anchors";
import { holdAnimations } from "../src/appearance";
import { poseSnapshotMesh, snapshotCrop, snapshotView, visibleBounds } from "../src/snapshot";

// Skeleton meshes build their geometry with WebGL usage constants, which Node lacks.
(globalThis as { WebGLRenderingContext?: unknown }).WebGLRenderingContext ??= {
  STATIC_DRAW: 35044,
  DYNAMIC_DRAW: 35048,
};

const read = (name: string) =>
  readFileSync(new URL(`./fixtures/spineboy/${name}`, import.meta.url));
function spineboy() {
  const atlas = new TextureAtlas(read("spineboy.atlas").toString());
  const data = new SkeletonJson(new AtlasAttachmentLoader(atlas)).readSkeletonData(
    JSON.parse(read("spineboy-pro.json").toString()),
  );
  return { data, atlas };
}

describe("snapshotView", () => {
  it("defaults to one pixel per skeleton unit", () => {
    expect(snapshotView({ x: -50, y: 0, width: 100, height: 200 })).toEqual({
      width: 100,
      height: 200,
      left: -50,
      right: 50,
      top: 200,
      bottom: 0,
    });
  });

  it("derives a missing side from the crop's aspect", () => {
    const view = snapshotView({ x: 0, y: 0, width: 100, height: 200 }, { width: 50 });
    expect(view.width).toBe(50);
    expect(view.height).toBe(100);
    expect(snapshotView({ x: 0, y: 0, width: 100, height: 200 }, { height: 50 }).width).toBe(25);
  });

  it("letterboxes a crop into a different aspect, centered", () => {
    // A tall crop into a square: full height, centered with margins left and right.
    const view = snapshotView({ x: 0, y: 0, width: 100, height: 200 }, { width: 64, height: 64 });
    expect(view.top - view.bottom).toBeCloseTo(200);
    expect(view.right - view.left).toBeCloseTo(200);
    expect((view.left + view.right) / 2).toBeCloseTo(50);
    expect((view.top + view.bottom) / 2).toBeCloseTo(100);
    // A wide crop into a square: full width.
    const wide = snapshotView({ x: 10, y: 10, width: 300, height: 100 }, { width: 30, height: 30 });
    expect(wide.right - wide.left).toBeCloseTo(300);
    expect(wide.top - wide.bottom).toBeCloseTo(300);
  });

  it("never makes an empty image", () => {
    const view = snapshotView({ x: 0, y: 0, width: 0, height: 0 }, { width: 0.2 });
    expect(view.width).toBeGreaterThanOrEqual(1);
    expect(view.height).toBeGreaterThanOrEqual(1);
  });
});

describe("snapshot posing and crops", () => {
  it("frames the visible bounds, with padding", () => {
    const mesh = poseSnapshotMesh(spineboy(), { animation: "idle" });
    const bounds = visibleBounds(mesh.skeleton)!;
    expect(bounds.width).toBeGreaterThan(100);
    expect(bounds.height).toBeGreaterThan(300);
    const padded = snapshotCrop(mesh, { kind: "bounds", padding: 10 });
    expect(padded.x).toBeCloseTo(bounds.x - 10);
    expect(padded.width).toBeCloseTo(bounds.width + 20);
  });

  it("leaves transparent slots out of the bounds", () => {
    const mesh = poseSnapshotMesh(spineboy());
    const before = visibleBounds(mesh.skeleton)!;
    for (const slot of mesh.skeleton.slots) slot.pose.color.a = 0;
    expect(visibleBounds(mesh.skeleton)).toBeNull();
    expect(before.width).toBeGreaterThan(0);
  });

  it("hides slots the rig hides", () => {
    const pose = poseSnapshotMesh(
      spineboy(),
      { skin: "default" },
      { hides: { default: ["head"] } },
    );
    expect(pose.skeleton.findSlot("head")!.pose.color.a).toBe(0);
  });

  it("centers a bone crop on the bone, mirroring the offset when flipped", () => {
    const data = spineboy();
    const mesh = poseSnapshotMesh(data, { animation: "idle" });
    const head = boneSkeletonPosition(mesh, "head")!;
    const crop = snapshotCrop(mesh, {
      kind: "bone",
      bone: "head",
      width: 200,
      height: 100,
      offset: [20, 30],
    });
    expect(crop.x + crop.width / 2).toBeCloseTo(head.x + 20);
    expect(crop.y + crop.height / 2).toBeCloseTo(head.y + 30);

    const flipped = poseSnapshotMesh(data, { animation: "idle", flipX: true });
    const flippedHead = boneSkeletonPosition(flipped, "head")!;
    expect(flippedHead.x).toBeCloseTo(-head.x);
    const mirrored = snapshotCrop(flipped, {
      kind: "bone",
      bone: "head",
      width: 200,
      height: 100,
      offset: [20, 30],
    });
    expect(mirrored.x + mirrored.width / 2).toBeCloseTo(-(head.x + 20));
    expect(() => snapshotCrop(mesh, { kind: "bone", bone: "nope", width: 1, height: 1 })).toThrow(
      /Unknown Spine bone/,
    );
  });

  it("samples animations at the given time", () => {
    const data = spineboy();
    const start = boneSkeletonPosition(poseSnapshotMesh(data, { animation: "run" }), "head")!;
    const later = boneSkeletonPosition(
      poseSnapshotMesh(data, { animation: "run", time: 0.25 }),
      "head",
    )!;
    expect(Math.hypot(later.x - start.x, later.y - start.y)).toBeGreaterThan(1);
  });

  it("applies held animations to the base and tracks", () => {
    expect(holdAnimations("pose/side", [{ animation: "blink" }], ["pose/behind"])).toEqual({
      base: "pose/behind",
      tracks: [{ animation: "blink" }],
    });
    expect(holdAnimations("idle", [{ animation: "blink", alpha: 0.5 }], ["pose/behind"])).toEqual({
      base: "idle",
      tracks: [{ animation: "blink", alpha: 0.5 }, { animation: "pose/behind" }],
    });
    expect(holdAnimations(undefined, undefined, [])).toEqual({ base: undefined, tracks: [] });
  });
});
