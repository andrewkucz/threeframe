import type { CurtainState, SceneRunner } from "@threeframe/game";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { Tween, clock } from "./tween";

/**
 * How long a curtain's caption takes to fade in once the screen is covered, and out as it starts
 * to open (ahead of the curtain, so it's gone before what's under it shows), in seconds.
 */
const CAPTION_FADE = 0.25;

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
 * transition's caption while the screen is covered. `ScenePlayer` draws one over the stage, the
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
}: SceneCurtainProps) {
  const curtain = useSyncExternalStore(
    runner.subscribe,
    () => runner.getSnapshot().curtain,
    () => runner.getSnapshot().curtain,
  );
  const layer = useRef<HTMLDivElement>(null);
  const caption = useRef<HTMLDivElement>(null);
  const tween = useRef<Tween | null>(null);
  const captionTimes = useRef({ in: 0, out: Infinity });
  const up = !!curtain;

  const paint = () => {
    const now = clock();
    if (layer.current && tween.current) layer.current.style.opacity = String(tween.current.at(now));
    if (caption.current) {
      const fade = (t: number) => Math.min(1, Math.max(0, t / CAPTION_FADE));
      const times = captionTimes.current;
      caption.current.style.opacity = String(fade(now - times.in) * (1 - fade(now - times.out)));
    }
  };

  // Each phase retargets the fade from when the runner began it.
  useLayoutEffect(() => {
    if (!curtain) {
      tween.current = null;
      return;
    }
    tween.current = curtainTween(tween.current, curtain);
    if (curtain.phase === "closed")
      captionTimes.current = { in: curtain.since / 1000, out: Infinity };
    if (curtain.phase === "opening") captionTimes.current.out = curtain.since / 1000;
    paint();
  }, [curtain?.id, curtain?.phase, curtain?.since]);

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
  const showCaption = !!curtain.caption && curtain.phase !== "closing";
  return (
    <div
      ref={layer}
      className={["tf-scene-curtain", className].filter(Boolean).join(" ")}
      style={{ ...LAYER, background: curtain.color, ...style }}
      data-phase={curtain.phase}
    >
      {showCaption && (
        <div
          ref={caption}
          className={["tf-scene-curtain-caption", captionClassName].filter(Boolean).join(" ")}
          style={{ ...(captionClassName ? undefined : CAPTION), opacity: 0, ...captionStyle }}
          role="status"
        >
          {curtain.caption}
        </div>
      )}
    </div>
  );
}
