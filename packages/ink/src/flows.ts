import { Story } from "inkjs";
import {
  InkController,
  fingerprint,
  validateDisplay,
  type CompiledStory,
  type HistoryEntry,
  type InkControllerOptions,
  type NarrativeDisplay,
  type PendingLine,
} from "./controller";
import { invalidate, restoreDisplay } from "./internal";
import {
  exactRestore,
  inkStateAnchors,
  migrateInkState,
  type InkRestoreOptions,
  type InkRestoreReport,
} from "./migrate";

/** The default flow's name in `InkFlows`, its saves and `InkControllerOptions.flow`. */
export const DEFAULT_FLOW = "";

export type InkFlowOptions = Omit<InkControllerOptions, "storyId" | "configure" | "flow">;

export interface InkFlowsOptions {
  /** Identifies the story in saves. Defaults to a fingerprint of the compiled story. */
  storyId?: string;
  /** Called once with the shared story, to bind external functions and observers. */
  configure?: (story: Story) => void;
  /** Options for every flow's controller; `flow(name, options)` overrides them. */
  defaults?: InkFlowOptions;
  /**
   * Options for a flow by its name, over `defaults`, whenever its controller is created: by
   * `flow(name)` or by `restore`, so flows a save brings back get them too. For kinds of flows
   * named by a prefix, such as `chat:` threads that keep a transcript and play at a typing pace.
   */
  flowOptions?: (name: string) => InkFlowOptions | undefined;
}

export interface InkFlowsSave {
  version: 1;
  storyId: string;
  /** The whole Ink state: every flow's position, and the shared variables. */
  ink: string;
  /** Where each flow's position stood in its passage, for lenient restores (`NarrativeSave`). */
  anchors?: Record<string, string>;
  /** Each flow's display, transcript and held line (`pace`), by name (`""` is the default flow). */
  flows: Record<
    string,
    { display: NarrativeDisplay; history?: readonly HistoryEntry[]; pending?: PendingLine }
  >;
}

/**
 * Parallel conversations in one Ink story: one `InkController` per flow, each with its own
 * position, choices and transcript, all sharing the story's variables. Typically a scene plays on
 * the default flow while chat threads, each a named flow, are left and resumed at will.
 */
export class InkFlows {
  readonly story: Story;
  readonly storyId: string;
  private defaults: InkFlowOptions;
  private flowOptions: InkFlowsOptions["flowOptions"];
  private controllers = new Map<string, InkController>();
  private unsubscribes = new Map<string, () => void>();
  private listeners = new Set<() => void>();

  constructor(compiled: CompiledStory, options: InkFlowsOptions = {}) {
    this.story = typeof compiled === "string" ? new Story(compiled) : new Story(compiled);
    this.storyId =
      options.storyId ??
      fingerprint(typeof compiled === "string" ? compiled : JSON.stringify(compiled));
    this.defaults = options.defaults ?? {};
    this.flowOptions = options.flowOptions;
    options.configure?.(this.story);
  }

  /**
   * The controller for a flow, created on first use (later `options` are ignored) with `options`
   * over `flowOptions(name)` and `defaults`. A new named flow starts at the top of the story, so it
   * usually begins with `jump(knot)`.
   */
  flow(name: string = DEFAULT_FLOW, options?: InkFlowOptions): InkController {
    const existing = this.controllers.get(name);
    if (existing) return existing;
    const controller = new InkController(this.story, {
      ...this.optionsFor(name),
      ...options,
      storyId: this.storyId,
      flow: name,
    });
    this.controllers.set(name, controller);
    this.unsubscribes.set(name, controller.subscribe(this.notify));
    this.notify();
    return controller;
  }
  private optionsFor(name: string): InkFlowOptions {
    return { ...this.defaults, ...this.flowOptions?.(name) };
  }
  has(name: string = DEFAULT_FLOW) {
    return this.controllers.has(name);
  }
  /** Flows with a controller, in creation order (`""` is the default flow). */
  get names(): string[] {
    return [...this.controllers.keys()];
  }
  /** Drops a named flow: its controller stops and its Ink position is discarded. */
  remove(name: string) {
    if (name === DEFAULT_FLOW) throw new Error("The default flow can't be removed.");
    const controller = this.controllers.get(name);
    controller?.[invalidate]();
    this.unsubscribes.get(name)?.();
    this.unsubscribes.delete(name);
    this.controllers.delete(name);
    if (this.story.state.aliveFlowNames?.includes(name)) this.story.RemoveFlow(name);
    this.notify();
  }

  /** Called whenever any flow's snapshot changes, or a flow is added or removed. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private notify = () => this.listeners.forEach((listener) => listener());

  /** Cancels what every flow has scheduled (held lines, command continuations). */
  dispose() {
    for (const controller of this.controllers.values()) controller.dispose();
  }

  save(): InkFlowsSave {
    const flows: InkFlowsSave["flows"] = {};
    for (const [name, controller] of this.controllers) {
      const { text, tags, speaker, status, history, pending } = controller.getSnapshot();
      flows[name] = {
        display: { text, tags: [...tags], speaker, status },
        ...(history.length > 0 && { history }),
        ...(pending && { pending }),
      };
    }
    const ink = this.story.state.ToJson();
    return {
      version: 1,
      storyId: this.storyId,
      ink,
      anchors: inkStateAnchors(this.story, ink),
      flows,
    };
  }

  /**
   * Restores every flow: the Ink state, then each saved flow's display and transcript (creating
   * controllers as needed). A line held by `pace` is held again, from the start of its delay.
   * Controllers missing from the save start over as idle. Throws without changing anything if the
   * save is invalid, or belongs to another story.
   *
   * With `lenient`, a save of an earlier version of the story restores what still fits instead:
   * variables, visit counts and every flow whose place can still be found. A flow whose place is
   * gone ends where it was, keeping its last line and transcript. Returns what was kept and
   * dropped, so a game can warn in development.
   */
  restore(save: InkFlowsSave, options: InkRestoreOptions = {}): InkRestoreReport {
    const migrate = !!options.lenient && save?.storyId !== this.storyId;
    if (
      save?.version !== 1 ||
      typeof save.storyId !== "string" ||
      (save.storyId !== this.storyId && !migrate) ||
      typeof save.ink !== "string" ||
      typeof save.flows !== "object" ||
      save.flows === null ||
      !Object.values(save.flows).every((flow) =>
        validateDisplay(flow?.display, flow?.history, flow?.pending),
      )
    )
      throw new Error("This save is invalid or belongs to a different story.");
    for (const controller of this.controllers.values()) controller[invalidate]();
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
    // Flows saved with a transcript come back keeping one, even before the host asks for them.
    for (const [name, flow] of Object.entries(save.flows))
      this.flow(
        name,
        flow.history && !this.optionsFor(name).history ? { history: true } : undefined,
      );
    const idle: NarrativeDisplay = { text: "", tags: [], speaker: null, status: "idle" };
    // Displays first, then resume flows that were waiting on a command, each in its own flow.
    const waiting: (() => void)[] = [];
    for (const [name, controller] of this.controllers) {
      const saved = save.flows[name];
      const display = !saved
        ? idle
        : report.ended.includes(name)
          ? { ...saved.display, status: "ended" as const }
          : saved.display;
      if (display.status === "waiting")
        waiting.push(() => controller[restoreDisplay](display, saved?.history));
      else controller[restoreDisplay](display, saved?.history, saved?.pending);
    }
    waiting.forEach((resume) => resume());
    return report;
  }
}
