import { beforeAll, describe, expect, it } from "vite-plus/test";
import { compileInk } from "../src/compiler";
import { InkController } from "../src/controller";
import { InkFlows } from "../src/flows";
import { hasInkPath, inkStateAnchors } from "../src/migrate";

const before = `VAR trust = 0
VAR mood = "calm"
VAR gone = 5
VAR typed = 1
VAR ratio = 2.0
LIST colors = red, green, blue
VAR picked = (red, blue)
VAR next = -> chat_b
Scene opens.
Scene line two.
Scene line three.
-> END
=== chat_a ===
A: one
A: two
* [Good]
    ~ trust += 1
    A: glad
* [Bad]
    A: oh no
- A: bye
-> END
=== chat_b ===
B: hello
B: still here
B: and here
-> END
=== removed_knot ===
R: hi
R: there
-> END
=== set_values ===
~ ratio = 4.0
~ picked = (green, blue)
Set.
-> END
`;

/**
 * The story after an edit: a line added before the scene's place and in chat_a, a variable added,
 * one removed and one now a string, a list item and a knot removed.
 */
const after = `VAR trust = 0
VAR mood = "calm"
VAR typed = "text"
VAR ratio = 2.0
VAR added = 9
LIST colors = red, green
VAR picked = (red)
VAR next = -> chat_b
Scene opens.
A line the writer added.
Scene line two.
Scene line three.
-> END
=== chat_a ===
A: one
A: one and a half
A: two
* [Good]
    ~ trust += 1
    A: glad
* [Bad]
    A: oh no
- A: bye
-> END
=== chat_b ===
B: hello
B: still here
B: and here
-> END
`;

let compiledBefore: string;
let compiledAfter: string;
beforeAll(async () => {
  compiledBefore = await compileInk(before, { countAllVisits: true });
  compiledAfter = await compileInk(after, { countAllVisits: true });
});

/** A save of the first story: the scene on line two, chats mid-way and at a choice, variables set. */
function played() {
  const flows = new InkFlows(compiledBefore);
  const scene = flows.flow();
  scene.start();
  scene.advance();
  expect(scene.getSnapshot().text).toBe("Scene line two.");
  const a = flows.flow("chat:a", { history: true });
  a.jump("chat_a");
  a.advance();
  expect(a.getSnapshot()).toMatchObject({ text: "A: two" });
  expect(a.getSnapshot().choices).toHaveLength(2);
  const b = flows.flow("chat:b", { history: true });
  b.jump("chat_b");
  const r = flows.flow("chat:r", { history: true });
  r.jump("removed_knot");
  expect(r.getSnapshot().text).toBe("R: hi");
  const vars = flows.story.variablesState;
  vars.$("trust", 3);
  vars.$("mood", "tense");
  vars.$("gone", 7);
  vars.$("typed", 2);
  vars.$("ratio", 3.5);
  return JSON.parse(JSON.stringify(flows.save())) as ReturnType<InkFlows["save"]>;
}

