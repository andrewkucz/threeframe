import { inkAsset, type CompiledStory, type InkController, type Story } from "@threeframe/ink";
import { evaluateCondition, type Condition } from "./conditions";
import type { CustomSceneType } from "./custom";
import type { Directive, DirectiveDefinition, FlowAction } from "./directives";
import {
  defaultVariables,
  type GameManifest,
  type LevelManifest,
  type SceneManifest,
  type StateValue,
} from "./manifest";
import type { GamePackage } from "./package";
import {
  SceneRunner,
  toError,
  type CustomSceneSnapshot,
  type ExternalFunction,
  type RunnerEvent,
} from "./runner";
import {
  SAVE_FILE_FORMAT,
  SAVE_FORMAT,
  SAVE_VERSION,
  SaveStore,
  openSaveFile,
  parseSave,
  type GamePhase,
  type GameProgress,
  type SaveFile,
  type SaveStoreOptions,
} from "./saves";
import { emptyStage, type StageState } from "./stage";
import { normalizeVariable, type VariableStore } from "./variables";
import type { NarrativeEvent } from "@threeframe/ink";

export interface AutosaveOptions {
  /** When a scene starts. Default true. */
  sceneStart?: boolean;
  /** After every choice. Default true. */
  choice?: boolean;
  /** When a level completes (the save resumes at the next level). Default true. */
  levelComplete?: boolean;
}

export interface GameSessionOptions {
  /** Extra directives, or replacements for built-ins with the same name. */
  directives?: readonly DirectiveDefinition[];
  /**
   * Save slots. Defaults to `localStorage`, with the manifest's slot count and autosave setting.
   * Pass options (for example a custom `persister`), your own store (`createSessionSaves`), or
   * `false` for no saves.
   */
  saves?:
    | SessionSaves
    | Pick<SaveStoreOptions<SaveFile, SessionSaveMeta>, SessionSaveOption>
    | false;
  /** When to write the autosave slot; `false` never autosaves. */
  autosave?: AutosaveOptions | false;
  /**
   * Ink external functions available in every scene. They are declared for raw `.ink` scripts
   * automatically, so authors call them without writing `EXTERNAL`.
   */
  externals?: Readonly<Record<string, ExternalFunction>>;
  /** Called for each scene's story before it starts, to bind observers or more functions. */
  configureStory?: (story: Story, scene: SceneManifest) => void;
  /** Replaces how scene scripts are loaded and compiled. */
  loadStory?: (scene: SceneManifest, signal: AbortSignal) => Promise<CompiledStory>;
  /**
   * Components that run `custom` scenes, by id. Renderers extend each type with what they draw;
   * the session uses the headless part (props, outcomes, externals).
   */
  customScenes?: readonly CustomSceneType[];
}

/** What a session's save slots list for each save. */
export interface SessionSaveMeta {
  phase: GamePhase;
  /** Seconds of play. */
  playtime: number;
  level: string | null;
  scene: string | null;
}

/** A session's save slots: `SaveFile`s, listed with their phase, playtime, level and scene. */
export type SessionSaves = SaveStore<SaveFile, SessionSaveMeta>;
type SessionSaveOption = "persister" | "slots" | "autosaves" | "namespace";

/** Save slots for a game's sessions, from its manifest: its slot count and autosave setting. */
export function createSessionSaves(
  manifest: GameManifest,
  options: Pick<SaveStoreOptions<SaveFile, SessionSaveMeta>, SessionSaveOption> = {},
): SessionSaves {
  return new SaveStore<SaveFile, SessionSaveMeta>({
    gameId: manifest.id,
    gameTitle: manifest.title,
    gameVersion: manifest.version,
    version: SAVE_VERSION,
    parse: (data) => parseSave(data, manifest),
    describe: (save) => ({
      phase: save.phase,
      playtime: save.progress.playtime,
      level: save.progress.level,
      scene: save.progress.scene,
    }),
    slots: manifest.saves?.slots ?? 3,
    autosaves: manifest.saves?.autosave === false ? 0 : 1,
    ...options,
  });
}

