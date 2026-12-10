import type { Story } from "inkjs";
import { fingerprint } from "./fingerprint";

/** Options for restoring a save. */
export interface InkRestoreOptions {
  /**
   * Restore a save made with an earlier version of the story, keeping what still fits: variables
   * the story still has (of the same type), visit counts and turn indices for content it still has,
   * and every flow whose place in the story can still be found. A flow whose place is gone ends
   * where it was, keeping its displayed line and transcript. Without it, a save from another
   * version of the story is refused.
   */
  lenient?: boolean;
}

/** What a restore kept and dropped. All empty for a save of the same story. */
export interface InkRestoreReport {
  /** The save came from this exact story, so everything came back as saved. */
  exact: boolean;
  /** Global variables back at the story's own value: gone from the story, or now another type. */
  variables: string[];
  /** Visit counts and turn indices dropped, by path, for content the story no longer has. */
  visits: string[];
  /** Flows whose place in the story is gone, by name: each ends where it was. */
  ended: string[];
  /** Flows whose place moved with an edit around it, and was found again. */
  moved: string[];
  /** One line per kind of change, for a development warning. Empty for an exact restore. */
  warnings: string[];
}

export const exactRestore = (): InkRestoreReport => ({
  exact: true,
  variables: [],
  visits: [],
  ended: [],
  moved: [],
  warnings: [],
});

// Ink's runtime content, as far as this module reads it -------------------------------------------

interface InkContainer {
  content: unknown[];
  namedContent: Map<string, unknown>;
  parent: unknown;
}
interface InkPath {
  componentsString: string;
}

const isContainer = (value: unknown): value is InkContainer =>
  typeof value === "object" &&
  value !== null &&
  Array.isArray((value as InkContainer).content) &&
  (value as InkContainer).namedContent instanceof Map;

/** The content at an absolute path of the story (`knot.stitch`, `knot.0.c-1`), or null. */
function contentAt(story: Story, path: string): unknown {
  let current: unknown = story.mainContentContainer;
  if (!path) return current;
  if (path.startsWith(".")) return null;
  for (const part of path.split(".")) {
    if (!isContainer(current)) return null;
    current =
      part === "^"
        ? current.parent
        : /^\d+$/.test(part)
          ? current.content[Number(part)]
          : current.namedContent.get(part);
    if (current === undefined || current === null) return null;
  }
  return current;
}

/** Whether the story has a knot, stitch or other container at a path such as `knot.stitch`. */
export function hasInkPath(story: Story, path: string): boolean {
  return isContainer(contentAt(story, path));
}

/** Whether a path to a piece of content (`knot.0.12`) or a container still resolves. */
const resolves = (story: Story, path: string) => contentAt(story, path) !== null;

/** A path without its index components, so content moving within a container keeps its key. */
const named = (path: InkPath | null | undefined) =>
  path
    ? path.componentsString
        .split(".")
        .filter((part) => !/^\d+$/.test(part))
        .join(".")
    : "";

/**
 * A key for a piece of content that stays the same across compilations of an unchanged passage,
 * and doesn't depend on where in its container the content sits.
 */
function contentKey(item: unknown): string {
  if (isContainer(item)) return `[${item.content.map(contentKey).join("\u0001")}]`;
  const object = item as Record<string, any>;
  try {
    // Diverts: their target, by name.
    if (typeof object?.pushesToStack === "boolean") {
      const target = object.isExternal ? object.targetPathString : named(object.targetPath);
      const kind = `${object.isConditional ? "?" : ""}${object.pushesToStack ? object.stackPushType : ""}`;
      return `->${kind} ${object.variableDivertName ?? target}`;
    }
    // Choice points.
    if ("pathOnChoice" in object) return `*${object.flags ?? ""}${named(object.pathOnChoice)}`;
    // Variable references and read counts.
    if ("pathForCount" in object)
      return object.name != null ? `var(${object.name})` : `count(${named(object.pathForCount)})`;
    // Divert targets as values.
    if (object?.valueType === 4) return `->v${named(object.value)}`;
    return String(item);
  } catch {
    return "?";
  }
}

const hashKeys = (keys: readonly string[]) => fingerprint(keys.join("\u0002"));

/** A pointer's anchor: what comes before it and after it in its container. */
function anchorOf(keys: readonly string[], index: number) {
  return `${hashKeys(keys.slice(0, index))}.${hashKeys(keys.slice(index))}`;
}

// Ink's save JSON ---------------------------------------------------------------------------------

type Json = Record<string, any>;
interface SavedElement {
  cPath?: string;
  idx?: number;
  temp?: Json;
}
interface SavedThread {
  callstack: SavedElement[];
  previousContentObject?: string;
}

