import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { compileInk } from "../src/compiler";
import { InkController, type NarrativeEvent, type PendingLine } from "../src/controller";
import { InkFlows, type InkFlowsSave } from "../src/flows";

const source = `VAR mood = 0
Top of the story.
-> END
=== thread ===
>>> ping first
hi # speaker:a
how are you? # speaker:a
* [Good]
    ~ mood += 1
    glad to hear it # speaker:a
* [Bad]
    oh no # speaker:a
- A sent a photo
bye # speaker:a
-> END
=== other ===
something else # speaker:a
-> END
`;
let compiled: string;
beforeAll(async () => {
  compiled = await compileInk(source);
});
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** 100 ms plus 10 ms a character, so each line's delay is easy to tell apart. */
const pace = (line: PendingLine) => 100 + line.text.length * 10;
const lines = (controller: InkController) =>
  controller
    .getSnapshot()
    .history.filter((entry) => entry.type === "line")
    .map((entry) => entry.text);
const settle = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** A save as it comes back from storage. */
const stored = (save: InkFlowsSave) => JSON.parse(JSON.stringify(save)) as InkFlowsSave;

describe("pace", () => {
  it("holds each line back for its own delay, then plays on until the choices", async () => {
    const commands: string[] = [];
    const paced = vi.fn(pace);
    const controller = new InkController(compiled, {
      history: true,
      pace: paced,
      onCommand: ({ text }) => void commands.push(text),
    });
    const events: NarrativeEvent["type"][] = [];
    controller.onEvent((event) => events.push(event.type));
    controller.jump("thread");
    // Commands run as the story reaches them; the first line is held back, so nothing shows yet.
    expect(commands).toEqual(["ping first"]);
    expect(controller.getSnapshot()).toMatchObject({
      status: "playing",
      text: "",
      choices: [],
      history: [],
      pending: { text: "hi", speaker: "a", tags: ["speaker:a"] },
    });
    expect(events).toEqual(["command"]);
    await settle(119);
    expect(controller.getSnapshot().history).toEqual([]);
    await settle(1);
    // "hi" shows after its 120 ms, and the next line is held for its own 220 ms.
    expect(lines(controller)).toEqual(["hi"]);
    expect(controller.getSnapshot()).toMatchObject({
      text: "hi",
      pending: { text: "how are you?" },
      choices: [],
    });
    expect(events).toEqual(["command", "tags", "line"]);
    await settle(219);
    expect(lines(controller)).toEqual(["hi"]);
    await settle(1);
    // The last line before the choices shows with them, and nothing is held.
    expect(controller.getSnapshot()).toMatchObject({
      status: "playing",
      text: "how are you?",
      pending: null,
    });
    expect(controller.getSnapshot().choices.map((choice) => choice.text)).toEqual(["Good", "Bad"]);
    expect(paced.mock.calls.map(([line]) => line.text)).toEqual(["hi", "how are you?"]);

    // A reply isn't answered at once: the next line is held after it too.
    controller.choose(0);
    expect(controller.getSnapshot()).toMatchObject({
      status: "playing",
      choices: [],
      pending: { text: "glad to hear it" },
    });
    expect(controller.getSnapshot().history.at(-1)).toMatchObject({ type: "choice", text: "Good" });
    await settle(250);
    expect(lines(controller).at(-1)).toBe("glad to hear it");
    // A line without a speaker is held too: the host's pace decides its delay.
    expect(controller.getSnapshot().pending).toEqual({
      text: "A sent a photo",
      tags: [],
      speaker: null,
    });
    await settle(240);
    await settle(130);
    // After the last line the story ends on its own, with nothing left to type.
    expect(lines(controller)).toEqual([
      "hi",
      "how are you?",
      "glad to hear it",
      "A sent a photo",
      "bye",
    ]);
    expect(controller.getSnapshot()).toMatchObject({ status: "ended", pending: null });
    expect(events.filter((type) => type === "end")).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows a held line at once on advance, and before a reply or a jump", async () => {
    const controller = new InkController(compiled, { history: true, pace });
    controller.jump("thread");
    // Advance skips the wait for the held line only; the next one is held in turn.
    controller.advance();
    expect(lines(controller)).toEqual(["hi"]);
    expect(controller.getSnapshot().pending?.text).toBe("how are you?");
    // Choosing while a line is held shows it first, so the transcript stays in order.
    controller.choose(1);
    expect(controller.getSnapshot().history.map((entry) => entry.text)).toEqual([
      "hi",
      "how are you?",
      "Bad",
    ]);
    expect(controller.getSnapshot().pending?.text).toBe("oh no");
    // A jump keeps the held line as said, and plays the new knot at the same pace.
    controller.jump("other");
    expect(lines(controller)).toEqual(["hi", "how are you?", "oh no"]);
    expect(controller.getSnapshot().pending?.text).toBe("something else");
    await settle(240);
    expect(lines(controller).at(-1)).toBe("something else");
    expect(controller.getVariable("mood")).toBe(0);
  });

  it("never exposes choices early, and restart drops a held line", async () => {
    const controller = new InkController(compiled, { history: true, pace });
    controller.jump("thread");
    await settle(120);
    controller.refresh();
    expect(controller.getSnapshot().choices).toEqual([]);
    expect(() => controller.choose(5)).toThrow("not available");
    controller.restart();
    // The story's first line is held like any other; only its delay is scheduled.
    expect(controller.getSnapshot()).toMatchObject({
      text: "",
      history: [],
      pending: { text: "Top of the story." },
    });
    expect(vi.getTimerCount()).toBe(1);
  });

  it("saves a held line and holds it again after a restore, without losing or repeating one", async () => {
    const flowOptions = (name: string) =>
      name.startsWith("chat:") ? { history: true, pace } : undefined;
    const flows = new InkFlows(compiled, { flowOptions });
    const chat = flows.flow("chat:a");
    chat.jump("thread");
    await settle(120);
    expect(lines(chat)).toEqual(["hi"]);
    const save = stored(flows.save());
    expect(save.flows["chat:a"].pending).toEqual({
      text: "how are you?",
      tags: ["speaker:a"],
      speaker: "a",
    });
    flows.dispose();
    expect(vi.getTimerCount()).toBe(0);

    // The flow a save brings back gets its options by name, so it keeps its pace.
    const loaded = new InkFlows(compiled, { flowOptions });
    loaded.restore(save);
    const resumed = loaded.flow("chat:a");
    expect(resumed.getSnapshot()).toMatchObject({
      text: "hi",
      choices: [],
      pending: { text: "how are you?" },
    });
    expect(lines(resumed)).toEqual(["hi"]);
    await settle(220);
    expect(lines(resumed)).toEqual(["hi", "how are you?"]);
    expect(resumed.getSnapshot().choices).toHaveLength(2);
    resumed.choose(0);
    await settle(1000);
    expect(lines(resumed)).toEqual([
      "hi",
      "how are you?",
      "glad to hear it",
      "A sent a photo",
      "bye",
    ]);
    expect(resumed.getVariable("mood")).toBe(1);

    // Without a pace, the held line shows as the save loads.
    const plain = new InkFlows(compiled, { defaults: { history: true } });
    plain.restore(save);
    expect(lines(plain.flow("chat:a"))).toEqual(["hi", "how are you?"]);
    expect(plain.flow("chat:a").getSnapshot()).toMatchObject({ pending: null });
    expect(plain.flow("chat:a").getSnapshot().choices).toHaveLength(2);
  });

  it("plays on after a restore from a line that was showing with more to come", async () => {
    // A save from before the flow was paced: a line showing, its next one not reached yet.
    const unpaced = new InkFlows(compiled, { defaults: { history: true } });
    const before = unpaced.flow("chat:a");
    before.jump("thread");
    expect(before.getSnapshot()).toMatchObject({ text: "hi", status: "playing", choices: [] });
    const save = stored(unpaced.save());

    const flows = new InkFlows(compiled, { defaults: { history: true, pace } });
    flows.restore(save);
    const chat = flows.flow("chat:a");
    // It goes on by itself, a moment after loading, at its pace.
    expect(chat.getSnapshot().pending).toBeNull();
    await settle(0);
    expect(chat.getSnapshot().pending?.text).toBe("how are you?");
    await settle(220);
    expect(lines(chat)).toEqual(["hi", "how are you?"]);
  });

  it("keeps a held line as said when a lenient restore ends its flow", async () => {
    const flows = new InkFlows(compiled, { defaults: { history: true, pace } });
    flows.flow("chat:a").jump("thread");
    const save = stored(flows.save());
    flows.dispose();
    const edited = new InkFlows(
      await compileInk(source.replace("=== thread ===", "=== gone ===")),
      {
        defaults: { history: true, pace },
      },
    );
    const report = edited.restore(save, { lenient: true });
    expect(report.ended).toContain("chat:a");
    const chat = edited.flow("chat:a");
    expect(chat.getSnapshot()).toMatchObject({ status: "ended", pending: null });
    expect(lines(chat)).toEqual(["hi"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects a save with a malformed held line", () => {
    const flows = new InkFlows(compiled, { defaults: { history: true, pace } });
    flows.flow("chat:a").jump("thread");
    const save = stored(flows.save());
    (save.flows["chat:a"] as { pending: unknown }).pending = { text: 3, tags: [], speaker: null };
    expect(() => new InkFlows(compiled).restore(save)).toThrow("invalid");
  });

  it("gives flows their options by name, with flow(name, options) over them", () => {
    const flows = new InkFlows(compiled, {
      defaults: { commandPrefix: false },
      flowOptions: (name) => (name.startsWith("chat:") ? { history: true } : undefined),
    });
    const chat = flows.flow("chat:a");
    chat.jump("other");
    expect(lines(chat)).toEqual(["something else"]);
    const scene = flows.flow();
    scene.start();
    expect(scene.getSnapshot().history).toEqual([]);
    const capped = flows.flow("chat:b", { history: false });
    capped.jump("other");
    expect(capped.getSnapshot().history).toEqual([]);
    // Defaults still apply under them: command lines show as text here.
    const thread = flows.flow("chat:c");
    thread.jump("thread");
    expect(thread.getSnapshot().text).toBe(">>> ping first");
  });
});