export type GameEvent =
  | { type: "phase"; phase: GamePhase }
  | { type: "scene-start"; level: LevelManifest; scene: SceneManifest }
  | { type: "scene-end"; level: LevelManifest; scene: SceneManifest }
  | { type: "level-complete"; level: LevelManifest }
  | { type: "variable"; name: string; value: StateValue; previous: StateValue }
  | { type: "directive"; directive: Directive; handled: boolean }
  | { type: "saved"; slot: string; save: SaveFile }
  /** A scene ended with a named outcome. */
  | { type: "outcome"; scene: SceneManifest; outcome: string; data?: unknown }
  | { type: "narrative"; event: NarrativeEvent }
  /** Something went wrong but play continues, e.g. an unknown directive. */
  | { type: "warning"; message: string; error?: Error }
  /** Play could not continue, e.g. a script failed to compile. */
  | { type: "error"; error: Error };

export interface GameSnapshot {
  revision: number;
  phase: GamePhase;
  paused: boolean;
  /** A scene's script is loading. */
  loading: boolean;
  level: LevelManifest | null;
  scene: SceneManifest | null;
  /** The current scene's story. Custom scenes have one only when they have a script. */
  controller: InkController | null;
  /** The running custom scene, if the current scene is one. */
  custom: CustomSceneSnapshot | null;
  stage: StageState;
  variables: Readonly<Record<string, StateValue>>;
  progress: Readonly<GameProgress>;
  /** The error that stopped play, if any. */
  error: Error | null;
}

/** Built-in Ink functions declared in every raw script. */
export const BUILTIN_EXTERNALS: readonly string[] = ["completed(id)", "outcome(id)"];

const freshProgress = (): GameProgress => ({
  level: null,
  scene: null,
  completedScenes: [],
  completedLevels: [],
  ending: null,
  playtime: 0,
  levelStart: null,
  outcomes: {},
});

const now = () => globalThis.performance?.now() ?? Date.now();

/**
 * A headless playthrough of a game package: phases, levels and scenes, state variables, and
 * saves. Scenes play on a `SceneRunner` (`session.runner`); renderers subscribe to snapshots and
 * drive the scene's `controller`.
 */
export class GameSession {
  readonly pkg: GamePackage;
  readonly manifest: GameManifest;
  /** Plays the scenes; the session decides which scene comes next. */
  readonly runner: SceneRunner;
  readonly saves: SessionSaves | null;
  private options: GameSessionOptions;
  private autosaveOptions: Required<AutosaveOptions> | false;
  private listeners = new Set<() => void>();
  private eventListeners = new Set<(event: GameEvent) => void>();
  private variableListeners = new Set<
    (name: string, value: StateValue, previous: StateValue) => void
  >();
  private snapshot: GameSnapshot;
  private stories = new Map<string, Promise<CompiledStory>>();
  private playStarted: number | null = null;
  private disposed = false;

  constructor(pkg: GamePackage, options: GameSessionOptions = {}) {
    this.pkg = pkg;
    this.manifest = pkg.manifest;
    this.options = options;
    this.saves =
      options.saves === false
        ? null
        : options.saves instanceof SaveStore
          ? options.saves
          : createSessionSaves(this.manifest, options.saves);
    this.autosaveOptions =
      options.autosave === false || !this.saves?.autosaveSlots.length
        ? false
        : { sceneStart: true, choice: true, levelComplete: true, ...options.autosave };
    this.snapshot = {
      revision: 0,
      phase: "title",
      paused: false,
      loading: false,
      level: null,
      scene: null,
      controller: null,
      custom: null,
      stage: emptyStage(),
      variables: defaultVariables(this.manifest),
      progress: freshProgress(),
      error: null,
    };
    this.runner = new SceneRunner({
      world: this.manifest,
      variables: this.variableStore(),
      directives: options.directives,
      externals: options.externals,
      customScenes: options.customScenes,
      configureStory: (story, scene) => {
        story.BindExternalFunction("completed", (id: string) => this.isCompleted(String(id)), true);
        story.BindExternalFunction(
          "outcome",
          (id: string) => this.snapshot.progress.outcomes[String(id)] ?? "",
          true,
        );
        options.configureStory?.(story, scene as SceneManifest);
      },
    });
    this.runner.subscribe(() => {
      const { loading, controller, custom, stage, error } = this.runner.getSnapshot();
      this.update({ loading, controller, custom, stage, error });
    });
    this.runner.onEvent((event) => this.onRunnerEvent(event));
  }

