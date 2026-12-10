import type { NarrativeSave } from "@threeframe/ink";
import type { GameManifest, StateValue } from "./manifest";
import type { StageState } from "./stage";

type MaybePromise<T> = T | Promise<T>;

/** Key-value storage for saves and settings. Sync or async; defaults to `localStorage`. */
export interface Persister {
  get(key: string): MaybePromise<string | null>;
  set(key: string, value: string): MaybePromise<void>;
  remove(key: string): MaybePromise<void>;
}

/** Browser `localStorage`, or memory where it is unavailable (private mode, SSR, tests). */
export function localStoragePersister(): Persister {
  let storage: Storage | undefined;
  try {
    storage = globalThis.localStorage;
    storage?.getItem("");
  } catch {
    storage = undefined;
  }
  if (!storage) return memoryPersister();
  const local = storage;
  return {
    get: (key) => local.getItem(key),
    set: (key, value) => local.setItem(key, value),
    remove: (key) => local.removeItem(key),
  };
}

/**
 * Storage in memory, for tests and where nothing should persist. With `quota` (in characters,
 * keys included), writes that don't fit throw a `QuotaExceededError`, as a full `localStorage` does.
 */
export function memoryPersister(
  initial: Record<string, string> = {},
  { quota }: { quota?: number } = {},
): Persister & { readonly data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: (key) => data.get(key) ?? null,
    set: (key, value) => {
      if (quota !== undefined) {
        let used = key.length + value.length;
        for (const [other, stored] of data) if (other !== key) used += other.length + stored.length;
        if (used > quota) throw new DOMException("The storage is full.", "QuotaExceededError");
      }
      data.set(key, value);
    },
    remove: (key) => {
      data.delete(key);
    },
  };
}

/** Whether an error is storage running out of room, such as a full `localStorage`. */
export function isQuotaError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    code === 22 ||
    code === 1014
  );
}

export type GamePhase =
  | "title"
  | "loading"
  | "playing"
  | "level-complete"
  | "game-over"
  | "credits"
  | "complete";

/** How far along a playthrough is. */
export interface GameProgress {
  level: string | null;
  scene: string | null;
  completedScenes: string[];
  completedLevels: string[];
  /** Ending reached with `end_game`, if any. */
  ending: string | null;
  /** Seconds of unpaused play. */
  playtime: number;
  /** Variables as they were when the current level began, for retrying it. */
  levelStart: Record<string, StateValue> | null;
  /** The latest named outcome of each scene that ended with one, by scene id. */
  outcomes: Record<string, string>;
}

export const SAVE_FORMAT = "threeframe.save";
export const SAVE_VERSION = 1;

/**
 * A portable save. Progress and variables are always enough to resume at the start of the saved
 * scene; `scene` additionally restores the exact passage when the scene's script is unchanged.
 */
