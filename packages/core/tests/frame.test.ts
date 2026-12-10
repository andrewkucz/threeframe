import { OrthographicCamera } from "three";
import { describe, expect, it } from "vite-plus/test";
import {
  canvasToDesign,
  clientToDesign,
  designToCanvas,
  designToWorld,
  fitStage,
  stageLayerStyle,
  supportsStandardZoom,
  worldToDesign,
} from "../src/frame";
import { projectToCanvas } from "../src/projection";

const design = { width: 1280, height: 720 };

/** The camera `Camera2D` sets up for a viewport (unpanned, unzoomed). */
function camera2D(viewport: { width: number; height: number }, fit: "contain" | "cover") {
  const zoom =
    (fit === "contain" ? Math.min : Math.max)(
      viewport.width / design.width,
      viewport.height / design.height,
    ) || 1;
  const camera = new OrthographicCamera(
    -viewport.width / (2 * zoom),
    viewport.width / (2 * zoom),
    viewport.height / (2 * zoom),
    -viewport.height / (2 * zoom),
    0.1,
    2000,
  );
  camera.position.set(0, 0, 1000.05);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return camera;
}

describe("fitStage", () => {
  it("letterboxes a wide viewport at the sides", () => {
    expect(fitStage({ width: 2000, height: 720 }, design)).toEqual({
      scale: 1,
      left: 360,
      top: 0,
      width: 1280,
      height: 720,
    });
  });

  it("letterboxes a tall viewport above and below", () => {
    const fit = fitStage({ width: 640, height: 1000 }, design);
    expect(fit.scale).toBe(0.5);
    expect(fit.left).toBe(0);
    expect(fit.top).toBe(320);
    expect(fit.width).toBe(640);
    expect(fit.height).toBe(360);
  });

  it("crops with cover, with negative offsets", () => {
    const fit = fitStage({ width: 640, height: 720 }, design, "cover");
    expect(fit.scale).toBe(1);
    expect(fit.left).toBe(-320);
    expect(fit.top).toBe(0);
  });

  it("gives an empty viewport scale 1, like the camera", () => {
    const fit = fitStage({ width: 0, height: 0 }, design);
    expect(fit.scale).toBe(1);
    expect(fit.left).toBe(-640);
    expect(fit.top).toBe(-360);
  });

  it("rejects an empty design size", () => {
    expect(() => fitStage({ width: 100, height: 100 }, { width: 0, height: 720 })).toThrow();
  });

  it("lines up with Camera2D's projection", () => {
    for (const [viewport, mode] of [
      [{ width: 1600, height: 700 }, "contain"],
      [{ width: 500, height: 900 }, "contain"],
      [{ width: 500, height: 900 }, "cover"],
    ] as const) {
      const fit = fitStage(viewport, design, mode);
      const camera = camera2D(viewport, mode);
      for (const world of [
        { x: 0, y: 0 },
        { x: -640, y: 360 },
        { x: 300, y: -200 },
      ]) {
        const projected = projectToCanvas({ ...world, z: 0 }, camera, viewport);
        const expected = designToCanvas(worldToDesign(world, design), fit);
        expect(projected.x).toBeCloseTo(expected.x, 6);
        expect(projected.y).toBeCloseTo(expected.y, 6);
      }
    }
  });
});

describe("design-space converters", () => {
  const fit = fitStage({ width: 640, height: 1000 }, design);

  it("round-trips canvas and design points", () => {
    expect(canvasToDesign({ x: 0, y: 320 }, fit)).toEqual({ x: 0, y: 0 });
    expect(canvasToDesign({ x: 640, y: 680 }, fit)).toEqual({ x: 1280, y: 720 });
    const point = { x: 123, y: 456 };
    const back = canvasToDesign(designToCanvas(point, fit), fit);
    expect(back.x).toBeCloseTo(123);
    expect(back.y).toBeCloseTo(456);
  });

  it("maps client coordinates through the frame's rect", () => {
    expect(clientToDesign(110, 340, { left: 10, top: 20 }, fit)).toEqual({ x: 200, y: 0 });
  });

  it("converts between world and design units", () => {
    expect(worldToDesign({ x: 0, y: 0 }, design)).toEqual({ x: 640, y: 360 });
    expect(worldToDesign({ x: -640, y: 360 }, design)).toEqual({ x: 0, y: 0 });
    expect(designToWorld({ x: 1280, y: 720 }, design)).toEqual({ x: 640, y: -360 });
  });
});

describe("stageLayerStyle", () => {
  const fit = fitStage({ width: 900, height: 520 }, design);

  it("zooms by default, with its offsets in design pixels", () => {
    const style = stageLayerStyle(fit, design);
    expect(style.zoom).toBe(fit.scale);
    expect(style.width).toBe(1280);
    expect(style.height).toBe(720);
    // `zoom` multiplies the offsets back up to the fit's CSS pixels.
    expect((style.left as number) * fit.scale).toBeCloseTo(fit.left, 9);
    expect((style.top as number) * fit.scale).toBeCloseTo(fit.top, 9);
    expect(style.transform).toBeUndefined();
    expect(style.pointerEvents).toBe("none");
    expect(style["--tf-stage-scale"]).toBe(fit.scale);
  });

  it("scales with a transform when asked", () => {
    const style = stageLayerStyle(fit, design, "transform");
    expect(style.zoom).toBeUndefined();
    expect(style.left).toBe(0);
    expect(style.top).toBe(0);
    expect(style.transform).toBe(`translate(${fit.left}px, ${fit.top}px) scale(${fit.scale})`);
    expect(style.transformOrigin).toBe("0 0");
    expect(style["--tf-stage-scale"]).toBe(fit.scale);
  });

  it("places a cropped (cover) layer at negative offsets", () => {
    const cover = fitStage({ width: 640, height: 720 }, design, "cover");
    const style = stageLayerStyle(cover, design);
    expect(style.left).toBe(-320);
    expect(style.top).toBe(0);
    expect(style.zoom).toBe(1);
  });

  it("has no standard zoom without a DOM, so layers fall back to transforms", () => {
    expect(supportsStandardZoom()).toBe(false);
  });
});