  /** Registered directives (the runner's). */
  get directives() {
    return this.runner.directives;
  }
  /** Registered custom scene types by id (the runner's). */
  get customScenes() {
    return this.runner.customScenes;
  }

  /** The manifest's variables, as the store the runner and Ink scripts use. */
  private variableStore(): VariableStore {
    return {
      values: () => this.snapshot.variables,
      get: (name) => this.getVariable(name),
      set: (name, value) => this.setVariable(name, value),
      subscribe: (listener) => {
        this.variableListeners.add(listener);
        return () => {
          this.variableListeners.delete(listener);
        };
      },
    };
  }

  // Subscriptions ---------------------------------------------------------------------------------

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  onEvent = (listener: (event: GameEvent) => void) => {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  };
  private emit(event: GameEvent) {
    this.eventListeners.forEach((listener) => listener(event));
  }
  private update(value: Partial<GameSnapshot>) {
    const phaseChanged = value.phase !== undefined && value.phase !== this.snapshot.phase;
    this.trackPlaytime(value.phase ?? this.snapshot.phase, value.paused ?? this.snapshot.paused);
    this.snapshot = { ...this.snapshot, ...value, revision: this.snapshot.revision + 1 };
    this.listeners.forEach((listener) => listener());
    if (phaseChanged) this.emit({ type: "phase", phase: this.snapshot.phase });
  }
  private warn(message: string, error?: unknown) {
    this.emit({
      type: "warning",
      message,
      error: error === undefined ? undefined : toError(error),
    });
  }

  private onRunnerEvent(event: RunnerEvent) {
    const { level, scene } = this.snapshot;
    switch (event.type) {
      case "scene-start":
        if (level && scene) this.emit({ type: "scene-start", level, scene });
        if (!event.restored && this.autosaveOptions && this.autosaveOptions.sceneStart)
          this.autosave(false);
        return;
      case "scene-end":
        return this.finishScene(event.action);
      case "narrative": {
        this.emit(event);
        const controller = this.snapshot.controller;
        if (event.event.type === "choice" && this.autosaveOptions && this.autosaveOptions.choice)
          queueMicrotask(() => {
            if (this.snapshot.controller === controller) this.autosave(true);
          });
        if (event.event.type === "line" || event.event.type === "choice") this.checkGameOver();
        return;
      }
      default:
        this.emit(event);
    }
  }

  private trackPlaytime(phase: GamePhase, paused: boolean) {
    const playing = phase === "playing" && !paused && !this.disposed;
    if (this.playStarted !== null && !playing) {
      this.snapshot.progress = {
        ...this.snapshot.progress,
        playtime: this.snapshot.progress.playtime + (now() - this.playStarted) / 1000,
      };
      this.playStarted = null;
    } else if (this.playStarted === null && playing) this.playStarted = now();
  }
  /** Progress including the time played since the last phase change. */
  private currentProgress(): GameProgress {
    const progress = this.snapshot.progress;
    return this.playStarted === null
      ? progress
      : { ...progress, playtime: progress.playtime + (now() - this.playStarted) / 1000 };
  }

  // Flow ------------------------------------------------------------------------------------------

  /** Starts a new playthrough from the first scene, with default variables. */
  newGame() {
    const level = this.manifest.levels[0];
    this.runner.stop();
    this.runner.setStage(emptyStage());
    this.update({
      variables: defaultVariables(this.manifest),
      progress: freshProgress(),
      error: null,
    });
    return this.enterLevel(level);
  }

