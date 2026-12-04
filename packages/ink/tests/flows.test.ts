import { beforeAll, describe, expect, it } from "vite-plus/test";
import { compileInk } from "../src/compiler";
import { InkController } from "../src/controller";
import { DEFAULT_FLOW, InkFlows } from "../src/flows";
import type { Story } from "inkjs";

const source = `VAR trust = 0
EXTERNAL ping()
The scene opens. # speaker:narrator
The scene goes on.
-> END
=== chat_a ===
A: hi # speaker:a
A: how are you?
* [Good]
    ~ trust += 1
    A: glad to hear it
* [Bad]
    A: oh no
- A: bye
-> END
=== chat_b ===
B: hey # speaker:b
B: trust is {trust}
-> END
=== chat_c ===
C: one
>>> hold
C: two
C: three
-> END
=== pinger ===
{ping()}
-> END
`;
let compiled: string;
beforeAll(async () => {
  compiled = await compileInk(source);
});

/** Binds the story's external; every flow shares the binding. */
const configure = (story: Story) => story.BindExternalFunction("ping", () => 0);
const texts = (controller: InkController) =>
  controller.getSnapshot().history.map((entry) => entry.text);

describe("InkFlows", () => {
  it("plays interleaved flows with their own positions and shared variables", () => {
    const flows = new InkFlows(compiled, { configure });
    const scene = flows.flow();
    const a = flows.flow("a");
    const b = flows.flow("b");
    expect(flows.names).toEqual([DEFAULT_FLOW, "a", "b"]);
    expect(flows.flow("a")).toBe(a);

    scene.start();
    a.jump("chat_a");
    expect(scene.getSnapshot().text).toBe("The scene opens.");
    expect(a.getSnapshot()).toMatchObject({ text: "A: hi", speaker: "a" });
    scene.advance();
    a.advance();
    expect(scene.getSnapshot().text).toBe("The scene goes on.");
    expect(a.getSnapshot().text).toBe("A: how are you?");
    // A line with choices after it stays on screen with them.
    a.advance();
    expect(a.getSnapshot()).toMatchObject({ status: "playing", text: "A: how are you?" });
    expect(a.getSnapshot().choices).toHaveLength(2);
    a.choose(0);
    expect(a.getSnapshot().text).toBe("A: glad to hear it");
    // The choice's variable change is visible to every flow.
    b.jump("chat_b");
    b.advance();
    expect(b.getSnapshot().text).toBe("B: trust is 1");
    scene.advance();
    expect(scene.getSnapshot().status).toBe("ended");
    a.advance();
    expect(a.getSnapshot().text).toBe("A: bye");
  });

  it("keeps a transcript of lines and choices, capped by a limit", () => {
    const flows = new InkFlows(compiled, { configure, defaults: { history: true } });
    const a = flows.flow("a");
    a.jump("chat_a");
    a.advance();
    a.advance();
    a.choose(1);
    a.advance();
    expect(a.getSnapshot().history.map((entry) => [entry.type, entry.text])).toEqual([
      ["line", "A: hi"],
      ["line", "A: how are you?"],
      ["choice", "Bad"],
      ["line", "A: oh no"],
      ["line", "A: bye"],
    ]);
    expect(a.getSnapshot().history[0]).toMatchObject({ speaker: "a", tags: ["speaker:a"] });
    const ids = a.getSnapshot().history.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Jumping keeps the transcript, so one thread can hold several conversations.
    a.jump("chat_b");
    expect(texts(a).at(-1)).toBe("B: hey");

    const capped = flows.flow("capped", { history: { limit: 2 } });
    capped.jump("chat_a");
    capped.advance();
    capped.advance();
    capped.choose(0);
    expect(texts(capped)).toEqual(["Good", "A: glad to hear it"]);
    // Without the option, history stays empty.
    const plain = new InkController(compiled, { configure });
    plain.start();
    expect(plain.getSnapshot().history).toEqual([]);
  });

  it("saves and restores every flow's position, display, transcript and the variables", () => {
    const flows = new InkFlows(compiled, { configure, defaults: { history: true } });
    const scene = flows.flow();
    const a = flows.flow("a");
    const b = flows.flow("b");
    scene.start();
    a.jump("chat_a");
    a.advance();
    a.advance();
    b.jump("chat_b");
    const save = JSON.parse(JSON.stringify(flows.save()));
    expect(Object.keys(save.flows)).toEqual(["", "a", "b"]);

    a.choose(0);
    scene.advance();
    expect(scene.getVariable("trust")).toBe(1);

    const other = new InkFlows(compiled, { configure, defaults: { history: true } });
    other.restore(save);
    const [scene2, a2, b2] = [other.flow(), other.flow("a"), other.flow("b")];
    expect(scene2.getSnapshot().text).toBe("The scene opens.");
    expect(a2.getSnapshot()).toMatchObject({ status: "playing", text: "A: how are you?" });
    expect(a2.getSnapshot().choices.map((choice) => choice.text)).toEqual(["Good", "Bad"]);
    expect(texts(a2)).toEqual(["A: hi", "A: how are you?"]);
    expect(b2.getSnapshot().text).toBe("B: hey");
    expect(a2.getVariable("trust")).toBe(0);
    a2.choose(1);
    scene2.advance();
    b2.advance();
    expect(a2.getSnapshot().text).toBe("A: oh no");
    expect(scene2.getSnapshot().text).toBe("The scene goes on.");
    expect(b2.getSnapshot().text).toBe("B: trust is 0");
    // A later entry never reuses a restored id.
    const ids = a2.getSnapshot().history.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);

    // Flows saved with a transcript keep one, even in a host without history defaults.
    const bare = new InkFlows(compiled, { configure });
    bare.restore(save);
    expect(texts(bare.flow("a"))).toEqual(["A: hi", "A: how are you?"]);

    // Restoring into the original replaces its live state too.
    flows.restore(save);
    expect(a.getSnapshot().choices).toHaveLength(2);
    expect(a.getVariable("trust")).toBe(0);
  });

  it("rejects saves of another story or with a bad shape, without changing anything", async () => {
    const flows = new InkFlows(compiled, { configure });
    const a = flows.flow("a");
    a.jump("chat_a");
    const otherStory = new InkFlows(await compileInk("Other.\n-> END"));
    expect(() => flows.restore(otherStory.save())).toThrow("different story");
    const save = flows.save();
    expect(() =>
      flows.restore({ ...save, flows: { a: { display: { text: 1 } } } } as never),
    ).toThrow("invalid");
    expect(() => flows.restore({ ...save, ink: "not json" })).toThrow();
    expect(a.getSnapshot().text).toBe("A: hi");
    a.advance();
    expect(a.getSnapshot().text).toBe("A: how are you?");
  });

  it("resumes a flow waiting on an async command in its own flow, while others advance", async () => {
    let release!: () => void;
    const flows = new InkFlows(compiled, { configure });
    const c = flows.flow("c", {
      onCommand: () => new Promise<void>((resolve) => (release = resolve)),
    });
    const a = flows.flow("a");
    c.jump("chat_c");
    c.advance();
    expect(c.getSnapshot()).toMatchObject({ status: "waiting", text: "C: one" });
    a.jump("chat_a");
    a.advance();
    expect(a.getSnapshot().text).toBe("A: how are you?");
    release();
    await Promise.resolve();
    await Promise.resolve();
    expect(c.getSnapshot()).toMatchObject({ status: "playing", text: "C: two" });
    // The other flow is undisturbed.
    a.advance();
    expect(a.getSnapshot().choices).toHaveLength(2);
    c.advance();
    expect(c.getSnapshot().text).toBe("C: three");
  });

  it("restores a flow that was waiting on a command and continues after it", () => {
    const flows = new InkFlows(compiled, { configure });
    const c = flows.flow("c", { onCommand: () => new Promise(() => {}) });
    c.jump("chat_c");
    c.advance();
    const save = flows.save();
    const other = new InkFlows(compiled, { configure });
    other.restore(save);
    expect(other.flow("c").getSnapshot()).toMatchObject({ status: "playing", text: "C: two" });
  });

  it("restarts one named flow without touching the others or the variables", () => {
    const flows = new InkFlows(compiled, { configure, defaults: { history: true } });
    const scene = flows.flow();
    const a = flows.flow("a");
    scene.start();
    a.jump("chat_a");
    a.advance();
    a.advance();
    a.choose(0);
    a.restart();
    // A fresh named flow starts at the top of the story, with its transcript cleared.
    expect(a.getSnapshot().text).toBe("The scene opens.");
    expect(texts(a)).toEqual(["The scene opens."]);
    expect(a.getVariable("trust")).toBe(1);
    expect(scene.getSnapshot().text).toBe("The scene opens.");
    scene.advance();
    expect(scene.getSnapshot().text).toBe("The scene goes on.");

    // The default flow of a shared story returns to the top, keeping the other flows.
    a.jump("chat_b");
    scene.restart();
    expect(scene.getSnapshot().text).toBe("The scene opens.");
    a.advance();
    expect(a.getSnapshot().text).toBe("B: trust is 1");
  });

  it("removes named flows and refuses to remove the default flow", () => {
    const flows = new InkFlows(compiled, { configure });
    const a = flows.flow("a");
    a.jump("chat_a");
    expect(flows.story.state.aliveFlowNames).toContain("a");
    flows.remove("a");
    expect(flows.has("a")).toBe(false);
    expect(flows.story.state.aliveFlowNames).not.toContain("a");
    expect(() => flows.remove(DEFAULT_FLOW)).toThrow("default flow");
    // A new controller for the same name starts fresh.
    expect(flows.flow("a")).not.toBe(a);
  });

  it("notifies subscribers of any flow's changes", () => {
    const flows = new InkFlows(compiled, { configure });
    let calls = 0;
    flows.subscribe(() => calls++);
    const a = flows.flow("a");
    const created = calls;
    expect(created).toBeGreaterThan(0);
    a.jump("chat_a");
    expect(calls).toBeGreaterThan(created);
  });

  it("refuses to switch flows while another flow is inside an inkjs call", () => {
    let error: unknown;
    const flows = new InkFlows(compiled, {
      configure: (story) =>
        story.BindExternalFunction("ping", () => {
          try {
            flows.flow("a").jump("chat_a");
          } catch (caught) {
            error = caught;
          }
          return 0;
        }),
    });
    flows.flow("p").jump("pinger");
    expect(String(error)).toContain("mid-step");
  });

  it("drives a named flow of a story the controller owns, and resets all of it on restart", () => {
    const controller = new InkController(compiled, { configure, flow: "solo" });
    controller.jump("chat_b");
    expect(controller.getSnapshot().text).toBe("B: hey");
    expect(controller.story.state.currentFlowName).toBe("solo");
    controller.setVariable("trust", 4);
    controller.restart();
    expect(controller.getVariable("trust")).toBe(0);
    expect(controller.getSnapshot().text).toBe("The scene opens.");
    expect(() => new InkController(compiled, { configure, flow: "DEFAULT_FLOW" })).toThrow(
      "reserved",
    );
  });
});
