/**
 * Hit zones: simple 2D shapes for pointer hit-testing, in any one coordinate space (usually CSS
 * pixels on the canvas, as `projectToCanvas` gives them). A circle is a point with a radius; a
 * capsule is a segment with a radius, which fits limbs. Pure functions, so they test without a
 * renderer.
 */

export type ZoneShape =
  | { kind: "circle"; x: number; y: number; r: number }
  | { kind: "capsule"; ax: number; ay: number; bx: number; by: number; r: number };

export interface Point2 {
  x: number;
  y: number;
}

/** The closest point of a zone's core (its center, or its segment) to `p`. */
export function zoneCore(shape: ZoneShape, p: Point2): Point2 {
  if (shape.kind === "circle") return { x: shape.x, y: shape.y };
  const dx = shape.bx - shape.ax;
  const dy = shape.by - shape.ay;
  const len2 = dx * dx + dy * dy;
  const t = len2
    ? Math.max(0, Math.min(1, ((p.x - shape.ax) * dx + (p.y - shape.ay) * dy) / len2))
    : 0;
  return { x: shape.ax + t * dx, y: shape.ay + t * dy };
}

/** A zone's middle: its center, or its segment's midpoint. */
export function zoneCenter(shape: ZoneShape): Point2 {
  return shape.kind === "circle"
    ? { x: shape.x, y: shape.y }
    : { x: (shape.ax + shape.bx) / 2, y: (shape.ay + shape.by) / 2 };
}

/** Distance from `p` to a zone's core (0 on its center line). */
export function zoneCoreDistance(shape: ZoneShape, p: Point2) {
  const core = zoneCore(shape, p);
  return Math.hypot(p.x - core.x, p.y - core.y);
}

/** Signed distance from `p` to a zone's edge: negative inside, 0 on the edge, positive outside. */
export const zoneDistance = (shape: ZoneShape, p: Point2) => zoneCoreDistance(shape, p) - shape.r;

export interface ZoneHit<K extends string = string> {
  name: K;
  /** Signed distance to the zone's edge (negative inside). */
  distance: number;
  inside: boolean;
  /** The closest point of the zone's core: where to snap a cursor or a marker. */
  snap: Point2;
}

export interface HitTestOptions<K extends string> {
  /**
   * How far outside a zone still counts, as a magnet: the nearest zone within this distance of
   * the pointer is hit even when the pointer is outside every zone. 0 by default.
   */
  snap?: number;
  /** Only these zones can be hit, e.g. the ones the held tool works on. */
  accept?: (name: K) => boolean;
  /** Breaks ties between overlapping zones: higher wins. 0 by default. */
  priority?: (name: K) => number;
}

/**
 * The zone under (or nearest to) a point. Zones the point is inside beat zones it's only near;
 * among those, higher priority wins, then the zone whose core is closest. Measuring to the core
 * rather than the edge means a small zone on top of a big one (a hand over the stomach) wins near
 * its own center, and the big one wins elsewhere. Returns null when nothing is within `snap`.
 */
export function hitTestZones<K extends string>(
  zones: Readonly<Partial<Record<K, ZoneShape>>>,
  p: Point2,
  options: HitTestOptions<K> = {},
): ZoneHit<K> | null {
  const { snap = 0, accept, priority } = options;
  let best: (ZoneHit<K> & { core: number; priority: number }) | null = null;
  for (const name of Object.keys(zones) as K[]) {
    const shape = zones[name];
    if (!shape || (accept && !accept(name))) continue;
    const core = zoneCore(shape, p);
    const coreDistance = Math.hypot(p.x - core.x, p.y - core.y);
    const distance = coreDistance - shape.r;
    if (distance > snap) continue;
    const hit = {
      name,
      distance,
      inside: distance <= 0,
      snap: core,
      core: coreDistance,
      priority: priority?.(name) ?? 0,
    };
    if (
      !best ||
      (hit.inside && !best.inside) ||
      (hit.inside === best.inside &&
        (hit.inside
          ? hit.priority > best.priority || (hit.priority === best.priority && hit.core < best.core)
          : hit.distance < best.distance))
    )
      best = hit;
  }
  if (!best) return null;
  return { name: best.name, distance: best.distance, inside: best.inside, snap: best.snap };
}
