import { readFileSync } from "node:fs";
import {
  AtlasAttachmentLoader,
  SkeletonJson,
  SkeletonMesh,
  TextureAtlas,
} from "@esotericsoftware/spine-threejs";
import { describe, expect, it } from "vite-plus/test";
import { boneWorldPosition } from "../src/anchors";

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

describe("bone anchors", () => {
  it("puts a bone in world space through the mesh's transform", () => {
    const mesh = spineboy();
    const head = mesh.skeleton.findBone("head")!.appliedPose;
    const local = boneWorldPosition(mesh, "head")!;
    expect(local.x).toBeCloseTo(head.worldX);
    expect(local.y).toBeCloseTo(head.worldY);
    mesh.position.set(100, -20, 0);
    mesh.scale.set(0.5, 0.5, 1);
    const moved = boneWorldPosition(mesh, "head")!;
    expect(moved.x).toBeCloseTo(100 + head.worldX * 0.5);
    expect(moved.y).toBeCloseTo(-20 + head.worldY * 0.5);
  });

  it("follows mirroring and offsets along the bone", () => {
    const mesh = spineboy();
    const plain = boneWorldPosition(mesh, "head")!.clone();
    mesh.skeleton.scaleX = -1;
    mesh.skeleton.updateWorldTransform(2);
    expect(boneWorldPosition(mesh, "head")!.x).toBeCloseTo(-plain.x);
    const pose = mesh.skeleton.findBone("head")!.appliedPose;
    const ahead = boneWorldPosition(mesh, { bone: "head", x: 10 })!;
    expect(ahead.x).toBeCloseTo(pose.worldX + pose.a * 10);
    expect(ahead.y).toBeCloseTo(pose.worldY + pose.c * 10);
  });

  it("returns null for a bone the skeleton lacks", () => {
    expect(boneWorldPosition(spineboy(), "no-such-bone")).toBeNull();
  });
});
