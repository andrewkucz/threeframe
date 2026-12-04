import {
  MeshAttachment,
  RegionAttachment,
  type Skeleton,
  type SkeletonMesh,
} from "@esotericsoftware/spine-threejs";
import { useAsset } from "@threeframe/core";
import { useEffect, useRef, useState } from "react";
import { OrthographicCamera, Scene, WebGLRenderer } from "three";
import { boneSkeletonPosition } from "./anchors";
import {
  applyAppearance,
  availableFlipSkins,
  availableHolds,
  createSpineMesh,
  holdAnimations,
  wornSkin,
} from "./appearance";
import type { SpineAppearance, SpineAsset, SpineAssetData, SpineRig } from "./assets";
import { slotTints, type SpineColors } from "./colors";

/** A rectangle in skeleton units, y up, from its bottom-left corner. */
export interface SpineRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Which part of the skeleton a snapshot shows, in skeleton units. */
export type SpineSnapshotCrop =
  /** Everything drawn (fully transparent slots aside), plus `padding` on every side. */
  | { kind: "bounds"; padding?: number }
  /**
   * A box centered on a bone, e.g. a head-and-shoulders portrait. `offset` moves the box; its x is
   * mirrored with `flipX`, so the same crop frames the same part either way.
   */
  | {
      kind: "bone";
      bone: string;
      width: number;
      height: number;
      offset?: readonly [x: number, y: number];
    }
  | ({ kind: "rect" } & SpineRect);

/** An animation applied above the base, on tracks 1, 2, … in order, e.g. a facial expression. */
export interface SpineSnapshotTrack {
  animation: string;
  /** Blend weight from 0 to 1. */
  alpha?: number;
  /** Seconds into the animation; defaults to the snapshot's `time`. */
  time?: number;
  loop?: boolean;
}

export interface SpineSnapshotOptions {
  /** Skins worn, combined in order. Defaults to the rig's `skin`. */
  skin?: string | readonly string[];
  /** Colors by color group or slot name. Defaults to the rig's `colors`. */
  colors?: SpineColors;
  /** Slot attachment overrides; `null` hides a slot. Defaults to the rig's `attachments`. */
  attachments?: Readonly<Record<string, string | null>>;
  /** Base animation, sampled at `time`. Omit for the setup pose. */
  animation?: string;
  /** Seconds into the animations. Default 0. */
  time?: number;
  tracks?: readonly SpineSnapshotTrack[];
  /** Mirrors the skeleton, wearing the rig's flip skins. */
  flipX?: boolean;
  /** Default `{ kind: "bounds" }`. */
  crop?: SpineSnapshotCrop;
  /**
   * Output size in CSS pixels. The crop is scaled to fit, keeping its aspect ratio, and centered
   * with transparent margins. Give one side to derive the other from the crop; give neither for
   * one pixel per skeleton unit.
   */
  width?: number;
  height?: number;
  /** Device pixels per output pixel. Default 1. */
  pixelRatio?: number;
  /** Fill color behind the character. Default transparent. */
  background?: string;
  /** Default `image/png`. */
  type?: "image/png" | "image/webp" | "image/jpeg";
  /** Encoder quality for lossy types, 0–1. */
  quality?: number;
}

