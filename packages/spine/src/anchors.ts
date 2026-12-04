import type { SkeletonMesh } from "@esotericsoftware/spine-threejs";
import { useCanvasProjection, type CanvasPoint } from "@threeframe/core";
import { Vector3 } from "three";
import type { SpineSpriteHandle } from "./SpineSprite";

/** An anchor on a bone: its name, plus an offset in the bone's own axes (skeleton units). */
export type BoneAnchor = string | { bone: string; x?: number; y?: number };

const anchorBone = (anchor: BoneAnchor) => (typeof anchor === "string" ? anchor : anchor.bone);

/**
 * Where a bone (plus an offset along its own axes) is in world space, after the sprite's last
 * update, or null if the skeleton has no such bone. Mirroring and the sprite's transform apply.
 */
export function boneWorldPosition(mesh: SkeletonMesh, anchor: BoneAnchor, target = new Vector3()) {
  const point = boneSkeletonPosition(mesh, anchor);
  if (!point) return null;
  mesh.updateWorldMatrix(true, false);
  return mesh.localToWorld(target.set(point.x, point.y, 0));
}

/**
 * Where a bone (plus an offset along its own axes) is in skeleton space, which is the mesh's local
 * space, or null if the skeleton has no such bone.
 */
export function boneSkeletonPosition(mesh: SkeletonMesh, anchor: BoneAnchor) {
  const bone = mesh.skeleton.findBone(anchorBone(anchor));
  if (!bone) return null;
  const pose = bone.appliedPose;
  const dx = typeof anchor === "string" ? 0 : (anchor.x ?? 0);
  const dy = typeof anchor === "string" ? 0 : (anchor.y ?? 0);
  return { x: pose.worldX + pose.a * dx + pose.b * dy, y: pose.worldY + pose.c * dx + pose.d * dy };
}

/**
 * Projects anchors on a sprite's bones onto the canvas every frame, in CSS pixels from the canvas's
 * top-left corner, so DOM overlays (speech bubbles, prompts, markers) can follow a character as it
 * animates and turns. Anchors by name; use inside a `Canvas`. Bones the skeleton lacks are left
 * out, so one anchor list can serve several skeletons of a character.
 */
export function useBoneAnchors(
  sprite: { readonly current: SpineSpriteHandle | null },
  anchors: Readonly<Record<string, BoneAnchor>>,
  onFrame: (positions: Record<string, CanvasPoint>) => void,
) {
  useCanvasProjection(() => {
    const mesh = sprite.current?.mesh;
    const points: Record<string, Vector3 | null> = {};
    if (!mesh) return points;
    for (const [name, anchor] of Object.entries(anchors))
      points[name] = boneWorldPosition(mesh, anchor);
    return points;
  }, onFrame);
}

/** Renders nothing: calls `onFrame` with the anchors' canvas positions every frame. */
export function SpineBoneAnchors({
  sprite,
  anchors,
  onFrame,
}: {
  sprite: { readonly current: SpineSpriteHandle | null };
  anchors: Readonly<Record<string, BoneAnchor>>;
  onFrame: (positions: Record<string, CanvasPoint>) => void;
}) {
  useBoneAnchors(sprite, anchors, onFrame);
  return null;
}
