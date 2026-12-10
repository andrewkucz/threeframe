import { Story } from "inkjs";
import { fingerprint } from "./fingerprint";
import { invalidate, restoreDisplay } from "./internal";
import {
  exactRestore,
  inkStateAnchors,
  migrateInkState,
  type InkRestoreOptions,
  type InkRestoreReport,
} from "./migrate";

export type CompiledStory = string | Record<string, unknown>;
export interface NarrativeChoice {
  index: number;
  text: string;
  tags: readonly string[];
}
/** One entry of a controller's transcript (`history` option). */
export type HistoryEntry =
  | {
      type: "line";
      /** Increases with every entry of the controller, for keys. */
      id: number;
      text: string;
      tags: readonly string[];
      speaker: string | null;
    }
  | { type: "choice"; id: number; index: number; text: string; tags: readonly string[] };
/** A line on its way with `pace`: held back for a moment before it shows, as if being typed. */
export interface PendingLine {
  text: string;
  tags: readonly string[];
  speaker: string | null;
}
export interface NarrativeSnapshot {
  revision: number;
  lineId: number;
  text: string;
  tags: readonly string[];
  speaker: string | null;
  choices: readonly NarrativeChoice[];
  /** `waiting` while an asynchronous command line runs; the previous passage stays displayed. */
  status: "idle" | "playing" | "choice" | "waiting" | "ended";
  /**
   * Lines shown and choices taken, oldest first, when the controller keeps a transcript
   * (`history` option); otherwise always empty. A new array whenever an entry is added.
   */
  history: readonly HistoryEntry[];
  /**
   * With `pace`, the next line while it's held back: it isn't in `text` or `history` until its
   * delay is over, so a view can show who's typing. Null otherwise.
   */
  pending: PendingLine | null;
}
/**
 * A command line: Ink output starting with the command prefix (`>>>` by default), such as
 * `>>> show ada at=left`. Commands are never displayed; they run in story order between passages.
 */
export interface InkCommand {
  /** The line without its prefix, trimmed. */
  text: string;
  /** Tags on the command line itself. */
  tags: readonly string[];
}
/**
 * Runs a command. Return a promise to hold the story until it settles: the controller reports
 * `waiting` and continues on its own afterwards.
 */
export type InkCommandHandler = (command: InkCommand) => void | PromiseLike<unknown>;
export interface InkControllerOptions {
  /**
   * Identifies the story in saves. Defaults to a fingerprint of the compiled story (for a `Story`
   * instance, of its JSON, which costs a serialization of the whole story).
   */
  storyId?: string;
  configure?: (story: Story) => void;
  /** Prefix that marks command lines. `false` displays every line. Defaults to `">>>"`. */
  commandPrefix?: string | false;
  /** Runs command lines; without it, commands are only reported as events and skipped. */
  onCommand?: InkCommandHandler;
  /**
   * The Ink flow this controller plays, for parallel conversations in one story (see `InkFlows`).
   * Omitted or `""`: the story's default flow.
   */
  flow?: string;
  /** Keep a transcript of lines and choices in `snapshot.history`, optionally capped. */
  history?: boolean | { limit?: number };
  /**
   * Plays the story on its own, as if typed, for chat threads and the like: each line is held back
   * for `pace(line)` milliseconds (`snapshot.pending`) before it shows, and once it shows the story
   * goes on to the next, until choices or the end. `advance()` shows a held line at once.
   */
  pace?: (line: PendingLine) => number;
}
export type NarrativeEvent =
  | { type: "line"; snapshot: NarrativeSnapshot }
  | { type: "tags"; tags: readonly string[] }
  | { type: "choice"; choice: NarrativeChoice }
  | { type: "command"; command: InkCommand }
  /** An asynchronous command failed; the story continues regardless. */
  | { type: "error"; error: Error }
  | { type: "end" }
  | { type: "reset" }
  | { type: "restore" };
export type NarrativeDisplay = Pick<NarrativeSnapshot, "text" | "tags" | "speaker" | "status">;
export interface NarrativeSave {
  version: 1;
  storyId: string;
  /** The whole Ink state: every flow of the story, and its variables. */
  ink: string;
  /**
   * Where each story position stood in its passage, so a lenient restore into an edited story can
   * tell whether it still points at the same content, and find it again if that moved.
   */
  anchors?: Record<string, string>;
  display: NarrativeDisplay;
  /** The transcript, when the controller keeps one. */
  history?: readonly HistoryEntry[];
  /** A line held back by `pace` when the save was made; it shows after its delay again. */
  pending?: PendingLine;
}

