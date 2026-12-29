import {
  AnimationState,
  AnimationStateData,
  AtlasAttachmentLoader,
  Skeleton,
  SkeletonJson,
  TextureAtlas,
} from "@esotericsoftware/spine-threejs";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { AMBIENT_TRACK, AmbientPlayer, TALK_TRACK, setTalking } from "../src/ambient";

const show = (slot: string, ...keys: { time?: number; name: string }[]) => ({
  slots: { [slot]: { attachment: keys } },
});
const points = (...names: string[]) =>
  Object.fromEntries(names.map((name) => [name, { type: "point" }]));
const data = new SkeletonJson(new AtlasAttachmentLoader(new TextureAtlas(""))).readSkeletonData({
  skeleton: { spine: "4.3.0" },
  bones: [{ name: "root" }],
  slots: [
    { name: "eyes", bone: "root", attachment: "open" },
    { name: "mouth", bone: "root", attachment: "rest" },
  ],
  skins: [
    {
      name: "default",
      attachments: { eyes: points("open", "closed"), mouth: points("rest", "smile", "wide") },
    },
  ],
  animations: {
    blink: show("eyes", { name: "closed" }, { time: 0.2, name: "open" }),
    squeeze: show("eyes", { name: "closed" }),
    smile: show("mouth", { name: "smile" }),
    talk: show("mouth", { name: "wide" }, { time: 0.2, name: "wide" }),
    nothing: {},
  },
});

let skeleton: Skeleton;
let state: AnimationState;
beforeEach(() => {
  skeleton = new Skeleton(data);
  skeleton.setupPose();
  state = new AnimationState(new AnimationStateData(data));
});
const step = (seconds: number, player?: AmbientPlayer) => {
  player?.update(seconds);
  state.update(seconds);
  state.apply(skeleton);
};
const shown = (slot: string) => skeleton.findSlot(slot)!.appliedPose.attachment?.name;

describe("AmbientPlayer", () => {
  const blinks = [{ animation: "blink", every: [2, 4] as const }];

  it("waits a random time within its range, plays once and lets go", () => {
    const player = new AmbientPlayer(state, blinks, () => 0.5);
    step(2.75, player);
    expect(shown("eyes")).toBe("open");
    player.update(0.25);
    state.update(0.05);
    state.apply(skeleton);
    expect(shown("eyes")).toBe("closed");
    step(0.2, player);
    step(0.1, player);
    expect(shown("eyes")).toBe("open");
    expect(state.getTrack(AMBIENT_TRACK)?.animation?.name).not.toBe("blink");
  });

  it("waits while something else holds the same parts", () => {
    state.setAnimation(1, "squeeze", false);
    const player = new AmbientPlayer(state, blinks, () => 0);
    for (let i = 0; i < 10; i++) step(1, player);
    expect(state.getTrack(AMBIENT_TRACK)).toBeNull();
    expect(shown("eyes")).toBe("closed");
    state.clearTrack(1);
    player.update(1);
    expect(state.getTrack(AMBIENT_TRACK)?.animation?.name).toBe("blink");
  });

  it("isn't held up by animations of other parts", () => {
    state.setAnimation(1, "smile", false);
    new AmbientPlayer(state, blinks, () => 0).update(2);
    expect(state.getTrack(AMBIENT_TRACK)?.animation?.name).toBe("blink");
  });

  it("leaves out animations the skeleton lacks or has empty", () => {
    const player = new AmbientPlayer(
      state,
      [
        { animation: "missing", every: [0, 0] },
        { animation: "nothing", every: [0, 0] },
      ],
      () => 0,
    );
    player.update(1);
    expect(state.tracks.filter(Boolean)).toEqual([]);
  });
});

describe("setTalking", () => {
  it("plays over an expression, then shows it again", () => {
    state.setAnimation(1, "smile", false);
    setTalking(state, "talk", true);
    step(0.05);
    expect(shown("mouth")).toBe("wide");
    setTalking(state, "talk", false);
    step(0.05);
    step(0.05);
    expect(shown("mouth")).toBe("smile");
  });

  it("keeps a talk animation going, and ignores ones the skeleton lacks", () => {
    setTalking(state, "talk", true);
    const entry = state.getTrack(TALK_TRACK);
    setTalking(state, "talk", true);
    expect(state.getTrack(TALK_TRACK)).toBe(entry);
    setTalking(state, "missing", false);
    state.clearTracks();
    setTalking(state, "missing", true);
    setTalking(state, undefined, true);
    expect(state.getTrack(TALK_TRACK)).toBeNull();
  });
});
