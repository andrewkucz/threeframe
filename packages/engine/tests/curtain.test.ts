import type { CurtainState, SceneRunner } from "@threeframe/game";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import {
  SceneCurtain,
  curtainTween,
  screenTime,
  type SceneCurtainProps,
} from "../src/game/curtain";

const curtain = (
  phase: CurtainState["phase"],
  since: number,
  duration: number,
  caption: string | null = null,
): CurtainState => ({
  id: 1,
  phase,
  color: "#000000",
  duration,
  since,
  caption,
  hold: 0.2,
});

describe("curtainTween", () => {
  it("fades in step with the runner: covered exactly as it closes, clear exactly as it opens", () => {
    // Closing from 1 s for 0.5 s: halfway at 1.25 s, covered at 1.5 s.
    let tween = curtainTween(null, curtain("closing", 1000, 0.5));
    expect(tween.at(1)).toBe(0);
    expect(tween.at(1.25)).toBeCloseTo(0.5);
    expect(tween.at(1.5)).toBe(1);
    tween = curtainTween(tween, curtain("closed", 1500, 0));
    expect(tween.at(1.6)).toBe(1);
    // Opening from 1.7 s for 0.6 s.
    tween = curtainTween(tween, curtain("opening", 1700, 0.6));
    expect(tween.at(1.7)).toBe(1);
    expect(tween.at(2.3)).toBe(0);
  });

  it("closes again from wherever it had opened to", () => {
    let tween = curtainTween(null, curtain("closing", 0, 0.5));
    tween = curtainTween(tween, curtain("closed", 500, 0));
    tween = curtainTween(tween, curtain("opening", 700, 0.6));
    const halfOpen = tween.at(1);
    tween = curtainTween(tween, curtain("closing", 1000, 0.5));
    expect(tween.at(1)).toBeCloseTo(halfOpen);
    expect(tween.at(1.5)).toBe(1);
  });
});

/** The curtain's markup, over a runner that only has a curtain. */
const markup = (state: CurtainState, props: Partial<SceneCurtainProps> = {}) => {
  const runner = {
    subscribe: () => () => {},
    getSnapshot: () => ({ curtain: state }),
  } as unknown as SceneRunner;
  return renderToStaticMarkup(createElement(SceneCurtain, { runner, ...props }));
};

describe("SceneCurtain's caption", () => {
  it("shows the caption's text while the screen is covered", () => {
    expect(markup(curtain("closed", 0, 0, "Library · Noon"))).toContain(">Library · Noon</div>");
  });

  it("draws it with renderCaption, inside the caption element", () => {
    const html = markup(curtain("closed", 0, 0, "Library · Noon"), {
      captionClassName: "caption",
      renderCaption: (text) =>
        text.split(" · ").map((part) => createElement("span", { key: part }, part)),
    });
    expect(html).toContain('class="tf-scene-curtain-caption caption"');
    expect(html).toContain("<span>Library</span><span>Noon</span>");
  });

  it("has no caption while it's still falling", () => {
    const html = markup(curtain("closing", 0, 0.5, "Library · Noon"), {
      renderCaption: (text) => createElement("b", null, text),
    });
    expect(html).not.toContain("Library");
  });
});

describe("screenTime", () => {
  it("counts the time between frames, but no more than a twentieth of a second for one that stalls", () => {
    const time = screenTime();
    expect(time.tick(10)).toBe(0);
    expect(time.tick(10.02)).toBeCloseTo(0.02);
    // A two-second stall, as a page loads: it counts as one slow frame.
    expect(time.tick(12.02)).toBeCloseTo(0.07);
    expect(time.tick(12.04)).toBeCloseTo(0.09);
  });
});
