import { readFileSync } from "node:fs";
import {
  AtlasAttachmentLoader,
  SkeletonJson,
  SkeletonMesh,
  TextureAtlas,
} from "@esotericsoftware/spine-threejs";
import type { Vector3 } from "three";
import { describe, expect, it } from "vite-plus/test";
import { boneWorldPosition } from "../src/anchors";
import { boneZoneWorld } from "../src/zones";

const read = (name: string) =>
  readFileSync(new URL(`./fixtures/spineboy/${name}`, import.meta.url));
function spineboy() {
  const atlas = new TextureAtlas(read("spineboy.atlas").toString());
  const data = new SkeletonJson(new AtlasAttachmentLoader(atlas)).readSkeletonData(
    JSON.parse(read("spineboy-pro.json").toString()),
  );
  const mesh = new SkeletonMesh({ skeletonData: data });
  mesh.skeleton.updateWorldTransform(2);
  return mesh;
}
const close = (a: Vector3, b: Vector3) => {
  expect(a.x).toBeCloseTo(b.x);
  expect(a.y).toBeCloseTo(b.y);
};

describe("bone zones", () => {
  it("puts a circle on a bone anchor, scaling its radius with the mesh", () => {
    const mesh = spineboy();
    mesh.position.set(50, 10, 0);
    mesh.scale.set(0.5, 0.5, 1);
    const zone = boneZoneWorld(mesh, { at: { bone: "head", x: 20 }, radius: 80 });
    expect(zone?.kind).toBe("circle");
    if (zone?.kind !== "circle") return;
    close(zone.center as Vector3, boneWorldPosition(mesh, { bone: "head", x: 20 })!);
    expect(zone.r).toBeCloseTo(40);
  });

  it("spans a capsule between two anchors", () => {
    const mesh = spineboy();
    const zone = boneZoneWorld(mesh, { from: "front-foot", to: "rear-foot", radius: 30 });
    if (zone?.kind !== "capsule") throw new Error("expected a capsule");
    close(zone.a as Vector3, boneWorldPosition(mesh, "front-foot")!);
    close(zone.b as Vector3, boneWorldPosition(mesh, "rear-foot")!);
  });

  it("follows a bone along its length, and keeps a positive radius when mirrored", () => {
    const mesh = spineboy();
    const length = mesh.skeleton.findBone("front-thigh")!.data.length;
    mesh.skeleton.scaleX = -1;
    mesh.skeleton.updateWorldTransform(2);
    const zone = boneZoneWorld(mesh, { along: "front-thigh", radius: 25, start: 0.5 });
    if (zone?.kind !== "capsule") throw new Error("expected a capsule");
    close(zone.a as Vector3, boneWorldPosition(mesh, { bone: "front-thigh", x: length / 2 })!);
    close(zone.b as Vector3, boneWorldPosition(mesh, { bone: "front-thigh", x: length })!);
    expect(zone.r).toBe(25);
  });

  it("returns null when the skeleton lacks a bone", () => {
    const mesh = spineboy();
    expect(boneZoneWorld(mesh, { at: "no-such-bone", radius: 5 })).toBeNull();
    expect(boneZoneWorld(mesh, { from: "head", to: "nope", radius: 5 })).toBeNull();
    expect(boneZoneWorld(mesh, { along: "nope", radius: 5 })).toBeNull();
  });
});