export interface SaveFile {
  format: typeof SAVE_FORMAT;
  version: typeof SAVE_VERSION;
  game: { id: string; version?: string; title?: string };
  /** ISO timestamp. */
  savedAt: string;
  /** Human-readable description, e.g. the level and scene titles. */
  label?: string;
  phase: GamePhase;
  progress: GameProgress;
  variables: Record<string, StateValue>;
  scene?: {
    level: string;
    scene: string;
    /** The exact passage of an Ink scene. */
    narrative?: NarrativeSave;
    /** A custom scene's saved state (its `useSaved` values). */
    custom?: Record<string, unknown>;
    stage: StageState;
  };
  /** Free-form data for custom code. */
  extra?: Record<string, unknown>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const stringArray = (value: unknown) =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

/** Validates a save's structure (and, with a manifest, that it belongs to the game). */
export function parseSave(value: unknown, manifest?: GameManifest): SaveFile {
  const json = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  const fail = (message: string): never => {
    throw new Error(`Invalid save file: ${message}`);
  };
  if (!isRecord(json)) return fail("expected a JSON object.");
  if (json.format !== SAVE_FORMAT) fail(`expected format "${SAVE_FORMAT}".`);
  if (json.version !== SAVE_VERSION) fail(`unsupported version ${String(json.version)}.`);
  if (!isRecord(json.game) || typeof json.game.id !== "string") fail("missing game id.");
  if (typeof json.savedAt !== "string") fail("missing savedAt.");
  const progress = json.progress;
  if (
    !isRecord(progress) ||
    !stringArray(progress.completedScenes) ||
    !stringArray(progress.completedLevels) ||
    !(progress.level === null || typeof progress.level === "string") ||
    !(progress.scene === null || typeof progress.scene === "string")
  )
    fail("malformed progress.");
  if (!isRecord(json.variables)) fail("malformed variables.");
  if (
    json.scene !== undefined &&
    (!isRecord(json.scene) ||
      typeof json.scene.scene !== "string" ||
      !isRecord(json.scene.stage) ||
      !(isRecord(json.scene.narrative) || isRecord(json.scene.custom)))
  )
    fail("malformed scene state.");
  const save = json as unknown as SaveFile;
  save.progress.ending ??= null;
  save.progress.playtime ??= 0;
  save.progress.levelStart ??= null;
  if (!isRecord(save.progress.outcomes)) save.progress.outcomes = {};
  if (manifest && save.game.id !== manifest.id)
    throw new Error(`This save belongs to a different game (${save.game.title ?? save.game.id}).`);
  return save;
}

// Save files ----------------------------------------------------------------------------------------

/** What went wrong with a save, for the menu to say. */
export type SaveErrorCode =
  /** Nothing is saved in that slot. */
  | "empty"
  /** Not a save, or a damaged one. */
  | "malformed"
  /** A save of another game. */
  | "wrong-game"
  /** A save from a newer version of the game, which this one can't read. */
  | "newer"
  /** Storage is full. */
  | "quota"
  /** Storage failed otherwise: unavailable, blocked or broken. */
  | "storage"
  /** Not a slot this store writes to. */
  | "slot";

const SAVE_ERROR_MESSAGES: Record<SaveErrorCode, string> = {
  empty: "Nothing is saved there.",
  malformed: "This isn't a save file, or it's damaged.",
  "wrong-game": "This save is from a different game.",
  newer: "This save is from a newer version of the game.",
  quota: "There's no room left to save. Delete a save and try again.",
  storage: "Saves can't be stored here.",
  slot: "There's no such save slot.",
};

/** A save that can't be read or written, with a code to tell why and a message to show. */
export class SaveError extends Error {
  readonly code: SaveErrorCode;
  constructor(
    code: SaveErrorCode,
    message = SAVE_ERROR_MESSAGES[code],
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "SaveError";
    this.code = code;
  }
}

/** The outcome of a save operation: its value, or why it failed. Never thrown. */
export type SaveResult<T> = { ok: true; value: T } | { ok: false; error: SaveError };

const ok = <T>(value: T): SaveResult<T> => ({ ok: true, value });
const fail = <T>(error: SaveError): SaveResult<T> => ({ ok: false, error });
/** A failed write or read as a `SaveError`: full storage, or any other storage failure. */
const storageError = (error: unknown) =>
  error instanceof SaveError
    ? error
    : isQuotaError(error)
      ? new SaveError("quota", undefined, { cause: error })
      : new SaveError("storage", undefined, { cause: error });

export const SAVE_FILE_FORMAT = "threeframe.save-file";
export const SAVE_FILE_VERSION = 1;

/** The game a save file belongs to. */
export interface SaveGameInfo {
  /** Saves only load into the game with this id. */
  id: string;
  title?: string;
  /** The game's own version, for people reading the file. */
  version?: string;
}

/**
 * A save as stored in a slot and exported as a file: the game's save data, wrapped with what tells
 * whose it is, which version of the game's data it holds, and what a menu lists for it.
 */
export interface SaveEnvelope<T = unknown, M = unknown> {
  format: typeof SAVE_FILE_FORMAT;
  /** The layout of this wrapper. */
  formatVersion: number;
  game: SaveGameInfo;
  /**
   * The version of `data`'s layout, as the game numbers it: loading refuses newer ones, and the
   * game's `parse` brings older ones up to date.
   */
  version: number;
  /** ISO timestamp. */
  savedAt: string;
  /** A name the player gave it. */
  label?: string;
  /** What a menu shows for it (`SaveStoreOptions.describe`). */
  meta: M;
  data: T;
}

/** How to read a game's save files. */
export interface SaveFileOptions<T> {
  gameId: string;
  /** The version of save data this build writes. Defaults to 1. */
  version?: number;
  /**
   * Checks save data from a slot or a file, given the version it was saved with, and returns it as
   * this build uses it: bringing older data up to date, or leaving that for later. Throw to refuse
   * it, a `SaveError` with a code of its own or any error, which counts as malformed. Defaults to
   * accepting any value.
   */
  parse?: (data: unknown, version: number) => T;
}

/** A save file that checked out: its wrapper, and its data as the game's `parse` returned it. */
export interface OpenedSaveFile<T, M = unknown> {
  envelope: SaveEnvelope<unknown, M>;
  data: T;
}

/**
 * Reads a save file (its text, or the parsed JSON), checking its format, that it's this game's and
 * not from a newer version, then the data itself with `parse`. Never throws.
 */
export function openSaveFile<T, M = unknown>(
  input: unknown,
  { gameId, version = 1, parse = (data) => data as T }: SaveFileOptions<T>,
): SaveResult<OpenedSaveFile<T, M>> {
  let json = input;
  if (typeof input === "string")
    try {
      json = JSON.parse(input) as unknown;
    } catch (error) {
      return fail(new SaveError("malformed", undefined, { cause: error }));
    }
  if (!isRecord(json) || json.format !== SAVE_FILE_FORMAT || typeof json.formatVersion !== "number")
    return fail(new SaveError("malformed"));
  if (json.formatVersion > SAVE_FILE_VERSION) return fail(new SaveError("newer"));
  const game = json.game;
  if (!isRecord(game) || typeof game.id !== "string") return fail(new SaveError("malformed"));
  if (game.id !== gameId) {
    const title = typeof game.title === "string" ? game.title : game.id;
    return fail(new SaveError("wrong-game", `This save is from a different game (${title}).`));
  }
  if (
    typeof json.version !== "number" ||
    !Number.isInteger(json.version) ||
    typeof json.savedAt !== "string" ||
    !("data" in json)
  )
    return fail(new SaveError("malformed"));
  if (json.version > version) return fail(new SaveError("newer"));
  try {
    const data = parse(json.data, json.version);
    return ok({ envelope: json as unknown as SaveEnvelope<unknown, M>, data });
  } catch (error) {
    return fail(
      error instanceof SaveError ? error : new SaveError("malformed", undefined, { cause: error }),
    );
  }
}

/** A save file ready to download: its name and its text. */
export interface SaveFileExport {
  fileName: string;
  text: string;
}

/** A save file's text (pretty JSON) and a name such as `my-game-2026-01-31-1415.save.json`. */
export function exportSaveFile(envelope: SaveEnvelope): SaveFileExport {
  const stamp = envelope.savedAt.slice(0, 16).replace(/[T:]/g, "-");
  return {
    fileName: `${envelope.game.id}-${stamp}.save.json`,
    text: JSON.stringify(envelope, null, 2),
  };
}

/** Offers a save file to the player as a download. Browsers only. */
export function downloadSaveFile({ fileName, text }: SaveFileExport) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The text of a file the player picked (from an `<input type="file">`), for importing a save. */
export const readSaveFile = (file: Blob): Promise<string> => file.text();

// Save slots ----------------------------------------------------------------------------------------

/** A saved slot, as menus list it. Listing reads only the store's index, never the saves. */
export interface SaveEntry<M> {
  slot: string;
  kind: "auto" | "manual";
  /** ISO timestamp. */
  savedAt: string;
  /** The version of the game's data it holds. */
  version: number;
  label?: string;
  meta: M;
}

/** A slot in a listing: its save, or `null` when it's empty. */
export interface SaveSlot<M> {
  slot: string;
  kind: "auto" | "manual";
  entry: SaveEntry<M> | null;
}

/** A save read from a slot: what the listing shows for it, and its data. */
export interface LoadedSave<T, M> {
  entry: SaveEntry<M>;
  data: T;
}

export interface SaveStoreOptions<T, M> extends SaveFileOptions<T> {
  /** Shown in save files, for people reading them. */
  gameTitle?: string;
  gameVersion?: string;
  /** What menus list with each save, stored apart from it so listing stays cheap. */
  describe?: (data: T) => M;
  /** Storage. Defaults to `localStorage`, or memory where it's unavailable. */
  persister?: Persister;
  /** Manual slots: a count (`"1"`…`"n"`) or names. Defaults to 3. */
  slots?: number | readonly string[];
  /**
   * Autosaves kept, newest first: each autosave replaces the oldest (`"auto"`, `"auto-2"`…).
   * 0 turns autosaving off. Defaults to 1.
   */
  autosaves?: number;
  /** Key prefix. Defaults to `"threeframe"`. */
  namespace?: string;
}

interface IndexRecord<M> {
  savedAt: string;
  version: number;
  label?: string;
  meta: M;
  /** Write order, which breaks ties between saves made in the same millisecond. */
  seq: number;
}
interface SaveIndex<M> {
  version: 1;
  seq: number;
  slots: Record<string, IndexRecord<M>>;
}

/**
 * Save slots over a `Persister`: manual slots the player picks, and a short rotation of autosaves.
 * Each slot is one key holding a save file (`SaveEnvelope`); an index key holds what menus list
 * for every slot, so listing never reads a save. Writes are serialized, and no operation throws:
 * each returns a `SaveResult`, with a `SaveError` such as `quota` when storage is full. A write
 * that fails leaves the slot as it was.
 *
 * Subscribe to update menus whenever a slot changes.
 */
export class SaveStore<T, M = Record<string, never>> {
  readonly gameId: string;
  readonly persister: Persister;
  /** Manual slots, in order. */
  readonly slots: readonly string[];
  /** Autosave slots, in rotation; empty when autosaves are off. */
  readonly autosaveSlots: readonly string[];
  /** The version of save data this build writes. */
  readonly version: number;
  private game: SaveGameInfo;
  private parseData: (data: unknown, version: number) => T;
  private describe: (data: T) => M;
  private namespace: string;
  private listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private revision = 0;

