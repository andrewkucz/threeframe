import {
  InkController,
  type CompiledStory,
  type InkCommand,
  type NarrativeEvent,
  type NarrativeSave,
  type Story,
} from "@threeframe/ink";
import { externalNames, lineStory, resolveSceneProps, type CustomSceneType } from "./custom";
import {
  DirectiveRegistry,
  builtinDirectives,
  parseDirective,
  type Directive,
  type DirectiveContext,
  type DirectiveDefinition,
  type FlowAction,
} from "./directives";
import type { StageScene, StageWorld, StateValue } from "./manifest";
import { emptyStage, sceneStage, serializeStage, type StageState } from "./stage";
import { bindVariables, createVariableStore, type VariableStore } from "./variables";

export type ExternalFunction = (...args: any[]) => unknown;

export interface SceneRunnerOptions {
  /** The characters, backdrops and stage settings scenes use. */
  world: StageWorld;
  /** The state variables scenes read and write. Defaults to an empty store. */
  variables?: VariableStore;
  /** Extra directives, or replacements for built-ins with the same name. */
  directives?: readonly DirectiveDefinition[];
  /**
   * Ink functions bound on the stories the runner creates from compiled scripts. Controllers you
   * hand it (`story: controller`) are configured by you.
   */
  externals?: Readonly<Record<string, ExternalFunction>>;
  /** Called for each story the runner creates, before it starts. */
  configureStory?: (story: Story, scene: StageScene) => void;
  /**
   * Components that run `custom` scenes, by id. Renderers extend each type with what they draw;
   * the runner uses the headless part (props, outcomes, externals).
   */
  customScenes?: readonly CustomSceneType[];
}

/**
 * Where a scene's story comes from: a compiled story (the runner makes a controller for it), a
 * loader for one, or a controller to drive as is, such as one flow of a story shared by the whole
 * game (see `InkFlows` in `@threeframe/ink`).
 */
export type SceneStory =
  | CompiledStory
  | InkController
  | ((signal: AbortSignal) => Promise<CompiledStory>);

export interface SceneStartOptions {
  /** Required for `ink` scenes; optional for `custom` scenes, which play its knots. */
  story?: SceneStory;
  /** Knot (or `knot.stitch`) to start at instead of the story's beginning. */
  knot?: string;
  /** Resume a scene saved with `saveScene()`. */
  restore?: SceneSave;
  /**
   * Fades the screen through a color into the scene (`transition()`): the scene starts once the
   * screen is covered, so its stage never shows over the previous one.
   */
  transition?: SceneTransition;
}

/**
 * A fade through a color while play moves somewhere else (`SceneRunner.transition`): the screen is
 * covered (`out`), the change is made while it's covered and held there (`hold`), then it's
 * uncovered (`in`). Times are in seconds.
 */
export interface SceneTransition {
  /** The color the screen fades through. Default black. */
  color?: string;
  /** Seconds to cover the screen. */
  out?: number;
  /** Seconds the screen stays covered once the change is made. */
  hold?: number;
  /** Seconds to uncover it. */
  in?: number;
  /** A short line to show while the screen is covered, such as where and when play picks up. */
  caption?: string;
}

/** The timing a transition has where it doesn't give its own. */
export const DEFAULT_TRANSITION = { color: "#000000", out: 0.5, hold: 0.2, in: 0.6 } as const;

/** The curtain over the screen while a transition plays, for renderers to draw. */
export interface CurtainState {
  /** Counts transitions; overlapping ones share a curtain, and its id. */
  id: number;
  /**
   * `closing` while it covers the screen, `closed` once it has (the change is made, and the screen
   * stays covered for the hold), `opening` while it uncovers it again.
   */
  phase: "closing" | "closed" | "opening";
  color: string;
  /** Seconds this phase's fade takes: `out` while closing, `in` while opening, 0 while closed. */
  duration: number;
  /** When this phase began, in ms on `performance.now()`'s clock, so a renderer fades in step. */
  since: number;
  caption: string | null;
  /**
   * Seconds the screen stays covered once it's closed (`SceneTransition.hold`); 0 while skipping.
   * A renderer can hold it longer with `holdCurtain`: `SceneCurtain` keeps it covered until its
   * caption has been on screen that long, so a page that stalls as it loads doesn't eat it.
   */
  hold: number;
}

/** A scene that's over but still on screen until a transition covers it (`RunnerSnapshot.leaving`). */
export interface LeavingScene {
  scene: StageScene;
  /** The custom scene as it ended, to keep drawing (frozen: its handle is no longer active). */
  custom: CustomSceneSnapshot | null;
}

/** A scene in progress, from `saveScene()`. */
export interface SceneSave {
  stage: StageState;
  /** The exact story position, for stories the runner created. Shared stories are saved by their host. */
  narrative?: NarrativeSave;
  /** A custom scene's saved state. */
  custom?: Record<string, unknown>;
}