  /**
   * Plays one scene directly, e.g. to test it from an editor. Variables default to the game's
   * initial values; pass some to start from a particular state.
   */
  playScene(sceneId: string, variables?: Readonly<Record<string, StateValue>>) {
    const found = this.findScene(sceneId);
    if (!found) throw new Error(`Unknown scene: ${sceneId}`);
    this.runner.stop();
    this.runner.setStage(emptyStage());
    this.update({
      variables: { ...defaultVariables(this.manifest), ...variables },
      progress: { ...freshProgress(), levelStart: { ...defaultVariables(this.manifest) } },
      error: null,
    });
    return this.enterScene(found.level, found.scene);
  }

  /** From `level-complete`, starts the next level; from `credits`, finishes the game. */
  proceed() {
    const { phase, level } = this.snapshot;
    if (phase === "credits") return this.update({ phase: "complete" });
    if (phase !== "level-complete" || !level) return;
    const next = this.manifest.levels[this.manifest.levels.indexOf(level) + 1];
    if (next) void this.enterLevel(next);
    else this.finishGame();
  }

  /** From `game-over` (or any time), restarts the current level with the variables it began with. */
  retryLevel() {
    const { level, progress } = this.snapshot;
    if (!level) return this.newGame();
    this.update({
      variables: { ...defaultVariables(this.manifest), ...progress.levelStart },
      error: null,
    });
    return this.enterLevel(level, false);
  }

  /** Back to the title screen. The playthrough's state is dropped (save first to keep it). */
  toTitle() {
    this.runner.stop();
    this.runner.setStage(emptyStage());
    this.update({ phase: "title", paused: false, level: null, scene: null });
    this.runner.setPaused(false);
  }

  setPaused(paused: boolean) {
    if (paused === this.snapshot.paused) return;
    this.runner.setPaused(paused);
    this.update({ paused });
  }

  /** While skipping, timed waits resolve immediately (fast-forward). */
  setSkipping(skipping: boolean) {
    this.runner.setSkipping(skipping);
  }

  private findScene(sceneId: string) {
    for (const level of this.manifest.levels) {
      const scene = level.scenes.find((entry) => entry.id === sceneId);
      if (scene) return { level, scene };
    }
    return undefined;
  }

  private enterLevel(level: LevelManifest, recordStart = true) {
    if (recordStart)
      this.update({
        progress: { ...this.snapshot.progress, levelStart: { ...this.snapshot.variables } },
      });
    return this.enterScene(level, level.scenes[0]);
  }

  private enterScene(level: LevelManifest, scene: SceneManifest, restore?: SaveFile["scene"]) {
    this.update({
      phase: "playing",
      level,
      scene,
      progress: { ...this.snapshot.progress, level: level.id, scene: scene.id },
    });
    const type =
      scene.kind === "custom" ? (this.customScenes.get(scene.component ?? "") ?? null) : null;
    return this.runner.start(scene, {
      story: scene.script ? (signal) => this.story(scene, type, signal) : undefined,
      restore: restore && {
        stage: restore.stage,
        narrative: restore.narrative,
        custom: restore.custom,
      },
    });
  }

  private story(scene: SceneManifest, type: CustomSceneType | null, signal: AbortSignal) {
    if (this.options.loadStory) return this.options.loadStory(scene, signal);
    signal.throwIfAborted();
    const script = scene.script!;
    // Custom scene types declare their own externals, so their compiles are kept apart.
    const key = `${script}\u0000${type?.id ?? ""}`;
    const cached = this.stories.get(key);
    if (cached) return cached;
    const asset = inkAsset(script, {
      format: script.toLowerCase().endsWith(".json") ? "json" : "ink",
      source: this.pkg.source,
      globals: {
        variables: defaultVariables(this.manifest),
        externals: [
          ...BUILTIN_EXTERNALS,
          ...Object.entries(this.options.externals ?? {}).map(
            ([name, fn]) =>
              `${name}(${Array.from({ length: fn.length }, (_, i) => `a${i}`).join(", ")})`,
          ),
          ...(type?.externals ?? []),
        ],
      },
    });
    // Compiles are shared between scenes using one script and never cancelled midway.
    const promise = asset.load(new AbortController().signal);
    this.stories.set(key, promise);
    promise.catch(() => this.stories.delete(key));
    return promise;
  }

