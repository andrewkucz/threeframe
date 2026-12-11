import { InkController, compileInk, declareInkGlobals } from "@threeframe/ink";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Calendar } from "../src/calendar";
import type { StageWorld } from "../src/manifest";
import {
  DEFAULT_TRANSITION,
  SceneRunner,
  type CurtainState,
  type RunnerEvent,
} from "../src/runner";
import { sceneStage } from "../src/stage";
import {
  bindVariables,
  createVariableStore,
  projectVariables,
  type StateSource,
} from "../src/variables";

const world: StageWorld = {
  characters: {
    ada: { name: "Ada", skin: ["body/ada"], sprite: { skeleton: "ada.json", atlas: "ada.atlas" } },
    bo: { name: "Bo" },
  },
  backdrops: {
    hall: { type: "color", color: "#222" },
    yard: { type: "color", color: "#345" },
  },
};

const text = (runner: SceneRunner) => runner.getSnapshot().controller?.getSnapshot().text;

function stateSource<S>(initial: S): StateSource<S> & { value: S } {
  const listeners = new Set<() => void>();
  const source = {
    value: initial,
    get: () => source.value,
    set(next: S) {
      source.value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return source;
}

describe("SceneRunner", () => {
  it("plays a scene without a package and reports how it ended", async () => {
    const variables = createVariableStore({
      coins: { type: "number", default: 0, min: 0, max: 10 },
    });
    const runner = new SceneRunner({ world, variables });
    const events: RunnerEvent["type"][] = [];
    runner.onEvent((event) => events.push(event.type));
    const story = await compileInk(
      declareInkGlobals(
        `Hi. # speaker:ada
>>> backdrop yard duration=0
~ coins += 50
You have {coins}.
>>> end_scene paid
`,
        { variables: { coins: 0 } },
      ),
    );
    const ended = runner.play(
      { id: "intro", backdrop: "hall", cast: [{ id: "ada", at: "left" }] },
      { story },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(text(runner)).toBe("Hi.");
    expect(runner.getSnapshot().stage.backdrop.id).toBe("hall");
    expect(runner.getSnapshot().stage.characters.ada.x).toBeLessThan(0);
    runner.getSnapshot().controller!.advance();
    // Ink's assignment was clamped by the store and written back. Ink reports assignments after
    // each step, so the line printed in that same step still shows the unclamped value.
    expect(variables.get("coins")).toBe(10);
    expect(runner.getSnapshot().controller!.getVariable("coins")).toBe(10);
    expect(text(runner)).toBe("You have 50.");
    expect(runner.getSnapshot().stage.backdrop.id).toBe("yard");
    runner.getSnapshot().controller!.advance();
    await expect(ended).resolves.toMatchObject({
      scene: { id: "intro" },
      action: { type: "end-scene", outcome: "paid" },
    });
    expect(runner.getSnapshot()).toMatchObject({ scene: null, controller: null });
    // The stage carries over to whatever comes next.
    expect(runner.getSnapshot().stage.backdrop.id).toBe("yard");
    expect(events).toEqual(expect.arrayContaining(["scene-start", "scene-end"]));
  });

  it("holds an expression over the base animation until the next one", async () => {
    const runner = new SceneRunner({ world });
    const story = await compileInk(`>>> expression ada smile
Hi. # speaker:ada
>>> anim ada wave loop=false
Look. # speaker:ada
>>> expr ada none
Bye.
`);
    void runner.play({ id: "faces", cast: [{ id: "ada", at: "left" }] }, { story });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const ada = () => runner.getSnapshot().stage.characters.ada;
    expect(ada().expression).toBe("smile");
    runner.getSnapshot().controller!.advance();
    expect(ada()).toMatchObject({ animation: "wave", expression: "smile" });
    runner.getSnapshot().controller!.advance();
    expect(ada().expression).toBeUndefined();
    expect(ada().animation).toBe("wave");
  });

  it("drives a controller it was handed, knot by knot, and gives its commands back", async () => {
    const story = await compileInk(`-> DONE
=== coffee ===
Coffee? # speaker:ada
>>> show bo at=right
* [Sure] Great.
* [No] Oh.
- >>> end_scene booked
-> DONE
=== bark ===
Busy day.
-> DONE
`);
    const shared = new InkController(story);
    const own: string[] = [];
    shared.onCommand = (command) => void own.push(command.text);
    const runner = new SceneRunner({ world });
    const first = runner.play(
      { id: "coffee", cast: [{ id: "ada", at: "left" }] },
      { story: shared, knot: "coffee" },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(text(runner)).toBe("Coffee?");
    shared.advance();
    expect(runner.getSnapshot().stage.characters.bo).toMatchObject({ visible: true });
    shared.choose(0);
    expect(shared.getSnapshot().text).toBe("Great.");
    shared.advance();
    await expect(first).resolves.toMatchObject({ action: { outcome: "booked" } });
    // Commands go back to the controller's own handler between scenes.
    expect(own).toEqual([]);
    const second = runner.play({ id: "bark" }, { story: shared, knot: "bark" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(text(runner)).toBe("Busy day.");
    shared.advance();
    await expect(second).resolves.toMatchObject({ action: null });
    // Only the stage is saved for a shared story; its host saves the story.
    void runner.start({ id: "again" }, { story: shared, knot: "bark" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runner.saveScene()).toEqual({ stage: expect.any(Object) });
  });

  it("resolves play() with null when the scene is stopped or replaced", async () => {
    const story = await compileInk("One.\nTwo.\n");
    const runner = new SceneRunner({ world });
    const stopped = runner.play({ id: "a" }, { story });
    await new Promise((resolve) => setTimeout(resolve, 0));
    runner.stop();
    await expect(stopped).resolves.toBeNull();
    const replaced = runner.play({ id: "b" }, { story });
    void runner.start({ id: "c" }, { story });
    await expect(replaced).resolves.toBeNull();
  });

  it("saves and resumes a scene mid-story", async () => {
    const story = await compileInk("One.\n>>> backdrop yard duration=0\nTwo.\nThree.\n");
    const runner = new SceneRunner({ world });
    await runner.start({ id: "a", backdrop: "hall" }, { story });
    runner.getSnapshot().controller!.advance();
    const save = runner.saveScene()!;
    expect(save.narrative).toBeDefined();
    const other = new SceneRunner({ world });
    await other.start({ id: "a", backdrop: "hall" }, { story, restore: save });
    expect(text(other)).toBe("Two.");
    expect(other.getSnapshot().stage.backdrop.id).toBe("yard");
  });
});

describe("SceneRunner transitions", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The curtain's phases as they happen, without repeats. */
  function phases(runner: SceneRunner) {
    const seen: (CurtainState["phase"] | "open")[] = [];
    runner.subscribe(() => {
      const phase = runner.getSnapshot().curtain?.phase ?? "open";
      if (seen.at(-1) !== phase) seen.push(phase);
    });
    return seen;
  }
  const lockpick = { id: "lockpick", outcomes: ["won"] };

  it("starts a scene behind a curtain: it plays once the screen is covered, then the curtain opens", async () => {
    const story = await compileInk("Hi. # speaker:ada\nBye.\n");
    vi.useFakeTimers();
    const runner = new SceneRunner({ world });
    runner.setStage(sceneStage(world, { id: "idle", backdrop: "hall" }));
    const seen = phases(runner);
    const ended = runner.play(
      { id: "yard", backdrop: "yard", cast: [{ id: "ada", at: "left" }] },
      { story, transition: { out: 0.5, hold: 0.2, in: 0.6, caption: "The yard · Morning" } },
    );
    expect(runner.getSnapshot().curtain).toMatchObject({
      phase: "closing",
      color: "#000000",
      duration: 0.5,
      caption: "The yard · Morning",
      hold: 0.2,
    });
    // Nothing changes on screen while the curtain closes.
    expect(runner.getSnapshot().scene).toBeNull();
    expect(runner.saveScene()).toBeNull();
    await vi.advanceTimersByTimeAsync(499);
    expect(runner.getSnapshot().stage.backdrop.id).toBe("hall");
    await vi.advanceTimersByTimeAsync(1);
    // Covered: the scene is running, and its backdrop is up at once, with no cross-fade.
    expect(runner.getSnapshot().curtain).toMatchObject({ phase: "closed", duration: 0 });
    expect(runner.getSnapshot().scene?.id).toBe("yard");
    expect(runner.getSnapshot().stage.backdrop).toEqual({ id: "yard", duration: 0 });
    expect(text(runner)).toBe("Hi.");
    await vi.advanceTimersByTimeAsync(200);
    expect(runner.getSnapshot().curtain).toMatchObject({ phase: "opening", duration: 0.6 });
    await vi.advanceTimersByTimeAsync(600);
    expect(runner.getSnapshot().curtain).toBeNull();
    expect(seen).toEqual(["closing", "closed", "opening", "open"]);
    runner.getSnapshot().controller!.advance();
    runner.getSnapshot().controller!.advance();
    await expect(ended).resolves.toMatchObject({ scene: { id: "yard" } });
  });

  it("keeps a custom scene that ended on screen until the curtain covers it, or lets it go", async () => {
    vi.useFakeTimers();
    const runner = new SceneRunner({ world, customScenes: [lockpick] });
    const scene = { id: "lock", kind: "custom" as const, component: "lockpick", backdrop: "hall" };
    // With nothing after it, it goes as soon as the host has had its say.
    let ended = runner.play(scene);
    await vi.advanceTimersByTimeAsync(0);
    let handle = runner.getSnapshot().custom!.handle;
    handle.complete("won");
    await ended;
    expect(runner.getSnapshot()).toMatchObject({ scene: null, custom: null });
    expect(runner.getSnapshot().leaving?.custom?.handle).toBe(handle);
    await vi.advanceTimersByTimeAsync(0);
    expect(runner.getSnapshot().leaving).toBeNull();

    // A transition that follows keeps it up, frozen, until the screen is covered.
    ended = runner.play(scene);
    await vi.advanceTimersByTimeAsync(0);
    handle = runner.getSnapshot().custom!.handle;
    const next = ended.then(() =>
      runner.setStage(sceneStage(world, { id: "after", backdrop: "yard" }), {
        transition: { out: 0.3 },
      }),
    );
    handle.complete("won");
    await next;
    expect(handle.active).toBe(false);
    await vi.advanceTimersByTimeAsync(299);
    expect(runner.getSnapshot().leaving?.custom?.handle).toBe(handle);
    expect(runner.getSnapshot().stage.backdrop.id).toBe("hall");
    await vi.advanceTimersByTimeAsync(1);
    expect(runner.getSnapshot().leaving).toBeNull();
    expect(runner.getSnapshot().stage.backdrop).toEqual({ id: "yard", duration: 0 });
  });

  it("replaces a running scene behind a curtain, which stays on screen until it's covered", async () => {
    const story = await compileInk("One.\nTwo.\n");
    vi.useFakeTimers();
    const runner = new SceneRunner({ world });
    const first = runner.play({ id: "a", backdrop: "hall" }, { story });
    await vi.advanceTimersByTimeAsync(0);
    const started = runner.start({ id: "b", backdrop: "yard" }, { story, transition: {} });
    await expect(first).resolves.toBeNull();
    expect(runner.getSnapshot().leaving?.scene.id).toBe("a");
    await vi.advanceTimersByTimeAsync(100);
    expect(runner.getSnapshot().leaving?.scene.id).toBe("a");
    await vi.advanceTimersByTimeAsync(400);
    await started;
    expect(runner.getSnapshot()).toMatchObject({ scene: { id: "b" }, leaving: null });
  });

  it("shares one curtain between transitions that overlap, and holds it for what's still loading", async () => {
    vi.useFakeTimers();
    const runner = new SceneRunner({ world });
    const made: string[] = [];
    const timing = { out: 0.5, hold: 0.2, in: 0.6 };
    let done = false;
    void runner.transition(() => made.push("a"), timing).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(100);
    // Asked for while it closes: made with the first, and its caption shows.
    void runner.transition(() => made.push("b"), { caption: "Later" });
    await vi.advanceTimersByTimeAsync(400);
    expect(made).toEqual(["a", "b"]);
    expect(runner.getSnapshot().curtain).toMatchObject({ phase: "closed", caption: "Later" });
    // Asked for while it's covered: made at once, and the hold starts over.
    await vi.advanceTimersByTimeAsync(150);
    void runner.transition(() => made.push("c"));
    expect(made).toEqual(["a", "b", "c"]);
    let loaded!: () => void;
    runner.holdCurtain(new Promise<void>((resolve) => (loaded = resolve)));
    await vi.advanceTimersByTimeAsync(1000);
    expect(runner.getSnapshot().curtain?.phase).toBe("closed");
    loaded();
    await vi.advanceTimersByTimeAsync(0);
    expect(runner.getSnapshot().curtain?.phase).toBe("opening");
    // Asked for while it opens: it closes again.
    await vi.advanceTimersByTimeAsync(300);
    void runner.transition(() => made.push("d"));
    expect(runner.getSnapshot().curtain?.phase).toBe("closing");
    await vi.advanceTimersByTimeAsync(500);
    expect(made).toEqual(["a", "b", "c", "d"]);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(800);
    expect(runner.getSnapshot().curtain).toBeNull();
    expect(done).toBe(true);
  });

  it("holds the curtain until a change's promise settles, such as a scene whose story loads", async () => {
    const story = await compileInk("Loaded.\n");
    vi.useFakeTimers();
    const runner = new SceneRunner({ world });
    let release!: () => void;
    const loading = new Promise<void>((resolve) => (release = resolve));
    const started = runner.start(
      { id: "late", backdrop: "yard" },
      { story: async () => (await loading, story), transition: { out: 0.1, hold: 0.1 } },
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(runner.getSnapshot()).toMatchObject({ loading: true, curtain: { phase: "closed" } });
    release();
    await started;
    expect(text(runner)).toBe("Loaded.");
    await vi.advanceTimersByTimeAsync(0);
    expect(runner.getSnapshot().curtain?.phase).toBe("opening");
  });

  it("saves the stage a transition is about to put up, and goes instantly while skipping", async () => {
    vi.useFakeTimers();
    const runner = new SceneRunner({ world });
    runner.setStage(sceneStage(world, { id: "here", backdrop: "hall" }));
    runner.setStage(sceneStage(world, { id: "there", backdrop: "yard" }), { transition: {} });
    expect(runner.getSnapshot().stage.backdrop.id).toBe("hall");
    expect(runner.saveStage().backdrop.id).toBe("yard");
    runner.setSkipping(true);
    await vi.advanceTimersByTimeAsync(5);
    expect(runner.getSnapshot()).toMatchObject({
      curtain: null,
      stage: { backdrop: { id: "yard" } },
    });
    runner.setSkipping(false);
    // A renderer holding a curtain for its caption is told to let go as skipping starts: its
    // hold is 0, and it opens once the renderer has.
    let release = () => {};
    void runner.transition(() => {}, { hold: 1, caption: "Later" });
    await vi.advanceTimersByTimeAsync(DEFAULT_TRANSITION.out * 1000);
    expect(runner.getSnapshot().curtain).toMatchObject({ phase: "closed", hold: 1 });
    runner.holdCurtain(new Promise<void>((resolve) => (release = resolve)));
    runner.setSkipping(true);
    expect(runner.getSnapshot().curtain).toMatchObject({ phase: "closed", hold: 0 });
    await vi.advanceTimersByTimeAsync(5);
    expect(runner.getSnapshot().curtain?.phase).toBe("closed");
    release();
    await vi.advanceTimersByTimeAsync(5);
    expect(runner.getSnapshot().curtain).toBeNull();
    runner.setSkipping(false);
    // Disposed midway, it stops where it is.
    void runner.transition(() => {
      throw new Error("Never made");
    });
    runner.dispose();
    await vi.advanceTimersByTimeAsync(2000);
  });
});

describe("variables", () => {
  it("projects structured state onto flat variables, both ways with Ink", async () => {
    const source = stateSource({ money: 20, people: { ada: { bond: 5 } } });
    const variables = projectVariables(source, {
      money: { type: "number", get: (s) => s.money, set: (s, v) => ({ ...s, money: v as number }) },
      ada_bond: {
        type: "number",
        min: 0,
        max: 100,
        get: (s) => s.people.ada.bond,
        set: (s, v) => ({ ...s, people: { ...s.people, ada: { bond: v as number } } }),
      },
      week: { type: "number", get: () => 1 },
    });
    expect(variables.values()).toEqual({ money: 20, ada_bond: 5, week: 1 });
    const controller = new InkController(
      await compileInk("VAR money = 0\nVAR ada_bond = 0\n~ ada_bond += 500\n{money} {ada_bond}\n"),
    );
    const unbind = bindVariables(controller.story, variables);
    controller.start();
    expect(source.value.people.ada.bond).toBe(100);
    expect(controller.getVariable("ada_bond")).toBe(100);
    expect(controller.getSnapshot().text).toBe("20 505");
    // Game-side changes reach Ink.
    source.set({ ...source.value, money: 35 });
    expect(controller.getVariable("money")).toBe(35);
    expect(() => variables.set("week", 2)).toThrow("read-only");
    unbind();
    source.set({ ...source.value, money: 1 });
    expect(controller.getVariable("money")).toBe(35);
  });
});

describe("Calendar", () => {
  const calendar = new Calendar({ slots: ["morning", "afternoon", "evening"] });

  it("tells days, weeks and slots apart", () => {
    expect(calendar.weekday(0)).toBe("Monday");
    expect(calendar.weekday(9)).toBe("Wednesday");
    expect(calendar.week(13)).toBe(1);
    expect(calendar.dayOf(1, "Friday")).toBe(11);
    expect(calendar.add({ day: 0, slot: 2 }, 2)).toEqual({ day: 1, slot: 1 });
    expect(calendar.normalize({ day: 0, slot: 4 })).toEqual({ day: 1, slot: 1 });
    expect(calendar.slotIndex("evening")).toBe(2);
    expect(() => calendar.slotIndex("noon")).toThrow("Unknown slot");
  });

  it("schedules entries and reports the ones reached as time moves on", () => {
    let state = calendar.create<{ what: string }>();
    state = calendar.schedule(state, { id: "date", day: 1, slot: 2, data: { what: "date" } });
    state = calendar.schedule(state, { id: "exam", day: 1, data: { what: "exam" } });
    state = calendar.schedule(state, { id: "now", day: 0, slot: 0, data: { what: "now" } });
    expect(state.entries.map((entry) => entry.id)).toEqual(["now", "exam", "date"]);
    expect(calendar.at(state, { day: 1, slot: 2 }).map((entry) => entry.id)).toEqual([
      "exam",
      "date",
    ]);
    expect(calendar.upcoming(state, { days: 1 }).map((entry) => entry.id)).toEqual(["now"]);
    const step = calendar.advance(state, 4);
    expect(step.state.now).toEqual({ day: 1, slot: 1 });
    expect(step.passed.map((entry) => entry.id)).toEqual(["exam"]);
    const next = calendar.advance(step.state, 1);
    expect(next.passed.map((entry) => entry.id)).toEqual(["date"]);
    expect(calendar.advanceTo(next.state, { day: 0, slot: 0 }).passed).toEqual([]);
    expect(calendar.prune(next.state).entries.map((entry) => entry.id)).toEqual(["exam", "date"]);
    expect(calendar.nextFree(next.state, { slot: 2 })).toEqual({ day: 2, slot: 2 });
    expect(calendar.cancel(next.state, "date").entries).toHaveLength(2);
  });
});
