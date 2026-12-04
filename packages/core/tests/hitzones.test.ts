import { describe, expect, it } from "vite-plus/test";
import { OrthographicCamera } from "three";
import { hitTestZones, zoneCenter, zoneCore, zoneDistance, type ZoneShape } from "../src/hitzones";
import { projectZoneToCanvas } from "../src/projection";

const circle = (x: number, y: number, r: number): ZoneShape => ({ kind: "circle", x, y, r });
const capsule = (ax: number, ay: number, bx: number, by: number, r: number): ZoneShape => ({
  kind: "capsule",
  ax,
  ay,
  bx,
  by,
  r,
});

describe("zone geometry", () => {
  it("measures signed distance to a circle's edge", () => {
    const zone = circle(10, 10, 5);
    expect(zoneDistance(zone, { x: 10, y: 10 })).toBe(-5);
    expect(zoneDistance(zone, { x: 15, y: 10 })).toBe(0);
    expect(zoneDistance(zone, { x: 10, y: 22 })).toBe(7);
  });

  it("measures a capsule from its segment, clamped at the ends", () => {
    const zone = capsule(0, 0, 100, 0, 10);
    expect(zoneDistance(zone, { x: 50, y: 4 })).toBe(-6);
    expect(zoneCore(zone, { x: 50, y: 4 })).toEqual({ x: 50, y: 0 });
    expect(zoneDistance(zone, { x: 130, y: 0 })).toBe(20);
    expect(zoneCore(zone, { x: -30, y: 40 })).toEqual({ x: 0, y: 0 });
    expect(zoneCenter(zone)).toEqual({ x: 50, y: 0 });
  });

  it("treats a zero-length capsule as a circle", () => {
    expect(zoneDistance(capsule(5, 5, 5, 5, 3), { x: 5, y: 9 })).toBe(1);
  });
});

describe("hit-testing", () => {
  const zones = {
    body: capsule(0, 0, 0, 200, 50),
    hand: circle(30, 100, 15),
    head: circle(0, -60, 30),
  };

  it("hits the zone under the pointer, or nothing", () => {
    expect(hitTestZones(zones, { x: 0, y: -60 })?.name).toBe("head");
    expect(hitTestZones(zones, { x: 300, y: 0 })).toBeNull();
  });

  it("prefers a small zone near its own center over a big zone it sits on", () => {
    expect(hitTestZones(zones, { x: 30, y: 100 })?.name).toBe("hand");
    // Inside both, but nearer the body's center line than the hand's center.
    expect(hitTestZones(zones, { x: 5, y: 110 })?.name).toBe("body");
  });

  it("lets priority break ties between overlapping zones", () => {
    const priority = (name: string) => (name === "body" ? 1 : 0);
    expect(hitTestZones(zones, { x: 30, y: 100 }, { priority })?.name).toBe("body");
  });

  it("snaps to the nearest zone within the magnet distance", () => {
    const hit = hitTestZones(zones, { x: 80, y: -70 }, { snap: 60 });
    expect(hit).toMatchObject({ name: "head", inside: false });
    expect(hit?.snap).toEqual({ x: 0, y: -60 });
    expect(hitTestZones(zones, { x: 80, y: -70 }, { snap: 40 })).toBeNull();
  });

  it("only hits accepted zones, snapping past ones that aren't", () => {
    const hit = hitTestZones(zones, { x: 0, y: -60 }, { snap: 80, accept: (n) => n !== "head" });
    expect(hit?.name).toBe("body");
    expect(hit?.inside).toBe(false);
  });

  it("skips missing zones", () => {
    expect(hitTestZones({ a: undefined, b: circle(0, 0, 5) }, { x: 0, y: 0 })?.name).toBe("b");
  });
});

describe("projecting zones", () => {
  it("maps a world circle and capsule to canvas pixels, radius included", () => {
    const camera = new OrthographicCamera(-640, 640, 360, -360, 0.1, 2000);
    camera.position.set(0, 0, 1000);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    const size = { width: 640, height: 360 };
    const round = (shape: object) =>
      Object.fromEntries(
        Object.entries(shape).map(([k, v]) => [k, typeof v === "number" ? Math.round(v) : v]),
      );
    expect(
      round(
        projectZoneToCanvas({ kind: "circle", center: { x: 0, y: 0, z: 0 }, r: 40 }, camera, size),
      ),
    ).toEqual({ kind: "circle", x: 320, y: 180, r: 20, visible: true });
    expect(
      round(
        projectZoneToCanvas(
          { kind: "capsule", a: { x: -200, y: 100, z: 0 }, b: { x: 200, y: 100, z: 0 }, r: 20 },
          camera,
          size,
        ),
      ),
    ).toEqual({ kind: "capsule", ax: 220, ay: 130, bx: 420, by: 130, r: 10, visible: true });
  });
});