/** inkjs's own name for the default flow; reserved. */
const INK_DEFAULT_FLOW = "DEFAULT_FLOW";
const STATUSES = ["idle", "playing", "choice", "waiting", "ended"];

export { fingerprint };

const isStory = (value: unknown): value is Story =>
  value instanceof Story ||
  (typeof value === "object" &&
    value !== null &&
    typeof (value as Story).Continue === "function" &&
    typeof (value as Story).SwitchFlow === "function");

/** The flow that is inside an inkjs call on each story, so other flows don't switch under it. */
const stepping = new WeakMap<Story, string>();

const isTags = (tags: unknown) =>
  Array.isArray(tags) && tags.every((tag) => typeof tag === "string");

/** Checks a saved display, transcript and held line, returning false if they are malformed. */
export function validateDisplay(display: unknown, history: unknown, pending?: unknown) {
  const value = display as NarrativeDisplay | undefined;
  if (
    typeof value?.text !== "string" ||
    !isTags(value.tags) ||
    !(value.speaker === null || typeof value.speaker === "string") ||
    !STATUSES.includes(value.status)
  )
    return false;
  const line = pending as PendingLine | undefined;
  if (
    pending !== undefined &&
    (typeof line?.text !== "string" ||
      !isTags(line.tags) ||
      !(line.speaker === null || typeof line.speaker === "string"))
  )
    return false;
  if (history === undefined) return true;
  return (
    Array.isArray(history) &&
    history.every(
      (entry: HistoryEntry) =>
        (entry?.type === "line" || entry?.type === "choice") &&
        typeof entry.id === "number" &&
        typeof entry.text === "string" &&
        Array.isArray(entry.tags),
    )
  );
}

/** The complete inkjs runtime stays available as `story` for advanced integrations. */
export class InkController {
  readonly story: Story;
  readonly storyId: string;
  /** The Ink flow this controller plays; `""` is the default flow. */
  readonly flow: string;
  private listeners = new Set<() => void>();
  private eventListeners = new Set<(event: NarrativeEvent) => void>();
  private commandPrefix: string | false;
  /** Whether the story was created for this controller (and may be reset wholesale). */
  private ownsStory: boolean;
  private historyLimit: number | null;
  private historyId = 0;
  private pace: ((line: PendingLine) => number) | undefined;
  /** Shows the held line, or with `pace` plays on after a restore. */
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Replaceable so hosts can wire commands after construction. */
  onCommand: InkCommandHandler | undefined;
  /** Bumped whenever pending command continuations become stale (restart, restore, jump). */
  private generation = 0;
  private snapshot: NarrativeSnapshot = {
    revision: 0,
    lineId: 0,
    text: "",
    tags: [],
    speaker: null,
    choices: [],
    status: "idle",
    history: [],
    pending: null,
  };

