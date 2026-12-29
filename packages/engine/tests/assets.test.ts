import type { SpriteDefinition } from "@threeframe/game";
import { describe, expect, it } from "vite-plus/test";
import { spriteAsset, spriteViewAssets, stageAssets } from "../src/game/assets";

const sprite: SpriteDefinition = {
  skeleton: "ada.json",
  atlas: "ada.atlas",
  talk: "talk",
  hides: { gloves: ["hands"] },
  views: [
    { name: "front-left" },
    { name: "side-left", skeleton: "side.json", atlas: "side.atlas", flip: true },
    { name: "side-right", skeleton: "side.json", atlas: "side.atlas" },
    { name: "front-right", flip: true },
  ],
};

describe("sprite assets", () => {
  it("draw every view in order, sharing the asset of mirrored ones", () => {
    const views = spriteViewAssets(sprite, { skin: ["coat"], colors: { hair: "#222222" } });
    expect(views.map((view) => [view.name, view.flip])).toEqual([
      ["front-left", false],
      ["side-left", true],
      ["side-right", false],
      ["front-right", true],
    ]);
    expect(views[1].asset).toBe(views[2].asset);
    expect(views[0].asset).toBe(views[3].asset);
    expect(views[0].asset.key).not.toBe(views[1].asset.key);
    for (const { asset } of views)
      expect(asset).toMatchObject({
        skin: ["coat"],
        colors: { hair: "#222222" },
        talk: "talk",
        hides: sprite.hides,
      });
  });

  it("share a load with the same sprite on a stage", () => {
    const world = {
      stage: { width: 1280, height: 720 },
      characters: { ada: { name: "Ada", sprite } },
    };
    expect(stageAssets(world).sprite("ada", "side-left")!.key).toBe(
      spriteAsset(sprite, {}, "side-right").key,
    );
  });

  it("have no views to give for a sprite drawn one way", () => {
    expect(spriteViewAssets({ skeleton: "ada.json", atlas: "ada.atlas" })).toEqual([]);
    expect(spriteAsset({ skeleton: "ada.json", atlas: "ada.atlas" }).key).toContain("ada.json");
  });
});
