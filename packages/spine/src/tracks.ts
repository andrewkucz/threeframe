import type { AnimationState } from "@esotericsoftware/spine-threejs";
import { easeMix, folderOf, playAnimation, type SpineTransition } from "./transitions";

/** An animation blended above the base animation. Entries play on tracks 1, 2, … in order. */
export interface SpineTrack {
  animation: string;
  loop?: boolean;
  /** Blend weight from 0 to 1. */
  alpha?: number;
  timeScale?: number;
}

/**
 * The first of the tracks for held animations that none of a sprite's `tracks` play, above those.
 * They're apart so that adding or removing a track (an expression) never moves a held pose to
 * another track, which would blend it with itself and dip through the setup pose.
 */
export const HOLD_TRACK = 20;

/** What each track plays, by its index. */
export type PlayedTracks = ReadonlyMap<number, SpineTrack>;

/**
 * Gives tracks their indexes: a sprite's own from 1 up in order, and held ones from `HOLD_TRACK`,
 * each staying where the last of its folder played.
 */
export function placeTracks(
  own: readonly SpineTrack[],
  held: readonly SpineTrack[],
  previous: PlayedTracks = new Map(),
): Map<number, SpineTrack> {
  const placed = new Map(own.map((track, i) => [i + 1, track]));
  const key = ({ animation }: SpineTrack) => folderOf(animation) || animation;
  const kept = held.map(
    (track) => [...previous].find(([i, last]) => i >= HOLD_TRACK && key(last) === key(track))?.[0],
  );
  held.forEach((track, n) => {
    let index = kept[n];
    if (index === undefined || placed.has(index)) {
      index = HOLD_TRACK;
      while (placed.has(index) || kept.includes(index)) index++;
    }
    placed.set(index, track);
  });
  return placed;
}

/** Plays what changed since `previous`, so unchanged tracks keep playing, and mixes out the rest. */
export function applyTracks(
  state: AnimationState,
  next: PlayedTracks,
  previous: PlayedTracks = new Map(),
  transitions?: readonly SpineTransition[],
) {
  for (const [index, track] of next) {
    const before = previous.get(index);
    const loop = track.loop ?? true;
    if (before?.animation !== track.animation || (before.loop ?? true) !== loop)
      playAnimation(state, index, track.animation, loop, transitions);
    for (let entry = state.getTrack(index); entry; entry = entry.next) {
      entry.alpha = Math.min(1, Math.max(0, track.alpha ?? 1));
      entry.timeScale = Math.max(0, track.timeScale ?? 1);
    }
  }
  // Mixing out to an empty animation returns keyed bones and slots to the setup pose.
  for (const index of previous.keys())
    if (!next.has(index)) easeMix(state.setEmptyAnimation(index, state.data.defaultMix));
}