/** How a scene ended: the flow action that ended it (`end_scene won`, `goto`…), if any. */
export interface SceneEnd {
  scene: StageScene;
  action: FlowAction | null;
}

export type RunnerEvent =
  | { type: "scene-start"; scene: StageScene; restored: boolean }
  | { type: "scene-end"; scene: StageScene; action: FlowAction | null }
  | { type: "directive"; directive: Directive; handled: boolean }
  | { type: "narrative"; event: NarrativeEvent }
  /** Something went wrong but play continues, e.g. an unknown directive. */
  | { type: "warning"; message: string; error?: Error }
  /** The scene could not continue, e.g. a script failed to compile. */
  | { type: "error"; error: Error };

export interface RunnerSnapshot {
  revision: number;
  /** The scene playing, or null between scenes. */
  scene: StageScene | null;
  /** The scene's story is loading. */
  loading: boolean;
  paused: boolean;
  /** The scene's story. Custom scenes have one only when they were given a story. */
  controller: InkController | null;
  /** The running custom scene, if the scene is one. */
  custom: CustomSceneSnapshot | null;
  /** Persists between scenes: each scene starts from the previous stage. */
  stage: StageState;
  /** The error that stopped the scene, if any. */
  error: Error | null;
  /**
   * The curtain while a transition covers the screen, or null. Draw it over everything that plays,
   * and take no input to play while it's up.
   */
  curtain: CurtainState | null;
  /**
   * The scene that just ended, or that a transition is replacing, while it may still be on screen:
   * until the curtain has covered it, or right after it ended if no transition follows. Renderers
   * keep drawing its custom scene, so nothing vanishes before the curtain is over it.
   */
  leaving: LeavingScene | null;
}

/** Where a custom scene is in its lifetime, as renderers see it. */
export interface CustomSceneSnapshot {
  /** The scene's API for its component; one per run of the scene. */
  handle: CustomSceneHandle;
  /** The conversation on screen (from the scene's story or `say`); null between them. */
  talk: InkController | null;
  /** Counts conversations, for keying dialogue views. */
  talkId: number;
}

interface CustomSceneHost {
  active(): boolean;
  dialogue(knot: string): Promise<boolean>;
  say(lines: readonly { speaker?: string | null; text: string }[]): Promise<boolean>;
  complete(outcome: string | undefined, data: unknown): void;
  run(text: string): Promise<unknown> | void;
  warn(message: string, error?: unknown): void;
}

let handleIds = 0;

/**
 * A running custom scene, handed to its component: game state, conversations from the scene's
 * story, directives, and the scene's own state, shared between its views and optionally saved.
 * Every method becomes a no-op once the scene is over, so late callbacks can't affect what plays
 * next.
 */
export class CustomSceneHandle {
  /** Unique per run of a scene; re-entering the same scene makes a new handle. */
  readonly id = ++handleIds;
  readonly runner: SceneRunner;
  readonly scene: StageScene;
  /** The registered type, or null when none is registered for the scene's component. */
  readonly type: CustomSceneType | null;
  /** The scene's settings over the type's defaults. */
  readonly props: Readonly<Record<string, unknown>>;
  /** Whether the scene resumed from a save (its saved state is already in place). */
  readonly restored: boolean;
  private host: CustomSceneHost;
  private state = new Map<string, unknown>();
  private saved = new Set<string>();
  private externals = new Map<string, ExternalFunction>();
  private listeners = new Set<() => void>();

  /** @internal Created by the runner. */
  constructor(
    runner: SceneRunner,
    scene: StageScene,
    type: CustomSceneType | null,
    host: CustomSceneHost,
    restore?: Record<string, unknown>,
  ) {
    this.runner = runner;
    this.scene = scene;
    this.type = type;
    this.props = resolveSceneProps(type ?? undefined, scene.props);
    this.host = host;
    this.restored = !!restore;
    for (const [key, value] of Object.entries(restore ?? {})) {
      this.state.set(key, value);
      this.saved.add(key);
    }
  }

  /** False once the scene has ended (or play moved elsewhere). */
  get active() {
    return this.host.active();
  }
  /** Whether a conversation is on screen. */
  get talking() {
    return this.active && !!this.runner.getSnapshot().custom?.talk;
  }

  /**
   * Plays a knot of the scene's story in the dialogue box, choices and directives included, and
   * resolves when it runs out (`-> DONE`): `true` if it finished, `false` if the scene ended first.
   * Conversations queue; one plays at a time.
   */
  dialogue(knot: string) {
    return this.active ? this.host.dialogue(knot) : Promise.resolve(false);
  }

  /** Shows lines without a script, resolving once the player has read them. */
  say(speaker: string | null, text: string | readonly string[]) {
    if (!this.active) return Promise.resolve(false);
    const lines = (typeof text === "string" ? [text] : text).map((line) => ({
      speaker,
      text: line,
    }));
    return this.host.say(lines);
  }

  /** Ends the scene. A named outcome is reported to whoever started it. */
  complete(outcome?: string, data?: unknown) {
    if (this.active) this.host.complete(outcome, data);
  }

