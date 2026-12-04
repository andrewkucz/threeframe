import { Story } from "inkjs";
import {
  InkController,
  fingerprint,
  validateDisplay,
  type CompiledStory,
  type HistoryEntry,
  type InkControllerOptions,
  type NarrativeDisplay,
} from "./controller";
import { invalidate, restoreDisplay } from "./internal";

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
}

export interface InkFlowsSave {
  version: 1;
  storyId: string;
  /** The whole Ink state: every flow's position, and the shared variables. */
  ink: string;
  /** Each flow's display and transcript, by flow name (`""` is the default flow). */
  flows: Record<string, { display: NarrativeDisplay; history?: readonly HistoryEntry[] }>;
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
  private controllers = new Map<string, InkController>();
  private unsubscribes = new Map<string, () => void>();
  private listeners = new Set<() => void>();

  constructor(compiled: CompiledStory, options: InkFlowsOptions = {}) {
    this.story = typeof compiled === "string" ? new Story(compiled) : new Story(compiled);
    this.storyId =
      options.storyId ??
      fingerprint(typeof compiled === "string" ? compiled : JSON.stringify(compiled));
    this.defaults = options.defaults ?? {};
    options.configure?.(this.story);
  }

  /**
   * The controller for a flow, created on first use (later `options` are ignored). A new named flow
   * starts at the top of the story, so it usually begins with `jump(knot)`.
   */
  flow(name: string = DEFAULT_FLOW, options?: InkFlowOptions): InkController {
    const existing = this.controllers.get(name);
    if (existing) return existing;
    const controller = new InkController(this.story, {
      ...this.defaults,
      ...options,
      storyId: this.storyId,
      flow: name,
    });
    this.controllers.set(name, controller);
    this.unsubscribes.set(name, controller.subscribe(this.notify));
    this.notify();
    return controller;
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

  save(): InkFlowsSave {
    const flows: InkFlowsSave["flows"] = {};
    for (const [name, controller] of this.controllers) {
      const { text, tags, speaker, status, history } = controller.getSnapshot();
      flows[name] = {
        display: { text, tags: [...tags], speaker, status },
        ...(history.length > 0 && { history }),
      };
    }
    return { version: 1, storyId: this.storyId, ink: this.story.state.ToJson(), flows };
  }

  /**
   * Restores every flow: the Ink state, then each saved flow's display and transcript (creating
   * controllers as needed). Controllers missing from the save start over as idle. Throws without
   * changing anything if the save is invalid or belongs to another story.
   */
  restore(save: InkFlowsSave) {
    if (
      save?.version !== 1 ||
      save.storyId !== this.storyId ||
      typeof save.ink !== "string" ||
      typeof save.flows !== "object" ||
      save.flows === null ||
      !Object.values(save.flows).every((flow) => validateDisplay(flow?.display, flow?.history))
    )
      throw new Error("This save is invalid or belongs to a different story.");
    for (const controller of this.controllers.values()) controller[invalidate]();
    const previous = this.story.state.ToJson();
    try {
      this.story.state.LoadJson(save.ink);
    } catch (error) {
      this.story.state.LoadJson(previous);
      throw error;
    }
    // Flows saved with a transcript come back keeping one, even before the host asks for them.
    for (const [name, flow] of Object.entries(save.flows))
      this.flow(name, flow.history ? { history: true } : undefined);
    const idle: NarrativeDisplay = { text: "", tags: [], speaker: null, status: "idle" };
    // Displays first, then resume flows that were waiting on a command, each in its own flow.
    const waiting: (() => void)[] = [];
    for (const [name, controller] of this.controllers) {
      const saved = save.flows[name];
      const display = saved?.display ?? idle;
      if (display.status === "waiting")
        waiting.push(() => controller[restoreDisplay](display, saved?.history));
      else controller[restoreDisplay](display, saved?.history);
    }
    waiting.forEach((resume) => resume());
  }
}