  constructor({
    gameId,
    gameTitle,
    gameVersion,
    version = 1,
    parse = (data) => data as T,
    describe = () => ({}) as M,
    persister = localStoragePersister(),
    slots = 3,
    autosaves = 1,
    namespace = "threeframe",
  }: SaveStoreOptions<T, M>) {
    this.gameId = gameId;
    this.game = {
      id: gameId,
      ...(gameTitle !== undefined && { title: gameTitle }),
      ...(gameVersion !== undefined && { version: gameVersion }),
    };
    this.version = version;
    this.parseData = parse;
    this.describe = describe;
    this.persister = persister;
    this.slots =
      typeof slots === "number" ? Array.from({ length: slots }, (_, i) => String(i + 1)) : slots;
    this.autosaveSlots = Array.from({ length: Math.max(0, Math.floor(autosaves)) }, (_, i) =>
      i ? `auto-${i + 1}` : "auto",
    );
    this.namespace = namespace;
  }

  /** The storage key of a slot's save. */
  key(slot: string) {
    return `${this.namespace}:${this.gameId}:save:${slot}`;
  }
  /** The storage key of the index: what menus list for every slot. */
  get indexKey() {
    return `${this.namespace}:${this.gameId}:saves`;
  }
  /** A key for other per-game data, such as settings. */
  dataKey(name: string) {
    return `${this.namespace}:${this.gameId}:${name}`;
  }
  kindOf(slot: string): "auto" | "manual" | null {
    return this.autosaveSlots.includes(slot) ? "auto" : this.slots.includes(slot) ? "manual" : null;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  /** Changes whenever a slot is written or deleted. */
  getVersion = () => this.revision;
  private changed() {
    this.revision++;
    this.listeners.forEach((listener) => listener());
  }
  /** Runs one operation at a time, in order. */
  private exclusive<R>(run: () => Promise<R>): Promise<R> {
    const next = this.queue.then(run);
    this.queue = next.catch(() => {});
    return next;
  }

  // Reading ---------------------------------------------------------------------------------------

  /**
   * Every slot, as menus list it: the autosaves newest first (an empty `"auto"` when there are
   * none yet), then each manual slot in order, empty ones included.
   */
  list(): Promise<SaveSlot<M>[]> {
    return this.exclusive(async () => {
      const index = await this.readIndex().catch(() => emptyIndex<M>());
      const autosaves = this.autosaveSlots
        .filter((slot) => index.slots[slot])
        .sort((a, b) => compareRecords(index.slots[b], index.slots[a]))
        .map((slot) => ({
          slot,
          kind: "auto" as const,
          entry: this.entry(slot, index.slots[slot]),
        }));
      const manual = this.slots.map((slot) => ({
        slot,
        kind: "manual" as const,
        entry: index.slots[slot] ? this.entry(slot, index.slots[slot]) : null,
      }));
      const empty = this.autosaveSlots.length
        ? [{ slot: this.autosaveSlots[0], kind: "auto" as const, entry: null }]
        : [];
      return [...(autosaves.length ? autosaves : empty), ...manual];
    });
  }

  /** The most recent save of any kind, for a "Continue" button, or null when there's none. */
  latest(): Promise<SaveEntry<M> | null> {
    return this.exclusive(async () => {
      const index = await this.readIndex().catch(() => emptyIndex<M>());
      let latest: string | null = null;
      for (const slot of [...this.autosaveSlots, ...this.slots])
        if (
          index.slots[slot] &&
          (!latest || compareRecords(index.slots[slot], index.slots[latest]) > 0)
        )
          latest = slot;
      return latest ? this.entry(latest, index.slots[latest]) : null;
    });
  }

  /** Reads a slot's save and checks it (`openSaveFile`): `empty` if there's none. */
  load(slot: string): Promise<SaveResult<LoadedSave<T, M>>> {
    return this.exclusive(async () => {
      let text: string | null;
      try {
        text = await this.persister.get(this.key(slot));
      } catch (error) {
        return fail(storageError(error));
      }
      if (!text) return fail(new SaveError("empty"));
      const opened = this.open(text);
      if (!opened.ok) return opened;
      const { envelope, data } = opened.value;
      return ok({
        entry: {
          slot,
          kind: this.kindOf(slot) ?? "manual",
          savedAt: envelope.savedAt,
          version: envelope.version,
          ...(envelope.label !== undefined && { label: envelope.label }),
          meta: envelope.meta,
        },
        data,
      });
    });
  }

  /** Checks a save file's text or JSON, as `openSaveFile` does for this game. Never throws. */
  open(input: unknown): SaveResult<OpenedSaveFile<T, M>> {
    return openSaveFile<T, M>(input, {
      gameId: this.gameId,
      version: this.version,
      parse: this.parseData,
    });
  }

  // Writing ---------------------------------------------------------------------------------------

  /** Wraps save data as a save file of this game, saved now (or at `savedAt`). */
  wrap(data: T, options: { label?: string; savedAt?: string } = {}): SaveEnvelope<T, M> {
    return {
      format: SAVE_FILE_FORMAT,
      formatVersion: SAVE_FILE_VERSION,
      game: this.game,
      version: this.version,
      savedAt: options.savedAt ?? new Date().toISOString(),
      ...(options.label !== undefined && { label: options.label }),
      meta: this.describe(data),
      data,
    };
  }

  /**
   * Saves into a manual slot, replacing what's there (a menu asks first). `savedAt` keeps the time
   * of a save made elsewhere, such as one moved over from older storage.
   */
  save(
    slot: string,
    data: T,
    options: { label?: string; savedAt?: string } = {},
  ): Promise<SaveResult<SaveEntry<M>>> {
    if (this.kindOf(slot) !== "manual")
      return Promise.resolve(fail(new SaveError("slot", `There's no save slot "${slot}".`)));
    let envelope: SaveEnvelope<T, M>;
    try {
      envelope = this.wrap(data, options);
    } catch (error) {
      return Promise.resolve(fail(new SaveError("malformed", undefined, { cause: error })));
    }
    return this.exclusive(() => this.put(slot, envelope));
  }

  /** Autosaves into the autosave rotation, replacing the oldest. Never touches manual slots. */
  autosave(data: T): Promise<SaveResult<SaveEntry<M>>> {
    if (!this.autosaveSlots.length)
      return Promise.resolve(fail(new SaveError("slot", "Autosaves are off.")));
    let envelope: SaveEnvelope<T, M>;
    try {
      envelope = this.wrap(data);
    } catch (error) {
      return Promise.resolve(fail(new SaveError("malformed", undefined, { cause: error })));
    }
    return this.exclusive(async () => {
      let index: SaveIndex<M>;
      try {
        index = await this.readIndex();
      } catch (error) {
        return fail(storageError(error));
      }
      const slot =
        this.autosaveSlots.find((candidate) => !index.slots[candidate]) ??
        [...this.autosaveSlots].sort((a, b) => compareRecords(index.slots[a], index.slots[b]))[0];
      return this.put(slot, envelope, index);
    });
  }

  /**
   * Imports a save file (its text or JSON) into a manual slot, once it checks out
   * (`openSaveFile`). It keeps the time it was saved and its name.
   */
  import(slot: string, input: unknown): Promise<SaveResult<SaveEntry<M>>> {
    if (this.kindOf(slot) !== "manual")
      return Promise.resolve(fail(new SaveError("slot", `There's no save slot "${slot}".`)));
    const opened = this.open(input);
    if (!opened.ok) return Promise.resolve(fail(opened.error));
    const { envelope, data } = opened.value;
    let meta: M;
    try {
      meta = this.describe(data);
    } catch (error) {
      return Promise.resolve(fail(new SaveError("malformed", undefined, { cause: error })));
    }
    return this.exclusive(() => this.put(slot, { ...envelope, meta }));
  }

  /** Empties a slot. */
  delete(slot: string): Promise<SaveResult<void>> {
    return this.exclusive(async () => {
      try {
        const index = await this.readIndex();
        const slots = { ...index.slots };
        delete slots[slot];
        await this.persister.remove(this.key(slot));
        await this.persister.set(this.indexKey, JSON.stringify({ ...index, slots }));
      } catch (error) {
        return fail(storageError(error));
      }
      this.changed();
      return ok(undefined);
    });
  }

  /** A slot's save as a file to download (`downloadSaveFile`), exactly as it's stored. */
  exportSlot(slot: string): Promise<SaveResult<SaveFileExport>> {
    return this.exclusive(async () => {
      let text: string | null;
      try {
        text = await this.persister.get(this.key(slot));
      } catch (error) {
        return fail(storageError(error));
      }
      if (!text) return fail(new SaveError("empty"));
      try {
        const envelope = JSON.parse(text) as SaveEnvelope;
        if (envelope?.format !== SAVE_FILE_FORMAT) return fail(new SaveError("malformed"));
        return ok(exportSaveFile(envelope));
      } catch (error) {
        return fail(new SaveError("malformed", undefined, { cause: error }));
      }
    });
  }

  /** Save data as a file to download, without storing it: the game as it is now, say. */
  exportData(data: T, options: { label?: string } = {}): SaveFileExport {
    return exportSaveFile(this.wrap(data, options));
  }

  // Internals ---------------------------------------------------------------------------------------

  private entry(slot: string, record: IndexRecord<M>): SaveEntry<M> {
    return {
      slot,
      kind: this.kindOf(slot) ?? "manual",
      savedAt: record.savedAt,
      version: record.version,
      ...(record.label !== undefined && { label: record.label }),
      meta: record.meta,
    };
  }

  /** Writes a slot and then the index; if the index can't be written, the slot goes back. */
  private async put(
    slot: string,
    envelope: SaveEnvelope<unknown, M>,
    known?: SaveIndex<M>,
  ): Promise<SaveResult<SaveEntry<M>>> {
    const key = this.key(slot);
    let index: SaveIndex<M>;
    let previous: string | null;
    let text: string;
    try {
      index = known ?? (await this.readIndex());
      previous = await this.persister.get(key);
      text = JSON.stringify(envelope);
    } catch (error) {
      return fail(storageError(error));
    }
    const record: IndexRecord<M> = {
      savedAt: envelope.savedAt,
      version: envelope.version,
      ...(envelope.label !== undefined && { label: envelope.label }),
      meta: envelope.meta,
      seq: index.seq + 1,
    };
    const next: SaveIndex<M> = {
      ...index,
      seq: record.seq,
      slots: { ...index.slots, [slot]: record },
    };
    try {
      await this.persister.set(key, text);
    } catch (error) {
      return fail(storageError(error));
    }
    try {
      await this.persister.set(this.indexKey, JSON.stringify(next));
    } catch (error) {
      try {
        if (previous === null) await this.persister.remove(key);
        else await this.persister.set(key, previous);
      } catch {
        // Nothing more to do: the index still lists what was there.
      }
      return fail(storageError(error));
    }
    this.changed();
    return ok(this.entry(slot, record));
  }

  /**
   * The index, or one rebuilt from the slots' saves when it's missing or damaged. Throws when
   * storage can't be read.
   */
  private async readIndex(): Promise<SaveIndex<M>> {
    const text = await this.persister.get(this.indexKey);
    if (text)
      try {
        const index = JSON.parse(text) as SaveIndex<M>;
        if (index?.version === 1 && isRecord(index.slots) && typeof index.seq === "number")
          return index;
      } catch {
        // Rebuilt below.
      }
    const index = emptyIndex<M>();
    const found: [string, Omit<IndexRecord<M>, "seq">][] = [];
    for (const slot of [...this.autosaveSlots, ...this.slots]) {
      const saved = await this.persister.get(this.key(slot));
      if (!saved) continue;
      try {
        const envelope = JSON.parse(saved) as SaveEnvelope<unknown, M>;
        if (envelope?.format !== SAVE_FILE_FORMAT || envelope.game?.id !== this.gameId) continue;
        found.push([
          slot,
          {
            savedAt: String(envelope.savedAt),
            version: Number(envelope.version),
            ...(envelope.label !== undefined && { label: envelope.label }),
            meta: envelope.meta,
          },
        ]);
      } catch {
        // A damaged save isn't listed; saving over it replaces it.
      }
    }
    found.sort(([, a], [, b]) => a.savedAt.localeCompare(b.savedAt));
    for (const [slot, record] of found) index.slots[slot] = { ...record, seq: ++index.seq };
    if (found.length)
      await Promise.resolve(this.persister.set(this.indexKey, JSON.stringify(index))).catch(
        () => {},
      );
    return index;
  }
}

const emptyIndex = <M>(): SaveIndex<M> => ({ version: 1, seq: 0, slots: {} });

/** Orders index records oldest first: by time saved, then by write order. */
const compareRecords = <M>(a: IndexRecord<M>, b: IndexRecord<M>) =>
  a.savedAt.localeCompare(b.savedAt) || a.seq - b.seq;
