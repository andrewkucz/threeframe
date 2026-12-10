import type { CurtainState } from "@threeframe/game";
import { describe, expect, it } from "vite-plus/test";
import { curtainTween } from "../src/game/curtain";

const curtain = (phase: CurtainState["phase"], since: number, duration: number): CurtainState => ({
  id: 1,
  phase,
  color: "#000000",
  duration,
  since,
  caption: null,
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