  /** Runs directive text such as `shake strength=8`; blocking ones return a promise. */
  directive(text: string) {
    return this.active ? this.host.run(text) : undefined;
  }

  /** Resolves after `seconds` of unpaused play. */
  wait(seconds: number) {
    return this.active ? this.runner.wait(seconds) : new Promise<void>(() => {});
  }

  getVariable(name: string) {
    return this.runner.variables.get(name);
  }
  setVariable(name: string, value: StateValue) {
    if (this.active) this.runner.variables.set(name, value);
  }

  /**
   * Implements one of the type's `externals` for the scene's story. Returns a function that
   * removes it again.
   */
  provide(name: string, fn: ExternalFunction) {
    this.externals.set(name, fn);
    return () => {
      if (this.externals.get(name) === fn) this.externals.delete(name);
    };
  }
  /** @internal Called by the scene's story. */
  callExternal(name: string, args: unknown[]) {
    const fn = this.externals.get(name);
    if (!fn) {
      this.host.warn(`The script called ${name}() but the scene doesn't provide it right now.`);
      return 0;
    }
    return fn(...args);
  }

  // Scene state -----------------------------------------------------------------------------------

  /** Scene state shared by the scene's views, e.g. its canvas and DOM parts. */
  hasState(key: string) {
    return this.state.has(key);
  }
  getState<T>(key: string): T | undefined {
    return this.state.get(key) as T | undefined;
  }
  /** Sets scene state. With `save`, the value (which must be JSON) goes into save files. */
  setState(key: string, value: unknown, options: { save?: boolean } = {}) {
    if (options.save) this.saved.add(key);
    if (this.state.get(key) === value && this.state.has(key)) return;
    this.state.set(key, value);
    this.listeners.forEach((listener) => listener());
  }
  /**
   * Returns a key's value, first setting it to `initial()` (without notifying subscribers) when the
   * key is new. Saved keys restored from a save keep their saved value.
   */
  ensureState<T>(key: string, initial: () => T, options: { save?: boolean } = {}): T {
    if (options.save) this.saved.add(key);
    if (!this.state.has(key)) this.state.set(key, initial());
    return this.state.get(key) as T;
  }
  subscribeState = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  /** The saved part of the scene state, or null when the scene saves nothing. */
  savedState(): Record<string, unknown> | null {
    if (!this.saved.size) return null;
    return structuredClone(
      Object.fromEntries([...this.saved].map((key) => [key, this.state.get(key)])),
    );
  }
}

const now = () => globalThis.performance?.now() ?? Date.now();

interface PendingWait {
  remaining: number;
  started: number;
  timer: ReturnType<typeof setTimeout> | null;
  resolve: () => void;
}

/** A transition in progress: its curtain, and the changes waiting for the screen to be covered. */
interface CurtainRun {
  state: CurtainState;
  timing: { out: number; hold: number; in: number };
  changes: (() => unknown)[];
  /** Resolves each `transition()` sharing this curtain, once it's open again. */
  waiting: (() => void)[];
  timer: ReturnType<typeof setTimeout> | null;
  /** What the timer does next, so skipping can do it at once. */
  next: (() => void) | null;
  /** Promises the curtain stays closed for: changes still being made, and `holdCurtain`. */
  pending: number;
  /** The hold time has passed. */
  held: boolean;
}

const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as PromiseLike<unknown> | null)?.then === "function";

/**
 * Plays scenes on a stage, one at a time, for a game that runs its own loop: a scene is a stage
 * setup (backdrop and cast) plus a story or a custom component, and ends with an optional named
 * outcome. Directives drive the serializable stage, which carries over from scene to scene.
 * Renderers subscribe to snapshots and drive the scene's `controller`.
 *
 * `GameSession` plays packages on top of it; games without packages use it directly.
 */
export class SceneRunner {
  readonly world: StageWorld;
  readonly variables: VariableStore;
  readonly directives: DirectiveRegistry;
  /** Registered custom scene types by id. */
  readonly customScenes: ReadonlyMap<string, CustomSceneType>;
  private options: SceneRunnerOptions;
  private listeners = new Set<() => void>();
  private eventListeners = new Set<(event: RunnerEvent) => void>();
  private snapshot: RunnerSnapshot = {
    revision: 0,
    scene: null,
    loading: false,
    paused: false,
    controller: null,
    custom: null,
    stage: emptyStage(),
    error: null,
    curtain: null,
    leaving: null,
  };
  private generation = 0;
  private curtain: CurtainRun | null = null;
  private curtainIds = 0;
  /** The stage a `setStage(…, { transition })` is waiting to put up, for saves. */
  private pendingStage: StageState | null = null;
  private leavingTimer: ReturnType<typeof setTimeout> | null = null;
  private abort: AbortController | null = null;
  /** Undoes what the current scene attached to its controller. */
  private detach: (() => void)[] = [];
  /** Whether the current scene's controller was created here (and so is saved here). */
  private owned = false;
  private ending: { resolve: (end: SceneEnd | null) => void } | null = null;
  private waits = new Set<PendingWait>();
  private skipping = false;
  private pendingFlow: FlowAction | null = null;
  private disposed = false;
  private talkQueue: Promise<unknown> = Promise.resolve();
  private endTalk: ((completed: boolean) => void) | null = null;

