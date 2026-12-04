import { InkController, compileInk, declareInkGlobals } from "@threeframe/ink";
import { describe, expect, it } from "vite-plus/test";
import { Calendar } from "../src/calendar";
import type { StageWorld } from "../src/manifest";
import { SceneRunner, type RunnerEvent } from "../src/runner";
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