  /** Drops cached compiled scripts, e.g. after editing package files. */
  invalidateScripts(path?: string) {
    if (!path) return this.stories.clear();
    for (const key of this.stories.keys())
      if (key.startsWith(`${path}\u0000`)) this.stories.delete(key);
  }

  private finishScene(action: FlowAction | null) {
    const { level, scene } = this.snapshot;
    if (!level || !scene) return;
    let flow = action;
    if (flow?.type === "end-scene" && flow.outcome !== undefined) {
      flow = this.applyOutcome(scene, flow.outcome, flow.data);
      // Outcome variables may have lost the game.
      if (this.snapshot.phase !== "playing" || this.snapshot.scene !== scene) return;
    }
    this.markCompleted(scene.id);
    this.emit({ type: "scene-end", level, scene });
    if (this.checkGameOver()) return;
    if (flow?.type === "end-level") return this.completeLevel();
    if (flow?.type === "game-over") return this.gameOver();
    if (flow?.type === "end-game") return this.finishGame(flow.ending);
    if (level.completeWhen !== undefined && this.test(level.completeWhen))
      return this.completeLevel();
    let next: SceneManifest | undefined;
    if (flow?.type === "goto") {
      next = level.scenes.find((entry) => entry.id === flow.scene);
      const elsewhere = next ? undefined : this.findScene(flow.scene);
      if (elsewhere) return void this.enterScene(elsewhere.level, elsewhere.scene);
      if (!next) this.warn(`goto: unknown scene ${flow.scene}`);
    }
    next ??= scene.next
      ? level.scenes.find((entry) => entry.id === scene.next)
      : level.scenes[level.scenes.indexOf(scene) + 1];
    if (next) void this.enterScene(level, next);
    else this.completeLevel();
  }

  private applyOutcome(scene: SceneManifest, outcome: string, data: unknown): FlowAction | null {
    const progress = this.snapshot.progress;
    this.update({
      progress: { ...progress, outcomes: { ...progress.outcomes, [scene.id]: outcome } },
    });
    this.emit({ type: "outcome", scene, outcome, data });
    const wiring = scene.outcomes?.[outcome];
    if (!wiring) return null;
    const apply = (name: string, value: () => StateValue) => {
      try {
        this.setVariable(name, value());
      } catch (error) {
        this.warn(`Outcome "${outcome}" of ${scene.id}: ${toError(error).message}`, error);
      }
    };
    for (const [name, value] of Object.entries(wiring.set ?? {})) apply(name, () => value);
    for (const [name, amount] of Object.entries(wiring.add ?? {}))
      apply(name, () => {
        const current = this.getVariable(name);
        if (typeof current !== "number") throw new Error(`${name} is not a number.`);
        return current + amount;
      });
    if (wiring.flow === "end-level") return { type: "end-level" };
    if (wiring.flow === "game-over") return { type: "game-over" };
    if (wiring.flow === "end-game") return { type: "end-game", ending: wiring.ending };
    if (wiring.next) return { type: "goto", scene: wiring.next };
    return null;
  }

  private markCompleted(sceneId: string) {
    const progress = this.snapshot.progress;
    if (!progress.completedScenes.includes(sceneId))
      this.update({
        progress: { ...progress, completedScenes: [...progress.completedScenes, sceneId] },
      });
  }

