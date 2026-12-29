import type { AnimationState } from "@esotericsoftware/spine-threejs";

/**
 * A short animation played now and then for as long as a sprite is shown, such as a blink. Each
 * wait is a random time between the two in `every`, in seconds, so characters sharing a stage
 * don't move in step.
 */
export interface SpineAmbient {
  animation: string;
  every: readonly [min: number, max: number];
}

/** The track a sprite's talk animation plays on, above its base, `tracks` and held animations. */
export const TALK_TRACK = 30;
/** The first of the tracks ambient animations play on, one each. */
export const AMBIENT_TRACK = 31;

/** How soon an ambient animation that had to wait tries again, in seconds. */
const RETRY = 0.4;

/**
 * Whether anything playing already animates a part `animation` does (the same bone's rotation, the
 * same slot's attachment), leaving out what's on `except`.
 */
export function animatesSameParts(state: AnimationState, animation: string, except?: number) {
  const timelines = state.data.skeletonData.findAnimation(animation)?.timelines ?? [];
  return state.tracks.some(
    (entry, track) =>
      !!entry?.animation &&
      track !== except &&
      timelines.some((timeline) => entry.animation!.hasTimeline(timeline.propertyIds)),
  );
}

/**
 * Plays a sprite's ambient animations. One that's due waits while something else animates the same
 * parts, so a blink never opens eyes that an expression holds shut. Animations the skeleton lacks
 * are left out, so several skeletons of a character can share a list.
 */
export class AmbientPlayer {
  private readonly entries: { ambient: SpineAmbient; track: number; wait: number }[];
  private readonly state: AnimationState;
  private readonly random: () => number;
  constructor(
    state: AnimationState,
    ambients: readonly SpineAmbient[] = [],
    random: () => number = Math.random,
  ) {
    this.state = state;
    this.random = random;
    this.entries = ambients.flatMap((ambient, i) =>
      state.data.skeletonData.findAnimation(ambient.animation)?.timelines.length
        ? [{ ambient, track: AMBIENT_TRACK + i, wait: this.interval(ambient) }]
        : [],
    );
  }
  private interval({ every: [min, max] }: SpineAmbient) {
    return min + (max - min) * this.random();
  }
  /** Counts down by `delta` seconds and starts what's due. Call it once a frame. */
  update(delta: number) {
    for (const entry of this.entries) {
      entry.wait -= delta;
      if (entry.wait > 0) continue;
      const { ambient, track } = entry;
      if (animatesSameParts(this.state, ambient.animation, track)) {
        entry.wait = RETRY;
        continue;
      }
      const playing = this.state.setAnimation(track, ambient.animation, false);
      playing.mixDuration = 0;
      // Lets go of the parts once it has played, so nothing below it stays covered.
      this.state.addEmptyAnimation(track, 0, 0);
      entry.wait = playing.animation!.duration + this.interval(ambient);
    }
  }
  /** Stops anything still playing. */
  stop() {
    for (const { track } of this.entries) this.state.setEmptyAnimation(track, 0);
  }
}

/** Starts or stops a talk animation, letting whatever is under it (an expression) show again. */
export function setTalking(state: AnimationState, talk: string | undefined, talking: boolean) {
  const current = state.getTrack(TALK_TRACK)?.animation?.name;
  if (talking && talk && state.data.skeletonData.findAnimation(talk)?.timelines.length) {
    if (current !== talk) state.setAnimation(TALK_TRACK, talk, true).mixDuration = 0;
  } else if (current) state.setEmptyAnimation(TALK_TRACK, 0);
}
