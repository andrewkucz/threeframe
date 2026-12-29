import {
  AnimationState,
  AnimationStateData,
  AtlasAttachmentLoader,
  Skeleton,
  SkeletonJson,
  TextureAtlas,
} from "@esotericsoftware/spine-threejs";
import { describe, expect, it } from "vite-plus/test";
import { applyTracks, HOLD_TRACK, placeTracks, type PlayedTracks } from "../src/tracks";

const data = new SkeletonJson(new AtlasAttachmentLoader(new TextureAtlas(""))).readSkeletonData({
  skeleton: { spine: "4.3.0" },
  bones: [{ name: "root" }, { name: "face", parent: "root" }],
  animations: {
    smile: { bones: { face: { rotate: [{ value: 10 }] } } },
    "feet/heels": { bones: { root: { translate: [{ y: 20 }] } } },
  },
});
const smile = { animation: "smile" };
const heels = { animation: "feet/heels" };
const legs = { animation: "legs/together" };

describe("placeTracks", () => {
  it("numbers a sprite's own tracks from 1 and held ones from HOLD_TRACK", () => {
    const placed = placeTracks([smile], [legs, heels]);
    expect([...placed]).toEqual([
      [1, smile],
      [HOLD_TRACK, legs],
      [HOLD_TRACK + 1, heels],
    ]);
  });

  it("keeps a held animation where it was as others come and go", () => {
    const both = placeTracks([], [legs, heels]);
    const one = placeTracks([smile], [heels], both);
    expect(one.get(HOLD_TRACK + 1)).toBe(heels);
    const back = placeTracks([], [legs, heels], one);
    expect(back.get(HOLD_TRACK)).toBe(legs);
    expect(back.get(HOLD_TRACK + 1)).toBe(heels);
  });
});

describe("applyTracks", () => {
  it("holds a pose still while an expression goes on and off", () => {
    const stateData = new AnimationStateData(data);
    stateData.defaultMix = 0.25;
    const state = new AnimationState(stateData);
    const skeleton = new Skeleton(data);
    const root = skeleton.findBone("root")!;
    let previous: PlayedTracks | undefined;
    const show = (own: { animation: string }[]) => {
      const next = placeTracks(own, [heels], previous);
      applyTracks(state, next, previous);
      previous = next;
    };
    const heights = (seconds: number) => {
      const seen = [];
      for (let t = 0; t < seconds; t += 0.05) {
        state.update(0.05);
        skeleton.setupPose();
        state.apply(skeleton);
        seen.push(root.pose.y);
      }
      return seen;
    };
    show([]);
    heights(1);
    for (const own of [[smile], [], [smile]]) {
      show(own);
      for (const y of heights(0.5)) expect(y).toBeCloseTo(20);
    }
  });
});
