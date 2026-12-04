import { describe, expect, it } from "vite-plus/test";
import { Group, OrthographicCamera } from "three";
import { objectPointToWorld, projectToCanvas } from "../src/projection";

/** A camera framing x −640…640 and y −360…360, like a 1280×720 design space. */
function camera() {
  const result = new OrthographicCamera(-640, 640, 360, -360, 0.1, 2000);
  result.position.set(0, 0, 1000);
  result.updateMatrixWorld();
  result.updateProjectionMatrix();
  return result;
}

describe("canvas projection", () => {
  it("maps world points to CSS pixels from the canvas's top-left corner", () => {
    const size = { width: 640, height: 360 };
    expect(projectToCanvas({ x: 0, y: 0, z: 0 }, camera(), size)).toEqual({
      x: 320,
      y: 180,
      visible: true,
    });
    const corner = projectToCanvas({ x: -640, y: 360, z: 0 }, camera(), size);
    expect(corner.x).toBeCloseTo(0);
    expect(corner.y).toBeCloseTo(0);
    expect(projectToCanvas({ x: 640, y: -180, z: 0 }, camera(), size)).toMatchObject({
      x: 640,
      y: 270,
    });
  });

  it("marks points outside the canvas as hidden", () => {
    expect(
      projectToCanvas({ x: 900, y: 0, z: 0 }, camera(), { width: 640, height: 360 }).visible,
    ).toBe(false);
  });

  it("follows an object's transform", () => {
    const group = new Group();
    group.position.set(100, -50, 0);
    group.scale.set(2, 2, 1);
    expect(objectPointToWorld(group, 10, 10).toArray()).toEqual([120, -30, 0]);
  });
});