  private completeLevel() {
    const { level } = this.snapshot;
    if (!level) return;
    this.runner.stop();
    const progress = this.snapshot.progress;
    const index = this.manifest.levels.indexOf(level);
    const next = this.manifest.levels[index + 1];
    this.update({
      progress: {
        ...progress,
        completedLevels: progress.completedLevels.includes(level.id)
          ? progress.completedLevels
          : [...progress.completedLevels, level.id],
      },
    });
    this.emit({ type: "level-complete", level });
    if (this.autosaveOptions && this.autosaveOptions.levelComplete) {
      // Resumes at the start of the next level, or at the credits.
      this.autosave(false, {
        phase: next ? "playing" : this.manifest.credits ? "credits" : "complete",
        progress: {
          ...this.currentProgress(),
          level: next?.id ?? null,
          scene: next?.scenes[0]?.id ?? null,
          levelStart: { ...this.snapshot.variables },
        },
      });
    }
    if (level.interstitial === false) {
      if (next) void this.enterLevel(next);
      else this.finishGame();
    } else this.update({ phase: "level-complete" });
  }

  private gameOver() {
    this.runner.stop();
    this.update({ phase: "game-over" });
  }

  private finishGame(ending?: string) {
    this.runner.stop();
    const { level, progress } = this.snapshot;
    // Ending the game from inside a level completes that level too.
    const completedLevels =
      level && !progress.completedLevels.includes(level.id)
        ? [...progress.completedLevels, level.id]
        : progress.completedLevels;
    this.update({
      phase: this.manifest.credits ? "credits" : "complete",
      progress: { ...progress, completedLevels, ending: ending ?? progress.ending },
    });
    if (this.autosaveOptions) this.autosave(false);
  }

  private checkGameOver() {
    const condition = this.manifest.gameOverWhen;
    if (condition === undefined || this.snapshot.phase !== "playing") return false;
    if (!this.test(condition)) return false;
    this.gameOver();
    return true;
  }

  /** Evaluates a condition against the current state. Invalid conditions warn and count as false. */
  test(condition: Condition) {
    try {
      return evaluateCondition(condition, {
        variables: this.snapshot.variables,
        completed: (id) => this.isCompleted(id),
      });
    } catch (error) {
      this.warn(`Invalid condition: ${String(error instanceof Error ? error.message : error)}`);
      return false;
    }
  }

  /** Whether a scene or level id has been completed in this playthrough. */
  isCompleted(id: string) {
    const { completedScenes, completedLevels } = this.snapshot.progress;
    return completedScenes.includes(id) || completedLevels.includes(id);
  }

  // Directives ------------------------------------------------------------------------------------

  /**
   * Runs directive text now, as if from a command line, e.g. from a debug console. Returns the
   * promise of a blocking directive.
   */
  run(text: string) {
    return this.runner.run(text);
  }

  /** Resolves after `seconds` of unpaused play. */
  wait(seconds: number): Promise<void> {
    return this.runner.wait(seconds);
  }

  // Variables -------------------------------------------------------------------------------------

  getVariable(name: string): StateValue {
    if (!(name in this.snapshot.variables)) throw new Error(`Unknown variable: ${name}`);
    return this.snapshot.variables[name];
  }

  /** Sets a game state variable (clamped to its range) and mirrors it into the current scene's Ink. */
  setVariable(name: string, value: StateValue) {
    const definition = this.manifest.state?.variables?.[name];
    if (!definition) throw new Error(`Unknown variable: ${name}`);
    const next = normalizeVariable(definition, value, name);
    const previous = this.snapshot.variables[name];
    if (previous === next) return;
    this.update({ variables: { ...this.snapshot.variables, [name]: next } });
    this.emit({ type: "variable", name, value: next, previous });
    this.variableListeners.forEach((listener) => listener(name, next, previous));
    this.checkGameOver();
  }

  // Saves -----------------------------------------------------------------------------------------

  /**
   * A save of the current moment. Mid-scene saves record the exact passage; pass `false` to save
   * only progress and variables, which resume at the start of the scene.
   */
  createSave(withScene = true, overrides: Partial<SaveFile> = {}): SaveFile {
    const { level, scene, phase } = this.snapshot;
    const at = withScene && phase === "playing" && level && scene ? { level, scene } : null;
    const saved = at ? this.runner.saveScene() : null;
    const sceneState = at && saved ? { level: at.level.id, scene: at.scene.id, ...saved } : null;
    return {
      format: SAVE_FORMAT,
      version: SAVE_VERSION,
      game: { id: this.manifest.id, version: this.manifest.version, title: this.manifest.title },
      savedAt: new Date().toISOString(),
      label: level
        ? [level.title ?? level.id, scene?.title ?? scene?.id].filter(Boolean).join(" · ")
        : undefined,
      phase: phase === "title" || phase === "loading" ? "playing" : phase,
      progress: structuredClone(this.currentProgress()),
      variables: { ...this.snapshot.variables },
      ...(sceneState && { scene: sceneState }),
      ...overrides,
    };
  }