/** A snapshot's pixel size and the camera frustum (in skeleton units) that renders it. */
export interface SpineSnapshotView {
  /** Output size in pixels, before `pixelRatio`. */
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Fits a crop into an output size: the pixel size (derived from the crop's aspect where a side is
 * missing) and an orthographic frustum centered on the crop that shows all of it. Pure math, for
 * custom renderers and tests.
 */
export function snapshotView(
  rect: SpineRect,
  output: { width?: number; height?: number } = {},
): SpineSnapshotView {
  const rw = Math.max(rect.width, 1e-6);
  const rh = Math.max(rect.height, 1e-6);
  const size = (value: number) => Math.max(1, Math.round(value));
  const width = size(
    output.width ?? (output.height !== undefined ? (output.height * rw) / rh : rw),
  );
  const height = size(
    output.height ?? (output.width !== undefined ? (output.width * rh) / rw : rh),
  );
  // Units per pixel: the larger of the two, so the whole crop fits.
  const unit = Math.max(rw / width, rh / height);
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return {
    width,
    height,
    left: cx - (width * unit) / 2,
    right: cx + (width * unit) / 2,
    top: cy + (height * unit) / 2,
    bottom: cy - (height * unit) / 2,
  };
}

/**
 * The bounds of everything a skeleton draws in its current pose, in skeleton units, leaving out
 * inactive bones and fully transparent slots (such as slots a rig hides). Null when nothing shows.
 */
export function visibleBounds(skeleton: Skeleton): SpineRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let vertices = new Float32Array(8);
  for (const slot of skeleton.drawOrder.appliedPose) {
    if (!slot.bone.active) continue;
    const pose = slot.appliedPose;
    const attachment = pose.attachment;
    let count = 0;
    if (attachment instanceof RegionAttachment) {
      if (skeleton.color.a * pose.color.a * attachment.color.a <= 0) continue;
      attachment.computeWorldVertices(slot, attachment.getOffsets(pose), vertices, 0, 2);
      count = 8;
    } else if (attachment instanceof MeshAttachment) {
      if (skeleton.color.a * pose.color.a * attachment.color.a <= 0) continue;
      count = attachment.worldVerticesLength;
      if (vertices.length < count) vertices = new Float32Array(count);
      attachment.computeWorldVertices(skeleton, slot, 0, count, vertices, 0, 2);
    } else continue;
    for (let i = 0; i < count; i += 2) {
      minX = Math.min(minX, vertices[i]);
      maxX = Math.max(maxX, vertices[i]);
      minY = Math.min(minY, vertices[i + 1]);
      maxY = Math.max(maxY, vertices[i + 1]);
    }
  }
  return minX <= maxX ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : null;
}

/** Resolves a crop against a posed skeleton mesh. */
export function snapshotCrop(
  mesh: SkeletonMesh,
  crop: SpineSnapshotCrop = { kind: "bounds" },
): SpineRect {
  if (crop.kind === "rect") return { x: crop.x, y: crop.y, width: crop.width, height: crop.height };
  if (crop.kind === "bone") {
    const at = boneSkeletonPosition(mesh, crop.bone);
    if (!at) throw new Error(`Unknown Spine bone: ${crop.bone}`);
    const [dx, dy] = crop.offset ?? [0, 0];
    const cx = at.x + dx * Math.sign(mesh.skeleton.scaleX || 1);
    const cy = at.y + dy;
    return {
      x: cx - crop.width / 2,
      y: cy - crop.height / 2,
      width: crop.width,
      height: crop.height,
    };
  }
  const bounds = visibleBounds(mesh.skeleton) ?? { x: 0, y: 0, width: 1, height: 1 };
  const pad = crop.padding ?? 0;
  return {
    x: bounds.x - pad,
    y: bounds.y - pad,
    width: bounds.width + pad * 2,
    height: bounds.height + pad * 2,
  };
}

/** Poses a fresh mesh for a snapshot: appearance, then animations sampled at their times. */
export function poseSnapshotMesh(
  data: SpineAssetData,
  options: SpineSnapshotOptions = {},
  rig: SpineAppearance & SpineRig = {},
): SkeletonMesh {
  const { data: skeletonData } = data;
  const skin = options.skin ?? rig.skin;
  const flipX = options.flipX ?? false;
  const mesh = createSpineMesh(skeletonData);
  try {
    const { skeleton, state } = mesh;
    skeleton.scaleX = flipX ? -1 : 1;
    applyAppearance(skeleton, {
      skin: wornSkin(
        skeletonData,
        skin,
        flipX ? availableFlipSkins(skeletonData, rig.flipSkins, skin) : [],
      ),
      worn: skin,
      attachments: options.attachments ?? rig.attachments,
      tints: slotTints(rig.colorGroups, options.colors ?? rig.colors),
      hides: rig.hides,
    });
    const time = Math.max(0, options.time ?? 0);
    const held = availableHolds(skeletonData, rig.holds, skin);
    const { base, tracks } = holdAnimations(options.animation, options.tracks, held);
    if (base) state.setAnimation(0, base, true).trackTime = time;
    tracks.forEach((track: SpineSnapshotTrack, i) => {
      const entry = state.setAnimation(i + 1, track.animation, track.loop ?? true);
      entry.alpha = Math.min(1, Math.max(0, track.alpha ?? 1));
      entry.trackTime = Math.max(0, track.time ?? time);
    });
    mesh.update(0);
    return mesh;
  } catch (error) {
    mesh.dispose();
    throw error;
  }
}

// One offscreen renderer for every snapshot, created on first use. Browsers cap live WebGL
// contexts, so snapshots never make their own.
let renderer: WebGLRenderer | null = null;
let queue: Promise<unknown> = Promise.resolve();