describe("Lenient restore", () => {
  it("keeps what still fits a story edited since the save", () => {
    const save = played();
    const flows = new InkFlows(compiledAfter);
    // An edited story is refused unless the restore is lenient.
    expect(() => flows.restore(save)).toThrow("different story");
    const report = flows.restore(save, { lenient: true });

    expect(report.exact).toBe(false);
    expect(report.variables.sort()).toEqual(["gone", "typed"]);
    expect(report.visits).toContain("removed_knot");
    expect(report.ended).toEqual(["chat:r"]);
    // The scene moved with the line added before it; chat_a waits at its choices, which moved too.
    expect(report.moved).toEqual([""]);
    expect(report.warnings.length).toBeGreaterThan(0);

    // Variables that still exist keep their values; new ones start at theirs.
    const vars = flows.story.variablesState;
    expect(vars.$("trust")).toBe(3);
    expect(vars.$("mood")).toBe("tense");
    expect(vars.$("typed")).toBe("text");
    expect(vars.$("added")).toBe(9);
    expect(vars.$("ratio")).toBe(3.5);
    // Visit counts for knots that still exist.
    expect(flows.story.state.VisitCountAtPathString("chat_a")).toBe(1);
    expect(flows.story.state.VisitCountAtPathString("chat_b")).toBe(1);

    // The scene picks up after its line two, past the line added before it.
    const scene = flows.flow();
    expect(scene.getSnapshot()).toMatchObject({ text: "Scene line two.", status: "playing" });
    scene.advance();
    expect(scene.getSnapshot().text).toBe("Scene line three.");

    // A chat at a choice still takes it.
    const a = flows.flow("chat:a");
    expect(a.getSnapshot().choices.map((choice) => choice.text)).toEqual(["Good", "Bad"]);
    a.choose(0);
    expect(a.getSnapshot().text).toBe("A: glad");
    expect(vars.$("trust")).toBe(4);

    // An unchanged chat goes on exactly.
    const b = flows.flow("chat:b");
    expect(b.getSnapshot().text).toBe("B: hello");
    b.advance();
    expect(b.getSnapshot().text).toBe("B: still here");

    // A chat whose knot is gone ends where it was, keeping its transcript.
    const r = flows.flow("chat:r");
    expect(r.getSnapshot()).toMatchObject({ status: "ended", text: "R: hi" });
    expect(r.getSnapshot().history.map((entry) => entry.text)).toEqual(["R: hi"]);
    r.advance();
    expect(r.getSnapshot().status).toBe("ended");
    // It can start again elsewhere.
    r.jump("chat_b");
    expect(r.getSnapshot().text).toBe("B: hello");
  });

  it("keeps numbers, and drops list items the story no longer has", () => {
    const flows = new InkFlows(compiledBefore);
    flows.flow().jump("set_values");
    const edited = new InkFlows(compiledAfter);
    const report = edited.restore(flows.save(), { lenient: true });
    expect(edited.story.variablesState.$("ratio")).toBe(4);
    expect(String(edited.story.variablesState.$("picked"))).toBe("green");
    expect(report.variables).toEqual(["picked"]);
    expect(report.visits).toContain("set_values");
  });

  it("ends a flow whose place is gone, and keeps one at a choice whose knot only gained lines", () => {
    const flows = new InkFlows(compiledBefore);
    flows.flow().start();
    const a = flows.flow("chat:a", { history: true });
    a.jump("chat_a");
    a.advance();
    const save = flows.save();
    const edited = new InkFlows(compiledAfter);
    const report = edited.restore(save, { lenient: true });
    expect(report.ended).toEqual([]);
    const chat = edited.flow("chat:a");
    expect(chat.getSnapshot().choices.map((choice) => choice.text)).toEqual(["Good", "Bad"]);
    chat.choose(1);
    expect(chat.getSnapshot().text).toBe("A: oh no");
    chat.advance();
    expect(chat.getSnapshot().text).toBe("A: bye");
  });

  it("restores a save of the same story exactly", () => {
    const save = played();
    const flows = new InkFlows(compiledBefore);
    const report = flows.restore(save, { lenient: true });
    expect(report).toEqual({
      exact: true,
      variables: [],
      visits: [],
      ended: [],
      moved: [],
      warnings: [],
    });
    expect(flows.flow("chat:r").getSnapshot().text).toBe("R: hi");
    expect(flows.story.variablesState.$("gone")).toBe(7);
  });

  it("keeps positions that resolve in a save without anchors (from before them)", () => {
    const { anchors: _, ...save } = played();
    const flows = new InkFlows(compiledAfter);
    const report = flows.restore(save, { lenient: true });
    expect(report.ended).toEqual(["chat:r"]);
    expect(flows.flow("chat:b").getSnapshot().text).toBe("B: hello");
    flows.flow("chat:b").advance();
    expect(flows.flow("chat:b").getSnapshot().text).toBe("B: still here");
  });

  it("ends a flow whose passage changed both before and after its place", async () => {
    const flows = new InkFlows(compiledBefore);
    const scene = flows.flow();
    scene.start();
    scene.advance();
    const save = flows.save();
    const rewritten = await compileInk(
      `VAR trust = 0\nNew opening.\nScene line two.\nA new ending.\n-> END\n`,
      { countAllVisits: true },
    );
    const edited = new InkFlows(rewritten);
    const report = edited.restore(save, { lenient: true });
    expect(report.ended).toEqual([""]);
    expect(edited.flow().getSnapshot()).toMatchObject({ status: "ended", text: "Scene line two." });
  });

  it("lets a single controller restore leniently too", () => {
    const controller = new InkController(compiledBefore);
    controller.start();
    controller.advance();
    controller.setVariable("trust", 2);
    const save = controller.save();
    expect(save.anchors).toBeDefined();
    const edited = new InkController(compiledAfter);
    expect(() => edited.restore(save)).toThrow("different story");
    const report = edited.restore(save, { lenient: true });
    expect(report.moved).toEqual([""]);
    expect(edited.getVariable("trust")).toBe(2);
    edited.advance();
    expect(edited.getSnapshot().text).toBe("Scene line three.");
  });

  it("anchors every position of a save, and tells which paths exist", () => {
    const flows = new InkFlows(compiledBefore);
    flows.flow().start();
    const anchors = inkStateAnchors(flows.story, flows.story.state.ToJson());
    expect(Object.keys(anchors).length).toBeGreaterThan(0);
    expect(hasInkPath(flows.story, "chat_a")).toBe(true);
    expect(hasInkPath(flows.story, "nowhere")).toBe(false);
    expect(hasInkPath(new InkFlows(compiledAfter).story, "removed_knot")).toBe(false);
  });
});