  constructor(compiled: CompiledStory | Story, options: InkControllerOptions = {}) {
    this.commandPrefix = options.commandPrefix ?? ">>>";
    this.onCommand = options.onCommand;
    this.pace = options.pace;
    this.flow = options.flow ?? "";
    if (this.flow === INK_DEFAULT_FLOW)
      throw new Error(`"${INK_DEFAULT_FLOW}" is reserved; use "" for the default flow.`);
    const history = options.history ?? false;
    this.historyLimit =
      history === false
        ? null
        : typeof history === "object" && history.limit !== undefined
          ? Math.max(1, Math.floor(history.limit))
          : Infinity;
    this.ownsStory = !isStory(compiled);
    this.story = isStory(compiled)
      ? compiled
      : typeof compiled === "string"
        ? new Story(compiled)
        : new Story(compiled);
    this.storyId =
      options.storyId ??
      fingerprint(
        isStory(compiled)
          ? (compiled.ToJson() as string)
          : typeof compiled === "string"
            ? compiled
            : JSON.stringify(compiled),
      );
    options.configure?.(this.story);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  onEvent = (listener: (event: NarrativeEvent) => void) => {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  };
  private emit(event: NarrativeEvent) {
    this.eventListeners.forEach((listener) => listener(event));
  }

  // Flows -----------------------------------------------------------------------------------------

  /**
   * Switches the shared story to this controller's flow. Throws if another flow is inside an inkjs
   * call (e.g. this runs from an external function or variable observer of another flow).
   */
  private enter() {
    const story = this.story;
    const current = story.state.currentFlowName;
    if (current === (this.flow || INK_DEFAULT_FLOW)) return;
    const busy = stepping.get(story);
    if (busy !== undefined)
      throw new Error(
        `Ink flow "${this.flow}" can't run while flow "${busy}" is mid-step (from an external ` +
          "function or variable observer); defer the call, e.g. with queueMicrotask.",
      );
    if (!this.flow) return story.SwitchToDefaultFlow();
    const fresh = !story.state.aliveFlowNames?.includes(this.flow);
    story.SwitchFlow(this.flow);
    // inkjs starts new flows nowhere; start them at the top of the story, like the default flow.
    if (fresh) story.state.GoToStart();
  }
  /** Runs an inkjs call on this controller's flow, marking the story busy meanwhile. */
  private step<T>(run: () => T): T {
    this.enter();
    const story = this.story;
    const outer = stepping.get(story);
    stepping.set(story, this.flow);
    try {
      return run();
    } finally {
      if (outer === undefined) stepping.delete(story);
      else stepping.set(story, outer);
    }
  }

  private choices(): NarrativeChoice[] {
    this.enter();
    return this.story.currentChoices.map((choice) => ({
      index: choice.index,
      text: choice.text.trim(),
      tags: choice.tags ?? [],
    }));
  }
  private update(value: Partial<NarrativeSnapshot>) {
    this.snapshot = { ...this.snapshot, ...value, revision: this.snapshot.revision + 1 };
    this.listeners.forEach((listener) => listener());
  }
  /** A transcript with an entry appended, or unchanged when the controller keeps none. */
  private record(
    entry:
      | Omit<Extract<HistoryEntry, { type: "line" }>, "id">
      | Omit<Extract<HistoryEntry, { type: "choice" }>, "id">,
    history: readonly HistoryEntry[] = this.snapshot.history,
  ): readonly HistoryEntry[] {
    const limit = this.historyLimit;
    if (limit === null) return history;
    const next = [...history, { ...entry, id: ++this.historyId } as HistoryEntry];
    return next.length > limit ? next.slice(next.length - limit) : next;
  }

  start = () => {
    if (this.snapshot.status === "idle") this.advance();
  };

  advance = () => {
    if (this.snapshot.pending) return this.reveal();
    const { status } = this.snapshot;
    if (status === "ended" || status === "waiting" || this.choices().length) return;
    this.continueStory([]);
  };

  /** Whether a line is a command line under the current prefix. */
  isCommand(line: string) {
    return this.commandPrefix !== false && line.trimStart().startsWith(this.commandPrefix);
  }

  private continueStory(tags: string[]) {
    let text = "";
    let steps = 0;
    while (!text) {
      this.enter();
      if (!this.story.canContinue) break;
      if (++steps > 10000) throw new Error("Ink produced too many empty lines in one advance.");
      const { line, lineTags } = this.step(() => ({
        line: (this.story.Continue() ?? "").trim(),
        lineTags: [...(this.story.currentTags ?? [])],
      }));
      if (this.commandPrefix !== false && line.startsWith(this.commandPrefix)) {
        const command = { text: line.slice(this.commandPrefix.length).trim(), tags: lineTags };
        this.emit({ type: "command", command });
        const pending = this.onCommand?.(command);
        if (pending && typeof pending.then === "function") {
          const generation = this.generation;
          this.update({ status: "waiting" });
          const resume = () => {
            if (generation === this.generation && this.snapshot.status === "waiting")
              this.continueStory(tags);
          };
          pending.then(resume, (reason: unknown) => {
            this.emit({
              type: "error",
              error: reason instanceof Error ? reason : new Error(String(reason)),
            });
            resume();
          });
          return;
        }
        continue;
      }
      text = line;
      tags.push(...lineTags);
    }
    const speakerTag = tags.findLast((tag) => tag.startsWith("speaker:"));
    const speaker = speakerTag ? speakerTag.slice(8).trim() || null : null;
    if (text && this.pace) {
      // Held back until its delay is over; its choices wait with it.
      this.update({ pending: { text, tags, speaker }, status: "playing", choices: [] });
      this.schedule();
      return;
    }
    this.display(text, tags, speaker);
  }

  /** Shows a line, or the choices or the end when there's none. */
  private display(text: string, tags: string[], speaker: string | null) {
    const choices = this.choices();
    const status = text ? "playing" : choices.length ? "choice" : "ended";
    this.update({
      text,
      tags,
      speaker,
      choices,
      status,
      pending: null,
      lineId: this.snapshot.lineId + 1,
      history: text ? this.record({ type: "line", text, tags, speaker }) : this.snapshot.history,
    });
    if (tags.length) this.emit({ type: "tags", tags });
    if (text) this.emit({ type: "line", snapshot: this.snapshot });
    if (status === "ended") this.emit({ type: "end" });
  }

  /** Shows the held line now, if there is one, without playing on. */
  private showPending() {
    const pending = this.snapshot.pending;
    if (!pending) return false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.display(pending.text, [...pending.tags], pending.speaker);
    return true;
  }
  /** Shows the held line, then plays on to the next, which is held in turn. */
  private reveal() {
    if (!this.showPending()) return;
    const { status, choices } = this.snapshot;
    if (status === "playing" && !choices.length) this.continueStory([]);
  }
  /**
   * With `pace`: shows the held line once its delay is over, or plays on from a line that's showing
   * with more to come (a save from before the line after it was held).
   */
  private schedule() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const { pending, status, choices } = this.snapshot;
    if (!this.pace || (!pending && (status !== "playing" || choices.length))) return;
    const generation = this.generation;
    const delay = pending ? Math.max(0, this.pace(pending)) : 0;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (generation === this.generation) this.advance();
    }, delay);
  }

  choose = (index: number) => {
    // A held line shows before the reply to it.
    this.reveal();
    const choice = this.choices().find((value) => value.index === index);
    if (!choice) throw new Error(`Choice ${index} is not available.`);
    if (this.snapshot.status === "waiting") return;
    this.step(() => this.story.ChooseChoiceIndex(index));
    if (this.historyLimit !== null)
      this.update({
        history: this.record({ type: "choice", index, text: choice.text, tags: choice.tags }),
      });
    this.emit({ type: "choice", choice });
    this.advance();
  };

  /**
   * Continues from a knot or stitch (`knot` or `knot.stitch`); the transcript is kept, and a held
   * line shows first.
   */
  jump = (path: string) => {
    this.showPending();
    this.generation++;
    this.step(() => this.story.ChoosePathString(path));
    this.update({ status: "playing" });
    this.advance();
  };
  /**
   * Plays the story from the top again, clearing the transcript. A controller that created its
   * story resets all of it, variables included. On a shared story (see `InkFlows`) only this
   * controller's flow starts over: a named flow is recreated, the default flow returns to the top;
   * variables, visit counts and other flows are kept.
   */
  restart = () => {
    this[invalidate]();
    if (this.ownsStory) {
      this.story.ResetState();
      this.enter();
    } else if (this.flow) {
      this.enter();
      this.story.RemoveFlow(this.flow);
      this.enter();
    } else {
      this.step(() => {
        this.story.ResetCallstack();
        this.story.state.ResetOutput();
        this.story.state.GoToStart();
      });
    }
    this.update({
      status: "idle",
      text: "",
      tags: [],
      choices: [],
      speaker: null,
      history: [],
      pending: null,
    });
    this.emit({ type: "reset" });
    this.start();
  };
  getVariable(name: string) {
    return this.story.variablesState.$(name);
  }
  setVariable(name: string, value: Parameters<Story["variablesState"]["$"]>[1]) {
    this.story.variablesState.$(name, value);
    this.update({});
  }
  observeVariable(name: string, observer: (name: string, value: unknown) => void) {
    this.story.ObserveVariable(name, observer);
    return () => this.story.RemoveVariableObserver(observer, name);
  }
  bindExternal(name: string, callback: (...args: any[]) => any, lookaheadSafe = false) {
    this.story.BindExternalFunction(name, callback, lookaheadSafe);
    return () => this.story.UnbindExternalFunction(name);
  }
  evaluate(name: string, args: unknown[] = []) {
    const result: unknown = this.step(() => this.story.EvaluateFunction(name, args));
    this.update({});
    return result;
  }
  /** Call after mutating the raw runtime if subscribed views need refreshing. */
  refresh = () => {
    this.update({ choices: this.snapshot.pending ? [] : this.choices() });
  };
  /** Cancels what the controller has scheduled: a held line's delay, and command continuations. */
  dispose = () => {
    this[invalidate]();
  };

  /**
   * Saves the Ink state, which covers every flow of the story, with this controller's display. For
   * several flows of one story, save through `InkFlows` instead.
   */
  save = (): NarrativeSave => {
    this.enter();
    const ink = this.story.state.ToJson();
    return {
      version: 1,
      storyId: this.storyId,
      ink,
      anchors: inkStateAnchors(this.story, ink),
      display: {
        text: this.snapshot.text,
        tags: [...this.snapshot.tags],
        speaker: this.snapshot.speaker,
        status: this.snapshot.status,
      },
      ...(this.historyLimit !== null && { history: this.snapshot.history }),
      ...(this.snapshot.pending && { pending: this.snapshot.pending }),
    };
  };

  /**
   * Restores a save: the Ink state of every flow, and this controller's display and transcript.
   * Throws without changing anything if the save is invalid, or belongs to another story; with
   * `lenient`, a save of an earlier version of the story restores what still fits instead (see
   * `InkRestoreOptions`). Returns what was kept and dropped.
   */
  restore = (save: NarrativeSave, options: InkRestoreOptions = {}): InkRestoreReport => {
    const migrate = !!options.lenient && save?.storyId !== this.storyId;
    if (
      save?.version !== 1 ||
      typeof save.storyId !== "string" ||
      (save.storyId !== this.storyId && !migrate) ||
      typeof save.ink !== "string" ||
      !validateDisplay(save.display, save.history, save.pending)
    ) {
      throw new Error("This save is invalid or belongs to a different story.");
    }
    this[invalidate]();
    const previous = this.story.state.ToJson();
    let report = exactRestore();
    try {
      if (migrate) {
        const migrated = migrateInkState(this.story, save.ink, save.anchors);
        report = migrated.report;
        this.story.state.LoadJson(migrated.json);
      } else this.story.state.LoadJson(save.ink);
    } catch (error) {
      this.story.state.LoadJson(previous);
      throw error;
    }
    const ended = report.ended.includes(this.flow);
    this[restoreDisplay](
      ended ? { ...save.display, status: "ended" } : save.display,
      save.history,
      save.pending,
    );
    return report;
  };

  /**
   * @internal Stops pending command continuations and a held line's delay, e.g. before the story's
   * state is replaced.
   */
  [invalidate]() {
    this.generation++;
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  /**
   * @internal Shows a saved display over already-loaded Ink state, resuming a waiting command. A
   * held line is held again, from the start of its delay; without `pace`, or in a flow that ended,
   * it shows at once.
   */
  [restoreDisplay](
    display: NarrativeDisplay,
    history?: readonly HistoryEntry[],
    pending?: PendingLine,
  ) {
    this[invalidate]();
    const limit = this.historyLimit;
    let kept: readonly HistoryEntry[] =
      limit === null
        ? []
        : limit === Infinity
          ? [...(history ?? [])]
          : (history ?? []).slice(-limit);
    this.historyId = kept.reduce((max, entry) => Math.max(max, entry.id), this.historyId);
    const held = pending && {
      text: pending.text,
      tags: [...pending.tags],
      speaker: pending.speaker,
    };
    // A flow that can't go on keeps its held line as said.
    if (held && display.status === "ended") kept = this.record({ type: "line", ...held }, kept);
    const hold = held && display.status !== "ended";
    this.update({
      ...display,
      tags: [...display.tags],
      choices: hold ? [] : this.choices(),
      lineId: this.snapshot.lineId + 1,
      history: kept,
      pending: hold ? held : null,
    });
    this.emit({ type: "restore" });
    if (hold && !this.pace) this.showPending();
    // A save taken while a command ran resumes after it; the command itself already happened.
    else if (display.status === "waiting") this.continueStory([]);
    else this.schedule();
  }
}
