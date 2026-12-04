import type { SkeletonMesh } from "@esotericsoftware/spine-threejs";
import { useCanvasZones, type WorldZone, type ZoneShape } from "@threeframe/core";
import { Vector3 } from "three";
import { boneSkeletonPosition, type BoneAnchor } from "./anchors";
import type { SpineSpriteHandle } from "./SpineSprite";

/**
 * A hit zone on a skeleton, with its radius in skeleton units:
 * - `{ at, radius }`: a circle around a bone anchor (a head, a mouth);
 * - `{ from, to, radius }`: a capsule between two bone anchors (a waist, two ankles together);
 * - `{ along, radius, start?, end? }`: a capsule along a bone, from `start` to `end` of its length
 *   (0 to 1 by default), which follows a limb as it bends.
 */
export type BoneZone =
  | { at: BoneAnchor; radius: number }
  | { from: BoneAnchor; to: BoneAnchor; radius: number }
  | { along: string; radius: number; start?: number; end?: number };

/** A zone's points in skeleton space, or null if the skeleton lacks one of its bones. */
function skeletonPoints(mesh: SkeletonMesh, zone: BoneZone) {
  if ("at" in zone) {
    const at = boneSkeletonPosition(mesh, zone.at);
    return at && [at];
  }
  if ("from" in zone) {
    const a = boneSkeletonPosition(mesh, zone.from);
    const b = boneSkeletonPosition(mesh, zone.to);
    return a && b && [a, b];
  }
  const bone = mesh.skeleton.findBone(zone.along);
  if (!bone) return null;
  const length = bone.data.length;
  return [
    boneSkeletonPosition(mesh, { bone: zone.along, x: length * (zone.start ?? 0) })!,
    boneSkeletonPosition(mesh, { bone: zone.along, x: length * (zone.end ?? 1) })!,
  ];
}

/**
 * A bone zone in world space, through the mesh's transform (position, scale, mirroring), or null
 * if the skeleton lacks one of its bones. The radius scales with the mesh.
 */
export function boneZoneWorld(mesh: SkeletonMesh, zone: BoneZone): WorldZone | null {
  const points = skeletonPoints(mesh, zone);
  if (!points) return null;
  mesh.updateWorldMatrix(true, false);
  const world = points.map((p) => mesh.localToWorld(new Vector3(p.x, p.y, 0)));
  const scale = mesh.getWorldScale(new Vector3());
  const r = zone.radius * Math.abs(scale.x);
  return world.length === 1
    ? { kind: "circle", center: world[0], r }
    : { kind: "capsule", a: world[0], b: world[1], r };
}

/**
 * Projects hit zones on a sprite's bones onto the canvas every frame, in CSS pixels from its
 * top-left corner, for pointer hit-testing with `hitTestZones` from `@threeframe/core`. Zones
 * whose bones the skeleton lacks are left out, so one list can serve several skeletons of a
 * character. Use inside a `Canvas`.
 */
export function useBoneZones(
  sprite: { readonly current: SpineSpriteHandle | null },
  zones: Readonly<Record<string, BoneZone>>,
  onFrame: (zones: Record<string, ZoneShape & { visible: boolean }>) => void,
) {
  useCanvasZones(() => {
    const mesh = sprite.current?.mesh;
    const out: Record<string, WorldZone | null> = {};
    if (!mesh) return out;
    for (const [name, zone] of Object.entries(zones)) out[name] = boneZoneWorld(mesh, zone);
    return out;
  }, onFrame);
}

/** Renders nothing: calls `onFrame` with the zones' canvas shapes every frame. */
export function SpineBoneZones({
  sprite,
  zones,
  onFrame,
}: {
  sprite: { readonly current: SpineSpriteHandle | null };
  zones: Readonly<Record<string, BoneZone>>;
  onFrame: (zones: Record<string, ZoneShape & { visible: boolean }>) => void;
}) {
  useBoneZones(sprite, zones, onFrame);
  return null;
}
