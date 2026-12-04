import { useFrame, useThree } from "@react-three/fiber";
import { useRef } from "react";
import { Vector3, type Camera, type Object3D } from "three";
import type { ZoneShape } from "./hitzones";

/** A point on the canvas, in CSS pixels from its top-left corner. */
export interface CanvasPoint {
  x: number;
  y: number;
  /** In front of the camera and inside the canvas. */
  visible: boolean;
}

const scratch = new Vector3();

/**
 * Projects a world-space point onto the canvas, in CSS pixels from its top-left corner, so DOM
 * overlays laid over the canvas can follow scene content.
 */
export function projectToCanvas(
  point: { x: number; y: number; z: number },
  camera: Camera,
  size: { width: number; height: number },
): CanvasPoint {
  scratch.set(point.x, point.y, point.z).project(camera);
  const x = ((scratch.x + 1) / 2) * size.width;
  const y = ((1 - scratch.y) / 2) * size.height;
  const visible =
    scratch.z >= -1 && scratch.z <= 1 && x >= 0 && x <= size.width && y >= 0 && y <= size.height;
  return { x, y, visible };
}

/** A local point on an object, in world space. */
export function objectPointToWorld(object: Object3D, x: number, y: number, z = 0) {
  object.updateWorldMatrix(true, false);
  return object.localToWorld(new Vector3(x, y, z));
}

/**
 * Calls `onFrame` after every rendered frame with points projected onto the canvas. `points`
 * returns world-space points by name (or null to skip one); it runs every frame, so it can read
 * animated objects. Use inside a `Canvas`.
 */
export function useCanvasProjection(
  points: () => Record<string, { x: number; y: number; z: number } | null>,
  onFrame: (anchors: Record<string, CanvasPoint>) => void,
) {
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const latest = useRef({ points, onFrame });
  latest.current = { points, onFrame };
  useFrame(() => {
    const anchors: Record<string, CanvasPoint> = {};
    for (const [name, point] of Object.entries(latest.current.points()))
      if (point) anchors[name] = projectToCanvas(point, camera, size);
    latest.current.onFrame(anchors);
  });
}

type Vec3Like = { x: number; y: number; z: number };

/** A hit zone in world space: a circle, or a capsule between two points. `r` is in world units. */
export type WorldZone =
  | { kind: "circle"; center: Vec3Like; r: number }
  | { kind: "capsule"; a: Vec3Like; b: Vec3Like; r: number };

const edge = new Vector3();

/**
 * A world-space zone on the canvas, in CSS pixels: its points projected, and its radius measured
 * along the camera's right axis (exact for orthographic cameras, an approximation at the zone's
 * depth for perspective ones). `visible` is false when its middle is off the canvas.
 */
export function projectZoneToCanvas(
  zone: WorldZone,
  camera: Camera,
  size: { width: number; height: number },
): ZoneShape & { visible: boolean } {
  const middle =
    zone.kind === "circle"
      ? zone.center
      : {
          x: (zone.a.x + zone.b.x) / 2,
          y: (zone.a.y + zone.b.y) / 2,
          z: (zone.a.z + zone.b.z) / 2,
        };
  const center = projectToCanvas(middle, camera, size);
  camera.updateMatrixWorld();
  edge.setFromMatrixColumn(camera.matrixWorld, 0).normalize().multiplyScalar(zone.r);
  const side = projectToCanvas(
    { x: middle.x + edge.x, y: middle.y + edge.y, z: middle.z + edge.z },
    camera,
    size,
  );
  const r = Math.hypot(side.x - center.x, side.y - center.y);
  if (zone.kind === "circle")
    return { kind: "circle", x: center.x, y: center.y, r, visible: center.visible };
  const a = projectToCanvas(zone.a, camera, size);
  const b = projectToCanvas(zone.b, camera, size);
  return { kind: "capsule", ax: a.x, ay: a.y, bx: b.x, by: b.y, r, visible: center.visible };
}

/**
 * Calls `onFrame` after every rendered frame with world-space zones projected onto the canvas, for
 * pointer hit-testing with `hitTestZones`. `zones` runs every frame, so it can follow animated
 * objects; return null for a zone to leave it out. Use inside a `Canvas`.
 */
export function useCanvasZones(
  zones: () => Record<string, WorldZone | null>,
  onFrame: (zones: Record<string, ZoneShape & { visible: boolean }>) => void,
) {
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const latest = useRef({ zones, onFrame });
  latest.current = { zones, onFrame };
  useFrame(() => {
    const out: Record<string, ZoneShape & { visible: boolean }> = {};
    for (const [name, zone] of Object.entries(latest.current.zones()))
      if (zone) out[name] = projectZoneToCanvas(zone, camera, size);
    latest.current.onFrame(out);
  });
}
