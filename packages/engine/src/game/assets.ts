import { sourceKey, textureAsset, type Asset, type FileSource } from "@threeframe/core";
import {
  spriteView,
  type GamePackage,
  type SpriteDefinition,
  type StageWorld,
} from "@threeframe/game";
import { spineAsset, type SpineAppearance, type SpineAsset } from "@threeframe/spine";
import type { Texture } from "three";

/** The look a sprite's assets start with, and where its files are read from. */
export interface SpriteAssetOptions extends SpineAppearance {
  source?: FileSource;
}

/** The Spine asset that draws a sprite in one of its views (the first, or the sprite itself). */
export function spriteAsset(
  sprite: SpriteDefinition,
  options: SpriteAssetOptions = {},
  view?: string,
): SpineAsset {
  const { skeleton, atlas } = spriteView(sprite, view);
  return spineAsset({ ...sprite, ...options, skeleton, atlas });
}

/** One view of a sprite, ready to draw with a `SpineSprite`. */
export interface SpriteViewAsset {
  name: string;
  asset: SpineAsset;
  /** Mirror the sprite in this view (`flipX`). */
  flip: boolean;
}

/**
 * Every view of a sprite, in the order it turns. Views that mirror each other share an asset. For
 * drawing a manifest's sprite outside its stage: a character viewer, a dress-up screen.
 */
export function spriteViewAssets(
  sprite: SpriteDefinition,
  options: SpriteAssetOptions = {},
): SpriteViewAsset[] {
  const assets = new Map<string, SpineAsset>();
  return (sprite.views ?? []).map(({ name }) => {
    const { skeleton, atlas, flip } = spriteView(sprite, name);
    const key = `${skeleton}\n${atlas}`;
    if (!assets.has(key)) assets.set(key, spriteAsset(sprite, options, name));
    return { name, asset: assets.get(key)!, flip };
  });
}

/** Render assets for a world's characters and backdrops, created once per world and file source. */
export interface GameAssets {
  /** A character's sprite, in one of its views (the first, or the sprite itself, by default). */
  sprite(characterId: string, view?: string): SpineAsset | null;
  backdrop(backdropId: string): Asset<Texture> | null;
  /** Every renderable asset in the world, deduplicated, for preloading. */
  all(): Asset<unknown>[];
}

const cache = new WeakMap<StageWorld, Map<string, GameAssets>>();

/** Render assets for a world (a manifest, or one built in code) whose files are in `source`. */
export function stageAssets(world: StageWorld, source?: FileSource): GameAssets {
  let bySource = cache.get(world);
  if (!bySource) cache.set(world, (bySource = new Map()));
  const key = sourceKey(source);
  const cached = bySource.get(key);
  if (cached) return cached;
  const sprites = new Map<string, SpineAsset | null>();
  const textures = new Map<string, Asset<Texture> | null>();
  const assets: GameAssets = {
    sprite(id, view) {
      const character = world.characters?.[id];
      const shown = character?.sprite && spriteView(character.sprite, view);
      const key = `${id}\n${shown?.skeleton ?? ""}`;
      if (!sprites.has(key)) {
        sprites.set(
          key,
          character?.sprite && shown
            ? spriteAsset(
                character.sprite,
                {
                  source,
                  skin: character.skin,
                  attachments: character.attachments,
                  colors: character.colors,
                },
                view,
              )
            : null,
        );
      }
      return sprites.get(key)!;
    },
    backdrop(id) {
      if (!textures.has(id)) {
        const backdrop = world.backdrops?.[id];
        textures.set(id, backdrop?.type === "image" ? textureAsset(backdrop.image, source) : null);
      }
      return textures.get(id)!;
    },
    all() {
      const list = [
        ...Object.entries(world.characters ?? {}).flatMap(([id, character]) => [
          assets.sprite(id),
          ...(character.sprite?.views ?? []).map((view) => assets.sprite(id, view.name)),
        ]),
        ...Object.keys(world.backdrops ?? {}).map((id) => assets.backdrop(id)),
      ].filter((asset): asset is Asset<any> => !!asset);
      return [...new Map(list.map((asset) => [asset.key, asset])).values()];
    },
  };
  bySource.set(key, assets);
  return assets;
}

/** Render assets for a package's characters and backdrops. */
export const gameAssets = (pkg: GamePackage) => stageAssets(pkg.manifest, pkg.source);