/** Parses Ink's save JSON, keeping floats such as `2.0` floats when it's written back. */
function parseInkJson(text: string): Json {
  type Reviver = (key: string, value: unknown, context?: { source?: string }) => unknown;
  const parse = JSON.parse as (text: string, reviver: Reviver) => unknown;
  const native = parse("0", (_key, _value, context) => context != null) === true;
  if (native)
    return parse(text, (_key, value, context) =>
      typeof value === "number" && Number.isInteger(value) && context?.source?.endsWith(".0")
        ? `${context.source}f`
        : value,
    ) as Json;
  // As inkjs does where the reviver gets no source text.
  return JSON.parse(text.replace(/(,\s*)([0-9]+\.[0]+)([,]*)/g, '$1"$2f"$3')) as Json;
}

const threadsOf = (flow: Json): SavedThread[] => [
  ...((flow?.callstack?.threads as SavedThread[] | undefined) ?? []),
  ...Object.values((flow?.choiceThreads as Record<string, SavedThread> | undefined) ?? {}),
];

/**
 * Anchors for every story position in an Ink save (each callstack element of each flow), so a
 * lenient restore into an edited story can tell whether a position still points at the same
 * content, and find it again if the content around it moved.
 */
export function inkStateAnchors(story: Story, json: string): Record<string, string> {
  const anchors: Record<string, string> = {};
  const keys = new Map<string, string[] | null>();
  let state: Json;
  try {
    state = JSON.parse(json) as Json;
  } catch {
    return anchors;
  }
  for (const flow of Object.values((state.flows as Json | undefined) ?? {}))
    for (const thread of threadsOf(flow as Json))
      for (const element of thread.callstack ?? []) {
        const { cPath, idx } = element;
        if (typeof cPath !== "string" || typeof idx !== "number") continue;
        const key = `${cPath}@${idx}`;
        if (key in anchors) continue;
        if (!keys.has(cPath)) {
          const container = contentAt(story, cPath);
          keys.set(cPath, isContainer(container) ? container.content.map(contentKey) : null);
        }
        const content = keys.get(cPath);
        if (content) anchors[key] = anchorOf(content, idx);
      }
  return anchors;
}

/** Ink's value types, as `Value.valueType` numbers them. */
const INT = 0;
const FLOAT = 1;
const LIST = 2;
const DIVERT_TARGET = 4;

/** The value type of a saved variable's JSON token. */
function tokenType(token: unknown): number | null {
  if (typeof token === "boolean") return -1;
  if (typeof token === "number") return Number.isInteger(token) ? INT : FLOAT;
  if (typeof token === "string")
    return /^[0-9]+.[0-9]+f$/.test(token) ? FLOAT : token.startsWith("^") ? 3 : null;
  if (typeof token !== "object" || token === null) return null;
  if ("list" in token) return LIST;
  if ("^->" in token) return DIVERT_TARGET;
  if ("^var" in token) return 5;
  return null;
}

const ENDED_FLOW = () => ({
  callstack: {
    threads: [{ callstack: [{ exp: false, type: 0 }], threadIndex: 0 }],
    threadCounter: 0,
  },
  outputStream: [],
  currentChoices: [],
});

const summary = (items: readonly string[], limit = 6) =>
  items.length > limit
    ? `${items.slice(0, limit).join(", ")} and ${items.length - limit} more`
    : items.join(", ");

/**
 * Fits an Ink save from an earlier version of a story to the story as it is now (see
 * `InkRestoreOptions.lenient`). Returns the save JSON to load, and what was dropped. `anchors` are
 * the save's `inkStateAnchors`; without them, positions are kept wherever their path resolves.
 */
