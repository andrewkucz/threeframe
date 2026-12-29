import {
  type AnimationStateListener,
  type SkeletonMesh,
  type TrackEntry,
} from "@esotericsoftware/spine-threejs";
import { useFrame, type ThreeElements } from "@react-three/fiber";
import { useAsset, useDisposable, type Asset } from "@threeframe/core";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { AmbientPlayer, setTalking, type SpineAmbient } from "./ambient";
import {
  applyAppearance,
  availableFlipSkins,
  availableHolds,
  createSpineMesh,
  holdAnimations,
  wornSkin,
  type SpineMaterialOptions,
} from "./appearance";
import type { SpineAppearance, SpineAssetData, SpineRig } from "./assets";
import { slotTints, type SpineColors } from "./colors";
import { applyTracks, placeTracks, type PlayedTracks, type SpineTrack } from "./tracks";
import { easeMix, playAnimation } from "./transitions";

export interface SpineSpriteHandle {
  mesh: SkeletonMesh;
  /** Sets an animation, through any of the asset's `transitions` from the current one. */
  play: (animation: string, loop?: boolean, track?: number) => TrackEntry;
  queue: (animation: string, loop?: boolean, delay?: number, track?: number) => TrackEntry;
  clear: (track?: number, mix?: number) => void;
}
/** An animation queued after the base animation. */
export interface SpineQueuedAnimation {
  animation: string;
  loop?: boolean;
  /** Seconds after the previous entry starts; 0 queues it for when the previous one completes. */
  delay?: number;
}
export interface SpineSpriteProps extends Omit<ThreeElements["group"], "ref"> {
  /** A `spineAsset`, whose `skin`/`attachments` are used when the props are omitted. */
  asset: Asset<SpineAssetData> & SpineAppearance & SpineRig;
  /* Animation */
  /** Base animation on track 0. Omit to show the setup pose. */
  animation?: string;
  loop?: boolean;
  /** Played once each after `animation`, in order. */
  queue?: readonly SpineQueuedAnimation[];
  /**
   * Extra animations blended above the base on tracks 1, 2, …, e.g. a blink, aim or held pose.
   * Only tracks whose animation changes restart.
   */
  tracks?: readonly SpineTrack[];
  /** Plays the asset's `talk` animation, e.g. while the character's line types out. */
  talking?: boolean;
  paused?: boolean;
  timeScale?: number;
  /** Default blend time in seconds when animations change. Blends ease in and out. */
  mixDuration?: number;
  /** Per-transition blend times, as `[from, to, seconds]`. */
  mixes?: readonly (readonly [from: string, to: string, seconds: number])[];
  /* Appearance */
  /**
   * One skin, or several combined in order (for mix-and-match outfits). Defaults to the asset's
   * `skin`, then the default skin; pass `[]` for the default skin explicitly.
   */
  skin?: string | readonly string[];
  /**
   * Slot attachment overrides by slot name, applied over the skin's setup pose: an attachment
   * (placeholder) name to show, or `null` to hide the slot. Animations keying a slot still win.
   * Defaults to the asset's `attachments`; pass `{}` for none.
   */
  attachments?: Readonly<Record<string, string | null>>;
  /**
   * Colors by the asset's color group (e.g. `{ hair: "#c1b01c" }`) or by slot name, replacing the
   * slots' setup colors. Defaults to the asset's `colors`; animations keying a slot's color win.
   */
  colors?: SpineColors;
  /** Mirrors the sprite, wearing the asset's `flipSkins` for the worn skins. */
  flipX?: boolean;
  flipY?: boolean;
  tint?: string;
  opacity?: number;
  material?: SpineMaterialOptions;
  /* Events */
  listener?: AnimationStateListener;
  onReady?: (handle: SpineSpriteHandle) => void;
}