  /** Saves into a manual slot. Throws a `SaveError` if it can't, e.g. when storage is full. */
  async saveTo(slot: string, label?: string) {
    if (!this.saves) throw new Error("Saving is disabled for this game.");
    const save = this.createSave(true, label ? { label } : {});
    const result = await this.saves.save(slot, save, save.label ? { label: save.label } : {});
    if (!result.ok) throw result.error;
    this.emit({ type: "saved", slot, save });
    return save;
  }

  private autosave(withScene: boolean, overrides: Partial<SaveFile> = {}) {
    if (!this.saves?.autosaveSlots.length) return;
    const save = this.createSave(withScene, overrides);
    void this.saves.autosave(save).then((result) => {
      if (result.ok) this.emit({ type: "saved", slot: result.value.slot, save });
      else this.warn("Autosave failed.", result.error);
    });
  }

  /** Loads a slot, returning false when it is empty. Throws a `SaveError` for one it can't read. */
  async loadSlot(slot: string) {
    const result = await this.saves?.load(slot);
    if (!result) return false;
    if (!result.ok) {
      if (result.error.code === "empty") return false;
      throw result.error;
    }
    await this.load(result.value.data);
    return true;
  }

  /** Resumes the most recent save. Returns false when there is none. */
  async continueGame() {
    const latest = await this.saves?.latest();
    return latest ? this.loadSlot(latest.slot) : false;
  }

  /**
   * Loads a save: a `SaveFile`, or a save file's text as exported from a slot. Throws if it's
   * invalid, from a newer version, or for another game.
   */
  async load(input: SaveFile | string) {
    let parsed: unknown = input;
    if (typeof input === "string") parsed = JSON.parse(input) as unknown;
    if ((parsed as { format?: unknown })?.format === SAVE_FILE_FORMAT) {
      const opened = openSaveFile(parsed, {
        gameId: this.manifest.id,
        version: SAVE_VERSION,
        parse: (data) => parseSave(data, this.manifest),
      });
      if (!opened.ok) throw opened.error;
      parsed = opened.value.data;
    }
    const save = parseSave(parsed, this.manifest);
    const variables = defaultVariables(this.manifest);
    for (const [name, value] of Object.entries(save.variables))
      if (name in variables) variables[name] = value;
    this.runner.stop();
    this.runner.setStage(emptyStage());
    this.update({
      variables,
      progress: { ...freshProgress(), ...save.progress },
      paused: false,
      error: null,
    });
    this.runner.setPaused(false);
    if (save.phase === "credits" || save.phase === "complete") {
      this.update({ phase: save.phase, level: null, scene: null });
      return;
    }
    if (save.scene) {
      const found = this.findScene(save.scene.scene);
      if (found) return this.enterScene(found.level, found.scene, save.scene);
    }
    const scene = save.progress.scene ? this.findScene(save.progress.scene) : undefined;
    if (scene) return this.enterScene(scene.level, scene.scene);
    const level = this.manifest.levels.find((entry) => entry.id === save.progress.level);
    if (level) return this.enterLevel(level, false);
    this.warn("The saved position no longer exists in this game; starting from the beginning.");
    return this.newGame();
  }

  dispose() {
    this.runner.dispose();
    this.disposed = true;
    this.trackPlaytime(this.snapshot.phase, this.snapshot.paused);
    this.listeners.clear();
    this.eventListeners.clear();
    this.variableListeners.clear();
  }
}

export type { DirectiveValue } from "./directives";