  constructor(options: SceneRunnerOptions) {
    this.options = options;
    this.world = options.world;
    this.variables = options.variables ?? createVariableStore({});
    this.directives = new DirectiveRegistry([...builtinDirectives, ...(options.directives ?? [])]);
    this.customScenes = new Map((options.customScenes ?? []).map((type) => [type.id, type]));
  }

  // Subscriptions ---------------------------------------------------------------------------------

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  onEvent = (listener: (event: RunnerEvent) => void) => {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  };
  private emit(event: RunnerEvent) {
    this.eventListeners.forEach((listener) => listener(event));
  }
  private update(value: Partial<RunnerSnapshot>) {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...value, revision: this.snapshot.revision + 1 };
    this.listeners.forEach((listener) => listener());
  }
  private warn(message: string, error?: unknown) {
    this.emit({
      type: "warning",
      message,
      error: error === undefined ? undefined : toError(error),
    });
  }
  private fail(error: unknown) {
    const result = toError(error);
    this.update({ error: result, loading: false });
    this.emit({ type: "error", error: result });
  }

  // Scenes ----------------------------------------------------------------------------------------

  /**
   * Starts a scene, replacing any scene in progress: sets up its stage (keeping what carries over
   * from the previous one), then plays its story from the start or `knot`, or runs its custom
   * component. Resolves once it's running; `scene-end` reports how it ended. With a `transition`,
   * the scene in progress stops at once, and this one starts once the screen is covered.
   */
  start(scene: StageScene, options: SceneStartOptions = {}): Promise<void> {
    return this.launch(scene, options).started;
  }

  /**
   * Plays a scene to its end, like `start`, resolving with how it ended, or null if it was stopped
   * or replaced first.
   */
  play(scene: StageScene, options: SceneStartOptions = {}): Promise<SceneEnd | null> {
    return this.launch(scene, options).ended;
  }

  private launch(scene: StageScene, options: SceneStartOptions) {
    const replaced = this.snapshot.scene;
    const custom = this.snapshot.custom;
    this.stopScene();
    const generation = this.generation;
    const ended = new Promise<SceneEnd | null>((resolve) => {
      this.ending = { resolve };
    });
    if (!options.transition) return { started: this.enter(scene, options, generation), ended };
    // The scene it replaces stays on screen, frozen, until the curtain covers it.
    if (replaced) this.leave(replaced, custom);
    const { covered } = this.cover(
      () => (generation === this.generation ? this.enter(scene, options, generation) : undefined),
      options.transition,
    );
    // Once it's running, not once the curtain is open again.
    return { started: covered, ended };
  }

  /** Stops the scene in progress, if any, keeping the stage as it is. */
  stop() {
    this.stopScene();
    this.update({
      scene: null,
      controller: null,
      custom: null,
      loading: false,
      error: null,
      leaving: null,
    });
  }

  /**
   * Replaces the stage, e.g. to set up a place between scenes or to restore one. With a
   * `transition`, it's replaced once the screen is covered (`transition()`), and a save made
   * meanwhile gets it already (`saveStage()`). The latest stage asked for wins.
   */
  setStage(stage: StageState = emptyStage(), options: { transition?: SceneTransition } = {}) {
    if (!options.transition) {
      this.pendingStage = null;
      return this.putStage(stage, false);
    }
    this.pendingStage = stage;
    void this.transition(() => {
      if (this.pendingStage !== stage) return;
      this.pendingStage = null;
      this.putStage(stage, true);
    }, options.transition);
  }

  private putStage(stage: StageState, covered: boolean) {
    this.update({
      stage: {
        ...stage,
        // Behind the curtain, nothing cross-fades: the screen opens on the new stage as it is.
        ...(covered && { backdrop: { ...stage.backdrop, duration: 0 } }),
        effects: [],
        effectId: this.snapshot.stage.effectId,
      },
      leaving: null,
    });
  }

  /** The stage for a save: the one a `setStage` is about to put up under a curtain, or the stage. */
  saveStage(): StageState {
    return serializeStage(this.pendingStage ?? this.snapshot.stage);
  }

  /** Changes the stage outside a scene's story, e.g. to set up a place between scenes. */
  updateStage(update: (stage: StageState) => StageState) {
    this.update({ stage: update(this.snapshot.stage) });
  }

  private stopScene() {
    this.generation++;
    this.abort?.abort();
    this.abort = null;
    this.detach.forEach((undo) => undo());
    this.detach = [];
    this.owned = false;
    this.pendingFlow = null;
    for (const wait of this.waits) this.resolveWait(wait, false);
    this.endTalk?.(false);
    this.endTalk = null;
    this.talkQueue = Promise.resolve();
    const ending = this.ending;
    this.ending = null;
    ending?.resolve(null);
  }

  private async enter(scene: StageScene, options: SceneStartOptions, generation: number) {
    const abort = new AbortController();
    this.abort = abort;
    this.update({ loading: true, error: null, scene, custom: null, leaving: null });
    const custom = scene.kind === "custom";
    const type = custom ? (this.customScenes.get(scene.component ?? "") ?? null) : null;
    if (custom && !type)
      this.warn(
        `No custom scene component "${scene.component ?? ""}" is registered for "${scene.id}".`,
      );
    const { story, restore } = options;
    // Assigned below; the story's custom externals call into it.
    let handle: CustomSceneHandle | null = null;
    let controller: InkController | null = null;
    if (story instanceof InkController) controller = story;
    else if (story !== undefined) {
      let compiled: CompiledStory;
      try {
        compiled = typeof story === "function" ? await story(abort.signal) : story;
      } catch (error) {
        if (generation === this.generation) this.fail(error);
        return;
      }
      if (generation !== this.generation) return;
      controller = new InkController(compiled, {
        configure: (inkStory) => {
          for (const [name, fn] of Object.entries(this.options.externals ?? {}))
            inkStory.BindExternalFunction(name, fn as (...args: any[]) => any);
          for (const name of externalNames(type?.externals))
            inkStory.BindExternalFunction(name, (...args: unknown[]) =>
              handle?.callExternal(name, args),
            );
          this.options.configureStory?.(inkStory, scene);
        },
        onCommand: (command) => this.runCommand(command, generation),
      });
      this.owned = true;
    } else if (!custom) {
      this.fail(new Error(`Scene "${scene.id}" has no story.`));
      return;
    }

    const restoreCustom = custom && restore && !restore.narrative ? restore.custom : undefined;
    if (custom)
      handle = new CustomSceneHandle(this, scene, type, this.customHost(generation), restoreCustom);
    if (controller && !this.owned) {
      // A controller handed in: borrow its commands and the type's externals for this scene.
      const target = controller;
      const previous = target.onCommand;
      target.onCommand = (command) => this.runCommand(command, generation);
      this.detach.push(() => {
        target.onCommand = previous;
      });
      for (const name of externalNames(type?.externals))
        this.detach.push(
          target.bindExternal(name, (...args: unknown[]) => handle?.callExternal(name, args)),
        );
    }

    let stage = sceneStage(this.world, scene, this.snapshot.stage);
    const restoredStage = () =>
      ({ ...restore!.stage, effects: [], effectId: this.snapshot.stage.effectId }) as StageState;
    let restored = false;
    if (restoreCustom) {
      stage = restoredStage();
      restored = true;
    } else if (restore?.narrative && controller && this.owned && !custom) {
      try {
        controller.restore(restore.narrative);
        stage = restoredStage();
        restored = true;
      } catch (error) {
        this.warn(
          `The save for "${scene.title ?? scene.id}" doesn't match its current script; restarting the scene.`,
          error,
        );
      }
    } else if (restore && controller && !this.owned && !custom) {
      // A shared story, already restored by its host: show it where it is.
      stage = restoredStage();
      restored = true;
    }
    // Behind the curtain, nothing cross-fades: the screen opens on the scene as it starts.
    if (options.transition) stage = { ...stage, backdrop: { ...stage.backdrop, duration: 0 } };
    if (controller) {
      const target = controller;
      // Stories the runner made sync with the variables; shared ones are synced by their host.
      if (this.owned)
        this.detach.push(
          bindVariables(target.story, this.variables, {
            onError: (message, error) => this.warn(message, error),
          }),
        );
      this.detach.push(target.onEvent((event) => this.onNarrative(event, generation)));
    }
    this.update({
      loading: false,
      controller,
      stage,
      custom: handle ? { handle, talk: null, talkId: 0 } : null,
    });
    this.emit({ type: "scene-start", scene, restored });
    if (restored || custom || !controller || generation !== this.generation) return;
    try {
      if (options.knot) controller.jump(options.knot);
      else if (controller.getSnapshot().status === "idle") controller.start();
      else this.warn(`"${scene.id}" was given a story that already started, and no knot to play.`);
    } catch (error) {
      this.fail(error);
    }
  }

  private customHost(generation: number): CustomSceneHost {
    return {
      active: () => generation === this.generation && !!this.snapshot.custom,
      dialogue: (knot) => {
        const controller = this.snapshot.controller;
        if (!controller) {
          this.warn(`"${this.snapshot.scene?.id}" has no story to play "${knot}" from.`);
          return Promise.resolve(false);
        }
        return this.talk(generation, controller, () => controller.jump(knot), `Knot "${knot}"`);
      },
      say: (lines) => {
        const controller = new InkController(lineStory(lines), { commandPrefix: false });
        return this.talk(generation, controller, controller.start, "say()");
      },
      complete: (outcome, data) => this.flow({ type: "end-scene", outcome, data }, generation),
      run: (text) => {
        const directive = parseDirective(text);
        return directive ? this.runDirective(directive, true, generation) : undefined;
      },
      warn: (message, error) => this.warn(message, error),
    };
  }

  /** Shows one conversation of a custom scene; conversations queue behind each other. */
  private talk(
    generation: number,
    controller: InkController,
    begin: () => void,
    label: string,
  ): Promise<boolean> {
    const run = () =>
      new Promise<boolean>((resolve) => {
        const current = this.snapshot.custom;
        if (generation !== this.generation || !current) return resolve(false);
        let off = () => {};
        const finish = (completed: boolean) => {
          if (this.endTalk !== finish) return;
          this.endTalk = null;
          off();
          const custom = this.snapshot.custom;
          if (generation === this.generation && custom)
            this.update({ custom: { ...custom, talk: null } });
          resolve(completed);
        };
        this.endTalk = finish;
        off = controller.onEvent((event) => {
          if (event.type === "end") finish(true);
        });
        this.update({ custom: { ...current, talk: controller, talkId: current.talkId + 1 } });
        try {
          begin();
        } catch (error) {
          this.warn(`${label} could not play: ${toError(error).message}`, error);
          finish(false);
        }
      });
    const result = this.talkQueue.then(run, run);
    this.talkQueue = result;
    return result;
  }

  /** Ends the scene: reports `scene-end`, settles `play()`, and clears the scene unless another started. */
  private finish(action: FlowAction | null, generation: number) {
    const scene = this.snapshot.scene;
    if (generation !== this.generation || !scene) return;
    const type = this.snapshot.custom?.handle.type;
    if (
      action?.type === "end-scene" &&
      action.outcome !== undefined &&
      type?.outcomes &&
      !type.outcomes.includes(action.outcome)
    )
      this.warn(`${type.name ?? type.id} ended with an undeclared outcome "${action.outcome}".`);
    const ending = this.ending;
    this.ending = null;
    const custom = this.snapshot.custom;
    this.stopScene();
    const after = this.generation;
    this.emit({ type: "scene-end", scene, action });
    ending?.resolve({ scene, action });
    if (this.generation === after) this.leave(scene, custom);
  }

  /**
   * Takes a scene off as the scene that's playing, keeping it on screen as `leaving`: until a
   * transition covers it, or, when none is closing by the time the host has reacted to the end
   * (the next task), right away.
   */
  private leave(scene: StageScene, custom: CustomSceneSnapshot | null) {
    this.update({
      scene: null,
      controller: null,
      custom: null,
      loading: false,
      leaving: { scene, custom: custom && { ...custom, talk: null } },
    });
    if (this.leavingTimer !== null) clearTimeout(this.leavingTimer);
    this.leavingTimer = setTimeout(() => {
      this.leavingTimer = null;
      if (this.snapshot.leaving && this.curtain?.state.phase !== "closing")
        this.update({ leaving: null });
    }, 0);
  }

  // Narrative and directives -----------------------------------------------------------------------

  private onNarrative(event: NarrativeEvent, generation: number) {
    if (generation !== this.generation) return;
    this.emit({ type: "narrative", event });
    if (generation !== this.generation) return;
    if (event.type === "tags")
      for (const tag of event.tags) {
        const directive = parseDirective(tag);
        if (directive && !DirectiveRegistry.reserved.has(directive.name))
          void this.runDirective(directive, false, generation);
      }
    if (event.type === "error") this.warn(event.error.message, event.error);
    // Custom scenes play knots as conversations; running out ends the conversation, not the scene.
    if (event.type === "end" && !this.snapshot.custom) this.finish(this.pendingFlow, generation);
  }

  private runCommand(command: InkCommand, generation: number) {
    const directive = parseDirective(command.text);
    if (!directive) return;
    return this.runDirective(directive, true, generation);
  }

  /**
   * Runs directive text now, as if from a command line, e.g. from a debug console or to change the
   * stage between scenes. Returns the promise of a blocking directive.
   */
  run(text: string) {
    const directive = parseDirective(text);
    return directive ? this.runDirective(directive, true, this.generation) : undefined;
  }

  private runDirective(
    directive: Directive,
    blocking: boolean,
    generation: number,
  ): Promise<unknown> | void {
    const definition = this.directives.get(directive.name);
    this.emit({ type: "directive", directive, handled: !!definition });
    if (!definition) return this.warn(`Unknown directive: ${directive.source}`);
    const currentStage = () => this.snapshot.stage;
    const context: DirectiveContext = {
      world: this.world,
      blocking,
      get stage() {
        return currentStage();
      },
      updateStage: (update) => {
        if (generation === this.generation) this.update({ stage: update(this.snapshot.stage) });
      },
      effect: (type, params = {}) => {
        if (generation !== this.generation) return;
        const stage = this.snapshot.stage;
        this.update({
          stage: {
            ...stage,
            effectId: stage.effectId + 1,
            // Renderers play effects as they arrive; keep a short tail for late subscribers.
            effects: [...stage.effects.slice(-15), { id: stage.effectId, type, params }],
          },
        });
      },
      getVariable: (name) => this.variables.get(name),
      setVariable: (name, value) => this.variables.set(name, value),
      wait: (seconds) => this.wait(seconds),
      flow: (action) => this.flow(action, generation),
    };
    try {
      const result = definition.run(directive, context);
      if (this.pendingFlow && blocking) return new Promise(() => {});
      return result instanceof Promise
        ? result.catch((error: unknown) =>
            this.warn(`${directive.source}: ${toError(error).message}`, error),
          )
        : undefined;
    } catch (error) {
      this.warn(`${directive.source}: ${toError(error).message}`, error);
    }
  }

  private flow(action: FlowAction, generation: number) {
    if (generation !== this.generation || !this.snapshot.scene) return;
    this.pendingFlow = action;
    // Leave the Ink continuation that issued the directive before ending the scene.
    queueMicrotask(() => {
      if (this.pendingFlow === action) this.finish(action, generation);
    });
  }

  // Transitions -----------------------------------------------------------------------------------

  /**
   * Fades the screen through a color and back, making `change` while it's covered, so what's on
   * screen never visibly swaps: the curtain closes (`out`), `change` runs, the screen stays covered
   * for the `hold` and until a promise `change` returns has settled, then the curtain opens (`in`).
   * Resolves once it's open again. Renderers draw the curtain from `snapshot.curtain`.
   *
   * Transitions that overlap share one curtain: a change asked for while it closes is made once
   * it's closed, one asked for while it's closed is made at once and holds it a little longer, and
   * one asked for while it opens closes it again. Their options update the curtain's (the latest
   * given wins). Curtains run on real time, also while paused, so a menu opened over one never
   * leaves the screen covered; while skipping they're instant.
   */
  transition(change: () => unknown, options: SceneTransition = {}): Promise<void> {
    return this.cover(change, options).done;
  }

  /**
   * Keeps the screen covered until `promise` settles, while a transition is covering it, e.g. until
   * the new stage's assets have loaded. Does nothing when no curtain is closing or closed.
   */
  holdCurtain(promise: PromiseLike<unknown>) {
    const run = this.curtain;
    if (run && run.state.phase !== "opening") this.holdFor(run, promise);
  }

  private cover(change: () => unknown, options: SceneTransition) {
    let covered!: () => void;
    const coveredPromise = new Promise<void>((resolve) => (covered = resolve));
    // Resolves once the change has been made and anything it returned has settled.
    const step = () => {
      let result: unknown;
      try {
        result = change();
      } catch (error) {
        this.warn(`A change behind the curtain failed: ${toError(error).message}`, error);
      }
      if (!isPromiseLike(result)) {
        covered();
        return;
      }
      const settle = (error?: unknown) => {
        if (error !== undefined)
          this.warn(`A change behind the curtain failed: ${toError(error).message}`, error);
        covered();
      };
      const settled = Promise.resolve(result).then(() => settle(), settle);
      if (this.curtain) this.holdFor(this.curtain, settled);
    };
    const done = new Promise<void>((resolve) => {
      if (this.disposed) return;
      const given = Object.fromEntries(
        Object.entries(options).filter(([, value]) => value !== undefined),
      ) as SceneTransition;
      let run = this.curtain;
      const fresh = !run;
      if (!run) {
        run = {
          state: {
            id: ++this.curtainIds,
            phase: "closing",
            color: given.color ?? DEFAULT_TRANSITION.color,
            duration: 0,
            since: now(),
            caption: given.caption ?? null,
            hold: given.hold ?? DEFAULT_TRANSITION.hold,
          },
          timing: {
            out: given.out ?? DEFAULT_TRANSITION.out,
            hold: given.hold ?? DEFAULT_TRANSITION.hold,
            in: given.in ?? DEFAULT_TRANSITION.in,
          },
          changes: [],
          waiting: [],
          timer: null,
          next: null,
          pending: 0,
          held: false,
        };
        this.curtain = run;
      } else {
        run.timing = {
          out: given.out ?? run.timing.out,
          hold: given.hold ?? run.timing.hold,
          in: given.in ?? run.timing.in,
        };
        run.state = {
          ...run.state,
          color: given.color ?? run.state.color,
          caption: given.caption ?? run.state.caption,
          hold: run.timing.hold,
        };
      }
      run.waiting.push(resolve);
      if (run.state.phase === "closed") {
        // Covered already: make it now, and hold the screen a little longer for it.
        this.publishCurtain(run);
        step();
        this.holdCurtainFor(run);
        return;
      }
      run.changes.push(step);
      if (fresh || run.state.phase === "opening") this.closeCurtain(run);
      else this.publishCurtain(run);
    });
    return { covered: coveredPromise, done };
  }

  private publishCurtain(run: CurtainRun, value: Partial<RunnerSnapshot> = {}) {
    if (this.curtain !== run) return;
    const curtain = this.skipping ? { ...run.state, hold: 0 } : run.state;
    this.update({ curtain, ...value });
  }

  private curtainTimer(run: CurtainRun, seconds: number, next: () => void) {
    if (run.timer !== null) clearTimeout(run.timer);
    run.next = next;
    run.timer = setTimeout(
      () => {
        run.timer = null;
        run.next = null;
        if (this.curtain === run) next();
      },
      this.skipping ? 0 : Math.max(0, seconds) * 1000,
    );
  }

  private closeCurtain(run: CurtainRun) {
    run.state = { ...run.state, phase: "closing", duration: run.timing.out, since: now() };
    this.publishCurtain(run);
    this.curtainTimer(run, run.timing.out, () => this.curtainClosed(run));
  }

  /** The screen is covered: make the changes, take down what was leaving, and hold. */
  private curtainClosed(run: CurtainRun) {
    run.state = { ...run.state, phase: "closed", duration: 0, since: now() };
    const changes = run.changes;
    run.changes = [];
    for (const change of changes) change();
    this.publishCurtain(run, { leaving: null });
    this.holdCurtainFor(run);
  }

  private holdCurtainFor(run: CurtainRun) {
    run.held = false;
    this.curtainTimer(run, run.timing.hold, () => {
      run.held = true;
      this.openWhenReady(run);
    });
  }

  private holdFor(run: CurtainRun, promise: PromiseLike<unknown>) {
    run.pending++;
    const release = () => {
      run.pending--;
      this.openWhenReady(run);
    };
    Promise.resolve(promise).then(release, release);
  }

  private openWhenReady(run: CurtainRun) {
    if (this.curtain !== run || run.state.phase !== "closed" || !run.held || run.pending > 0)
      return;
    run.state = { ...run.state, phase: "opening", duration: run.timing.in, since: now() };
    this.publishCurtain(run);
    this.curtainTimer(run, run.timing.in, () => {
      this.curtain = null;
      this.update({ curtain: null });
      run.waiting.forEach((resolve) => resolve());
    });
  }

  // Time ------------------------------------------------------------------------------------------

  /** Resolves after `seconds` of unpaused play; immediately while skipping. */
  wait(seconds: number): Promise<void> {
    if (this.skipping || seconds <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const wait: PendingWait = { remaining: seconds, started: 0, timer: null, resolve };
      this.waits.add(wait);
      if (!this.snapshot.paused) this.scheduleWait(wait);
    });
  }
  private scheduleWait(wait: PendingWait) {
    wait.started = now();
    wait.timer = setTimeout(() => this.resolveWait(wait), Math.max(0, wait.remaining * 1000));
  }
  private resolveWait(wait: PendingWait, settle = true) {
    if (wait.timer !== null) clearTimeout(wait.timer);
    this.waits.delete(wait);
    if (settle) wait.resolve();
  }

  /** Pauses timed waits, e.g. while a menu covers the stage. */
  setPaused(paused: boolean) {
    if (paused === this.snapshot.paused) return;
    for (const wait of this.waits) {
      if (paused && wait.timer !== null) {
        clearTimeout(wait.timer);
        wait.timer = null;
        wait.remaining -= (now() - wait.started) / 1000;
      } else if (!paused) this.scheduleWait(wait);
    }
    this.update({ paused });
  }

  /** While skipping, timed waits resolve immediately (fast-forward). */
  setSkipping(skipping: boolean) {
    this.skipping = skipping;
    if (!skipping) return;
    for (const wait of this.waits) this.resolveWait(wait);
    const run = this.curtain;
    if (!run) return;
    // A renderer holding it for its caption lets go once the hold is 0.
    this.publishCurtain(run);
    if (run.next) this.curtainTimer(run, 0, run.next);
  }

  // Saves -----------------------------------------------------------------------------------------

  /**
   * The scene in progress, to resume with `start(scene, { story, restore })`, or null when there's
   * nothing to resume mid-way (no scene, a story that hasn't started, or a custom scene without
   * saved state, which restarts instead). For a controller you handed in, only the stage is saved:
   * save its story yourself.
   */
  saveScene(): SceneSave | null {
    const { scene, controller, custom, stage } = this.snapshot;
    if (!scene) return null;
    if (custom) {
      const saved = custom.handle.savedState();
      return saved && { stage: serializeStage(stage), custom: saved };
    }
    if (!controller) return null;
    if (!this.owned) return { stage: serializeStage(stage) };
    if (controller.getSnapshot().status === "idle") return null;
    return { stage: serializeStage(stage), narrative: controller.save() };
  }

  dispose() {
    this.stopScene();
    if (this.curtain?.timer) clearTimeout(this.curtain.timer);
    this.curtain = null;
    if (this.leavingTimer !== null) clearTimeout(this.leavingTimer);
    this.disposed = true;
    this.listeners.clear();
    this.eventListeners.clear();
  }
}

export function toError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error));
}