export function migrateInkState(
  story: Story,
  json: string,
  anchors?: Readonly<Record<string, string>>,
): { json: string; report: InkRestoreReport } {
  const state = parseInkJson(json);
  const report: InkRestoreReport = { ...exactRestore(), exact: false };
  const lists = story.listDefinitions;
  const hasListItem = (name: string) => {
    const [list, item] = name.split(".");
    const definition = lists?.TryListGetDefinition(list, null);
    return !!definition?.exists && !!definition.result?.ContainsItemWithName(item);
  };

  // Variables: the ones the story still has, with a value of the same type.
  const variables = (state.variablesState ?? {}) as Json;
  for (const [name, token] of Object.entries(variables)) {
    const fallback = story.variablesState.TryGetDefaultVariableValue(name) as {
      valueType?: number;
    } | null;
    const type = tokenType(token);
    const expected = fallback?.valueType;
    const numbers = (type === INT || type === FLOAT) && (expected === INT || expected === FLOAT);
    if (expected === undefined || type === null || (type !== expected && !numbers)) {
      delete variables[name];
      report.variables.push(name);
      continue;
    }
    if (type === DIVERT_TARGET && !resolves(story, String((token as Json)["^->"]))) {
      delete variables[name];
      report.variables.push(name);
    } else if (type === LIST) {
      // Items of lists the story no longer has go; the rest stay.
      const value = token as { list: Json; origins?: string[] };
      const items = Object.keys(value.list);
      const kept = items.filter(hasListItem);
      if (kept.length < items.length) {
        value.list = Object.fromEntries(kept.map((item) => [item, value.list[item]]));
        if (value.origins)
          value.origins = value.origins.filter(
            (list) => lists?.TryListGetDefinition(list, null).exists,
          );
        report.variables.push(name);
      }
    }
  }

  // Visit counts and turn indices, for the content the story still has.
  for (const field of ["visitCounts", "turnIndices"]) {
    const counts = (state[field] ?? {}) as Json;
    for (const path of Object.keys(counts))
      if (!isContainer(contentAt(story, path))) {
        delete counts[path];
        if (!report.visits.includes(path)) report.visits.push(path);
      }
  }
  if (typeof state.currentDivertTarget === "string" && !resolves(story, state.currentDivertTarget))
    delete state.currentDivertTarget;
  const divertTargetsResolve = (tokens: unknown[]) =>
    tokens.every(
      (token) =>
        tokenType(token) !== DIVERT_TARGET || resolves(story, String((token as Json)["^->"])),
    );
  if (Array.isArray(state.evalStack) && !divertTargetsResolve(state.evalStack))
    state.evalStack = [];

  // Flows: each position found again, or the flow ends.
  const keys = new Map<string, string[]>();
  const keysOf = (path: string, container: InkContainer) => {
    let found = keys.get(path);
    if (!found) keys.set(path, (found = container.content.map(contentKey)));
    return found;
  };
  /** Finds a saved position in the story: its index now, or null if it's gone. */
  const locate = (
    element: SavedElement,
    loose: boolean,
  ): { index: number; moved: boolean } | null => {
    const { cPath, idx = 0 } = element;
    const container = typeof cPath === "string" ? contentAt(story, cPath) : null;
    if (!isContainer(container) || cPath === undefined) return null;
    const length = container.content.length;
    // A choice's thread is replaced by the choice's target once it's taken: only its container counts.
    if (loose) return { index: Math.min(idx, length), moved: false };
    const anchor = anchors?.[`${cPath}@${idx}`];
    if (!anchor) return idx <= length ? { index: idx, moved: false } : null;
    const [before, after] = anchor.split(".");
    const content = keysOf(cPath, container);
    // Everything up to it is as it was: it's in the same place.
    if (idx <= length && hashKeys(content.slice(0, idx)) === before)
      return { index: idx, moved: false };
    // Else whatever comes after it, wherever that is now.
    const matches: number[] = [];
    for (let index = 0; index <= length; index++)
      if (hashKeys(content.slice(index)) === after) matches.push(index);
    return matches.length === 1 ? { index: matches[0], moved: true } : null;
  };

  const flows = (state.flows ?? {}) as Record<string, Json>;
  for (const [name, flow] of Object.entries(flows)) {
    let lost = false;
    let moved = false;
    const main = (flow.callstack?.threads ?? []) as SavedThread[];
    const choices = Object.values((flow.choiceThreads ?? {}) as Record<string, SavedThread>);
    for (const [thread, choiceThread] of [
      ...main.map((thread) => [thread, false] as const),
      ...choices.map((thread) => [thread, true] as const),
    ]) {
      const elements = thread.callstack ?? [];
      elements.forEach((element, index) => {
        if (element.temp && !divertTargetsResolve(Object.values(element.temp))) lost = true;
        if (element.cPath === undefined) return;
        const found = locate(element, choiceThread && index === elements.length - 1);
        if (!found) lost = true;
        else if (found.index !== element.idx) {
          element.idx = found.index;
          moved ||= found.moved;
        }
      });
      if (moved || (thread.previousContentObject && !resolves(story, thread.previousContentObject)))
        delete thread.previousContentObject;
    }
    for (const choice of (flow.currentChoices ?? []) as Json[])
      if (
        typeof choice.targetPath !== "string" ||
        !isContainer(contentAt(story, choice.targetPath))
      )
        lost = true;
    const display = name === "DEFAULT_FLOW" ? "" : name;
    if (lost) {
      flows[name] = ENDED_FLOW();
      report.ended.push(display);
    } else if (moved) report.moved.push(display);
  }

  const label = (flow: string) => (flow ? `"${flow}"` : "the default flow");
  if (report.variables.length)
    report.warnings.push(
      `Variables reset, being gone from the story or another type now: ${summary(report.variables)}.`,
    );
  if (report.visits.length)
    report.warnings.push(
      `Visit counts dropped for content gone from the story: ${summary(report.visits)}.`,
    );
  if (report.ended.length)
    report.warnings.push(
      `Conversations ended, their place in the story being gone: ${summary(report.ended.map(label))}.`,
    );
  if (report.moved.length)
    report.warnings.push(
      `Conversations found again after an edit around them: ${summary(report.moved.map(label))}.`,
    );
  return { json: JSON.stringify(state), report };
}