function snapshotRenderer() {
  if (renderer) return renderer;
  if (typeof document === "undefined")
    throw new Error("Spine snapshots need a browser document with WebGL.");
  const canvas = document.createElement("canvas");
  let created: WebGLRenderer;
  try {
    created = new WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
  } catch (cause) {
    throw new Error("Spine snapshots need WebGL, which is unavailable here.", { cause });
  }
  created.setPixelRatio(1);
  // A lost context can't render again; the next snapshot makes a new renderer.
  canvas.addEventListener("webglcontextlost", () => {
    if (renderer === created) renderer = null;
  });
  renderer = created;
  return created;
}

/** Releases the shared snapshot renderer and its WebGL context. The next snapshot makes another. */
export function disposeSnapshotRenderer() {
  const current = renderer;
  renderer = null;
  if (!current) return;
  current.dispose();
  current.forceContextLoss();
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("The snapshot could not be encoded."))),
      type,
      quality,
    ),
  );
}

/**
 * Renders a loaded Spine skeleton to an image, outside any canvas: the given look and pose, cropped
 * to its bounds, a box around a bone, or a rectangle. Pass the `SpineAsset` (or any rig) as `rig`
 * to use its color groups, hidden slots, flip skins, held animations and default look. Snapshots
 * share one offscreen WebGL renderer and run one at a time. Rejects when WebGL is unavailable.
 */
export function snapshotSpine(
  data: SpineAssetData,
  options: SpineSnapshotOptions = {},
  rig: SpineAppearance & SpineRig = {},
): Promise<Blob> {
  const run = async () => {
    const mesh = poseSnapshotMesh(data, options, rig);
    try {
      const view = snapshotView(snapshotCrop(mesh, options.crop), options);
      const ratio = Math.max(0.1, options.pixelRatio ?? 1);
      const gl = snapshotRenderer();
      gl.setSize(Math.round(view.width * ratio), Math.round(view.height * ratio), false);
      if (options.background) gl.setClearColor(options.background, 1);
      else gl.setClearColor(0x000000, 0);
      const camera = new OrthographicCamera(view.left, view.right, view.top, view.bottom, 1, 2e4);
      camera.position.set(0, 0, 1e4);
      const scene = new Scene();
      scene.add(mesh);
      gl.render(scene, camera);
      scene.remove(mesh);
      return await toBlob(gl.domElement, options.type ?? "image/png", options.quality);
    } finally {
      mesh.dispose();
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}

// Recently rendered snapshots by asset, rig and options, so identical portraits render once.
const CACHE_SIZE = 64;
const cache = new Map<string, Promise<Blob>>();
const rigKeys = new WeakMap<object, string>();

function rigKey(asset: SpineAsset) {
  let key = rigKeys.get(asset);
  if (key === undefined) {
    const { skin, attachments, colors, colorGroups, hides, flipSkins, holds } = asset;
    // Assets that differ only in look or rig share a load (and key), so the look is part of this key.
    key = `${asset.key}\n${JSON.stringify({ skin, attachments, colors, colorGroups, hides, flipSkins, holds })}`;
    rigKeys.set(asset, key);
  }
  return key;
}

function cachedSnapshot(key: string, render: () => Promise<Blob>) {
  let entry = cache.get(key);
  if (entry) {
    // Most recently used last.
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }
  entry = render();
  cache.set(key, entry);
  entry.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return entry;
}

/** Forgets cached snapshots, e.g. after an asset's files change. */
export function clearSpineSnapshots() {
  cache.clear();
}

/**
 * A snapshot of a Spine asset as an object URL for `<img src>`, or null while it renders (or if it
 * failed). Loads the asset through the nearest `AssetProvider` (suspending until it's ready), and
 * renders once per distinct asset and options; identical snapshots come from a small cache. The URL
 * is revoked when the options change or the component unmounts.
 */
export function useSpineSnapshot(
  asset: SpineAsset,
  options: SpineSnapshotOptions = {},
): string | null {
  const data = useAsset(asset);
  const key = `${rigKey(asset)}\n${JSON.stringify(options)}`;
  const latest = useRef(options);
  latest.current = options;
  const [shown, setShown] = useState<{ key: string; url: string } | null>(null);
  useEffect(() => {
    let active = true;
    let url: string | null = null;
    cachedSnapshot(key, () => snapshotSpine(data, latest.current, asset)).then(
      (blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setShown({ key, url });
      },
      (error: unknown) => {
        if (active) console.error("[threeframe] Spine snapshot failed:", error);
      },
    );
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [key, data, asset]);
  return shown?.key === key ? shown.url : null;
}
