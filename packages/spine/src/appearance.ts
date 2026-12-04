import {
  SkeletonMesh,
  type Skeleton,
  type SkeletonData,
  type Skin,
} from "@esotericsoftware/spine-threejs";
import { MeshBasicMaterial } from "three";
import { applySlotTints, type SpineSlotTint } from "./colors";
import { flippedSkins, hiddenSlots, resolveSkin, skinNames, type SpineFlipSkins } from "./skins";
import type { SpineSlotHides } from "./skins";
import { applyHolds, heldAnimations, type SpineHolds } from "./transitions";

/**
 * The pieces that turn a skeleton and a chosen look into what's drawn, shared by `SpineSprite` and
 * `snapshotSpine` so a portrait always matches the sprite on stage.
 */

/** Material settings, applied when the skeleton mesh is created. */
export interface SpineMaterialOptions {
  alphaTest?: number;
  depthTest?: boolean;
  depthWrite?: boolean;
  toneMapped?: boolean;
  /** Spine's two-color tint (dark color) support. */
  twoColorTint?: boolean;
}

/** A skeleton mesh with the material settings sprites use. */
export function createSpineMesh(data: SkeletonData, material: SpineMaterialOptions = {}) {
  const {
    alphaTest = 0.001,
    depthTest = true,
    depthWrite = false,
    toneMapped = false,
    twoColorTint = true,
  } = material;
  return new SkeletonMesh({
    skeletonData: data,
    twoColorTint,
    materialFactory: (parameters) =>
      new MeshBasicMaterial({ ...parameters, alphaTest, depthTest, depthWrite, toneMapped }),
  });
}

/** The rig's flip skins for the worn skins, leaving out ones this skeleton doesn't have. */
export function availableFlipSkins(
  data: SkeletonData,
  flipSkins: SpineFlipSkins | undefined,
  skin: string | readonly string[] | null | undefined,
): string[] {
  return flippedSkins(flipSkins, skin).filter((name) => !!data.findSkin(name));
}

/**
 * The runtime skin for the worn skins plus any flip skins, which go on last so they win. Without
 * flip skins it's `resolveSkin(data, worn)`.
 */
export function wornSkin(
  data: SkeletonData,
  worn: string | readonly string[] | null | undefined,
  flips: readonly string[] = [],
): Skin | null {
  return resolveSkin(data, flips.length ? [...skinNames(worn), ...flips] : worn);
}

/** The animations the rig's `holds` hold for the worn skins, leaving out ones this skeleton lacks. */
export function availableHolds(
  data: SkeletonData,
  holds: SpineHolds | undefined,
  skin: string | readonly string[] | null | undefined,
): string[] {
  return heldAnimations(holds, skin).filter((name) => !!data.findAnimation(name));
}

/**
 * Applies held animations to a base animation and its overlay tracks: a held animation replaces
 * the base or a track in its folder, or is added as a track when none plays one.
 */
export function holdAnimations<T extends { animation: string }>(
  animation: string | undefined,
  tracks: readonly T[] | undefined,
  held: readonly string[],
): { base: string | undefined; tracks: (T | { animation: string })[] } {
  const base = animation && applyHolds([animation], held)[0];
  const names = applyHolds(
    (tracks ?? []).map((track) => track.animation),
    held.filter((name) => name !== base),
  );
  return {
    base: base || undefined,
    tracks: names.map((name, i) => ({ ...tracks?.[i], animation: name }) as T),
  };
}

export interface SpineSlotAppearance {
  /** The runtime skin to wear (see `wornSkin`). */
  skin: Skin | null;
  /** The worn skin names, for `hides`. */
  worn?: string | readonly string[] | null;
  /** Slot attachment overrides; `null` hides a slot. */
  attachments?: Readonly<Record<string, string | null>>;
  tints?: ReadonlyMap<string, SpineSlotTint>;
  hides?: SpineSlotHides;
}

/**
 * Wears a skin and resets the slots to the setup pose, then applies attachment overrides, tints
 * and hidden slots. Animations applied afterwards still win where they key a slot.
 */
export function applyAppearance(skeleton: Skeleton, appearance: SpineSlotAppearance) {
  skeleton.setSkin(appearance.skin);
  skeleton.setupPoseSlots();
  for (const [slot, name] of Object.entries(appearance.attachments ?? {}))
    skeleton.setAttachment(slot, name);
  if (appearance.tints) applySlotTints(skeleton, appearance.tints);
  // Transparent rather than detached, so animations keying the attachment can't show it.
  for (const name of hiddenSlots(appearance.hides, appearance.worn)) {
    const slot = skeleton.findSlot(name);
    if (slot) slot.pose.color.a = 0;
  }
}
