import type { CurtainState, SceneRunner } from "@threeframe/game";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Tween, clock } from "./tween";

/**
 * How long a curtain's caption takes to fade in once the screen is covered, and out as it starts
 * to open (ahead of the curtain, so it's gone before what's under it shows), in seconds.
 */
const CAPTION_FADE = 0.25;
/**
 * The most a frame counts toward a caption's time on screen, in seconds: a frame that stalls, as
 * a page still loading does, shows nobody anything new, so it counts no more than this.
 */
const MAX_FRAME_STEP = 0.05;

/**
 * Time on screen, frame by frame: `tick(now)` adds the time since the last frame, at most
 * `MAX_FRAME_STEP` for one frame, and returns the total. Times in seconds.
 */
export function screenTime() {
  let seen = 0;
  let last: number | null = null;
  return {
    tick(now: number) {
      if (last !== null) seen += Math.min(MAX_FRAME_STEP, Math.max(0, now - last));
      last = now;
      return seen;
    },
  };
}

/**
 * The curtain's opacity over time: a tween that each phase retargets from the time the runner
 * started it (`since`), so the screen is fully covered exactly when the runner makes its change.
 */
export function curtainTween(previous: Tween | null, curtain: CurtainState): Tween {
  const tween = previous ?? new Tween(0);
  const target = curtain.phase === "opening" ? 0 : 1;
  tween.set(target, curtain.duration, "inOut", undefined, curtain.since / 1000);
  return tween;
}

export interface SceneCurtainProps {
  runner: SceneRunner;
  className?: string;
  style?: CSSProperties;
  /** Styles the caption yourself: with a class, it has none of its default look. */
  captionClassName?: string;
  captionStyle?: CSSProperties;
  /**
   * Draws the caption's text yourself, inside the caption element (which still fades it): to set
   * parts of it apart, such as a place over a time. Defaults to the text as it is.
   */
  renderCaption?: (caption: string) => ReactNode;
}

const LAYER: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "grid",
  placeItems: "center",
  // Up, it takes the pointer, so nothing under it can be clicked.
  pointerEvents: "auto",
  containerType: "size",
};
const CAPTION: CSSProperties = {
  color: "rgba(255, 255, 255, 0.72)",
  fontSize: "clamp(12px, 2.4cqh, 22px)",
  letterSpacing: "0.04em",
  textAlign: "center",
  padding: "0 8%",
};

/**
 * Draws the runner's curtain (`SceneRunner.transition`): a layer of the transition's color that
 * fades over everything drawn before it, takes the pointer while it's up, and shows the
 * transition's caption while the screen is covered. The caption fades in and stays for the hold
 * (`CurtainState.hold`) on its time on screen, not the clock's: the curtain stays closed until it
 * has (`holdCurtain`), so a frame that stalls as the page loads doesn't eat it, or show it half
 * faded in. `ScenePlayer` draws one over the stage, the
 * dialogue and a custom scene's overlay; to put your own DOM under it too, give the player
 * `curtain={false}` and place this after your layers. Keys are yours to hold back while
 * `snapshot.curtain` is set.
 */
export function SceneCurtain({
  runner,
  className,
  style,
  captionClassName,
  captionStyle,
  renderCaption,
}: SceneCurtainProps) {
  const curtain = useSyncExternalStore(
    runner.subscribe,
    () => runner.getSnapshot().curtain,
    () => runner.getSnapshot().curtain,
  );
  const layer = useRef<HTMLDivElement>(null);
  const caption = useRef<HTMLDivElement>(null);
  const tween = useRef<Tween | null>(null);
  /**
   * The caption's time on screen (`shown`, from `seen`), which fades it in and, past `needed`,
   * lets the curtain open (`release`); and when it started fading out (`out`), on the clock.
   */
  const captionTime = useRef({
    seen: screenTime(),
    shown: 0,
    needed: 0,
    out: Infinity,
    release: null as (() => void) | null,
  });
  const up = !!curtain;

  const paint = () => {
    const now = clock();
    if (layer.current && tween.current) layer.current.style.opacity = String(tween.current.at(now));
    const time = captionTime.current;
    if (caption.current) {
      const fade = (t: number) => Math.min(1, Math.max(0, t / CAPTION_FADE));
      if (time.out === Infinity) time.shown = time.seen.tick(now);
      caption.current.style.opacity = String(fade(time.shown) * (1 - fade(now - time.out)));
    }
    if (time.release && time.shown >= time.needed) letGo();
  };
  const letGo = () => {
    const time = captionTime.current;
    time.release?.();
    time.release = null;
  };

  // Each phase retargets the fade from when the runner began it. Covered with a caption, the
  // caption's time starts, and the curtain holds for it.
  useLayoutEffect(() => {
    if (!curtain) {
      tween.current = null;
      letGo();
      return;
    }
    tween.current = curtainTween(tween.current, curtain);
    const time = captionTime.current;
    if (curtain.phase === "closed") {
      letGo();
      Object.assign(time, { seen: screenTime(), shown: 0, out: Infinity });
      if (curtain.caption && curtain.hold > 0) {
        time.needed = CAPTION_FADE + curtain.hold;
        runner.holdCurtain(new Promise<void>((resolve) => (time.release = resolve)));
      }
    }
    if (curtain.phase === "opening") {
      letGo();
      time.out = curtain.since / 1000;
    }
    paint();
  }, [curtain?.id, curtain?.phase, curtain?.since, curtain?.caption, curtain?.hold]);
  // Never left holding the curtain.
  useEffect(() => letGo, []);

  useEffect(() => {
    if (!up) return;
    let frame = 0;
    const tick = () => {
      paint();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [up]);

  if (!curtain) return null;
  const text = curtain.phase === "closing" ? null : curtain.caption;
  return (
    <div
      ref={layer}
      className={["tf-scene-curtain", className].filter(Boolean).join(" ")}
      style={{ ...LAYER, background: curtain.color, ...style }}
      data-phase={curtain.phase}
    >
      {text && (
        <div
          ref={caption}
          className={["tf-scene-curtain-caption", captionClassName].filter(Boolean).join(" ")}
          style={{ ...(captionClassName ? undefined : CAPTION), opacity: 0, ...captionStyle }}
          role="status"
        >
          {renderCaption ? renderCaption(text) : text}
        </div>
      )}
    </div>
  );
}