export const SpineSprite = forwardRef<SpineSpriteHandle, SpineSpriteProps>(function SpineSprite(
  {
    asset,
    animation,
    loop = true,
    queue,
    tracks,
    talking = false,
    paused = false,
    timeScale = 1,
    mixDuration = 0.25,
    mixes,
    skin = asset.skin,
    attachments = asset.attachments,
    colors = asset.colors,
    flipX = false,
    flipY = false,
    tint = "#ffffff",
    opacity = 1,
    material,
    listener,
    onReady,
    ...props
  },
  ref,
) {
  const { data } = useAsset(asset);
  const {
    alphaTest = 0.001,
    depthTest = true,
    depthWrite = false,
    toneMapped = false,
    twoColorTint = true,
  } = material ?? {};
  const mesh = useMemo(
    () => createSpineMesh(data, { alphaTest, depthTest, depthWrite, toneMapped, twoColorTint }),
    [data, alphaTest, depthTest, depthWrite, toneMapped, twoColorTint],
  );
  useDisposable(mesh, (value) => {
    value.state.clearListeners();
    value.dispose();
  });
  const latest = useRef({ listener, onReady, transitions: asset.transitions });
  latest.current = { listener, onReady, transitions: asset.transitions };
  const handle = useMemo<SpineSpriteHandle>(
    () => ({
      mesh,
      play: (name, looping = true, track = 0) =>
        playAnimation(mesh.state, track, name, looping, latest.current.transitions),
      queue: (name, looping = false, delay = 0, track = 0) =>
        easeMix(mesh.state.addAnimation(track, name, looping, delay)),
      clear: (track = 0, mix = 0.2) => {
        easeMix(mesh.state.setEmptyAnimation(track, mix));
      },
    }),
    [mesh],
  );
  useImperativeHandle(ref, () => handle, [handle]);
  useEffect(() => {
    latest.current.onReady?.(handle);
  }, [handle]);
  useEffect(() => {
    const bridge: AnimationStateListener = {
      start: (entry) => latest.current.listener?.start?.(entry),
      interrupt: (entry) => latest.current.listener?.interrupt?.(entry),
      end: (entry) => latest.current.listener?.end?.(entry),
      dispose: (entry) => latest.current.listener?.dispose?.(entry),
      complete: (entry) => latest.current.listener?.complete?.(entry),
      event: (entry, event) => latest.current.listener?.event?.(entry, event),
    };
    mesh.state.addListener(bridge);
    return () => mesh.state.removeListener(bridge);
  }, [mesh]);
  const mixKey = JSON.stringify(mixes ?? []);
  useEffect(() => {
    const stateData = mesh.state.data;
    stateData.defaultMix = Math.max(0, mixDuration);
    stateData.animationToMixTime = {};
    for (const [from, to, seconds] of JSON.parse(mixKey) as [string, string, number][])
      stateData.setMix(from, to, Math.max(0, seconds));
  }, [mesh, mixDuration, mixKey]);
  // Animations the worn skins hold (that this skeleton has) replace animations in their folder.
  const heldKey = JSON.stringify(availableHolds(data, asset.holds, skin));
  const held = JSON.parse(heldKey) as string[];
  const { base, tracks: heldTracks } = holdAnimations(animation, tracks, held);
  const queueKey = JSON.stringify(queue ?? []);
  useEffect(() => {
    if (base) {
      playAnimation(mesh.state, 0, base, loop, latest.current.transitions);
      for (const entry of JSON.parse(queueKey) as SpineQueuedAnimation[])
        easeMix(mesh.state.addAnimation(0, entry.animation, entry.loop ?? false, entry.delay ?? 0));
    } else {
      mesh.state.clearTrack(0);
      mesh.skeleton.setupPose();
    }
    mesh.update(0);
  }, [mesh, base, loop, queueKey]);
  // `holdAnimations` puts the held ones none of `tracks` play at the end; those get their own tracks.
  const own = tracks?.length ?? 0;
  const trackKey = JSON.stringify([heldTracks.slice(0, own), heldTracks.slice(own)]);
  // The tracks last applied to this mesh, so unchanged tracks keep playing.
  const applied = useRef<{ mesh: SkeletonMesh; tracks: PlayedTracks } | null>(null);
  useEffect(() => {
    const [mine, held] = JSON.parse(trackKey) as [SpineTrack[], SpineTrack[]];
    const previous = applied.current?.mesh === mesh ? applied.current.tracks : undefined;
    const next = placeTracks(mine, held, previous);
    applyTracks(mesh.state, next, previous, latest.current.transitions);
    applied.current = { mesh, tracks: next };
    mesh.update(0);
  }, [mesh, trackKey]);
  useEffect(() => {
    setTalking(mesh.state, asset.talk, talking);
  }, [mesh, asset.talk, talking]);
  const ambientKey = JSON.stringify(asset.ambient ?? []);
  const ambient = useMemo(
    () => new AmbientPlayer(mesh.state, JSON.parse(ambientKey) as SpineAmbient[]),
    [mesh, ambientKey],
  );
  useEffect(() => () => ambient.stop(), [ambient]);
  const skinKey = JSON.stringify(skin ?? null);
  // While flipped, the asset's flip skins for the worn skins go on last, so they win.
  // (Ones this skeleton doesn't have are skipped, so several views of a character can share them.)
  const flipKey = JSON.stringify(flipX ? availableFlipSkins(data, asset.flipSkins, skin) : []);
  const resolvedSkin = useMemo(
    () =>
      wornSkin(
        data,
        JSON.parse(skinKey) as string | string[] | null,
        JSON.parse(flipKey) as string[],
      ),
    [data, skinKey, flipKey],
  );
  const attachmentKey = JSON.stringify(attachments ?? {});
  const colorKey = JSON.stringify(colors ?? {});
  const tints = useMemo(
    () => slotTints(asset.colorGroups, JSON.parse(colorKey) as SpineColors),
    [asset.colorGroups, colorKey],
  );
  // Depends on `animation` because clearing it resets the setup pose, which drops the overrides.
  useEffect(() => {
    applyAppearance(mesh.skeleton, {
      skin: resolvedSkin,
      worn: JSON.parse(skinKey) as string | string[] | null,
      attachments: JSON.parse(attachmentKey) as Record<string, string | null>,
      tints,
      hides: asset.hides,
    });
    mesh.update(0);
  }, [mesh, resolvedSkin, skinKey, asset.hides, attachmentKey, tints, base]);
  useEffect(() => {
    mesh.skeleton.scaleX = flipX ? -1 : 1;
    mesh.skeleton.scaleY = flipY ? -1 : 1;
    mesh.skeleton.color.setFromString(tint.replace(/^#/, ""));
    mesh.skeleton.color.a = Math.min(1, Math.max(0, opacity));
    mesh.update(0);
  }, [mesh, flipX, flipY, tint, opacity]);
  useFrame((_, delta) => {
    if (paused) return;
    const step = Math.min(delta, 0.1) * Math.max(0, timeScale);
    ambient.update(step);
    mesh.update(step);
  });
  return (
    <group {...props}>
      <primitive object={mesh} dispose={null} />
    </group>
  );
});
