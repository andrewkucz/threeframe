import type { Story } from "@threeframe/ink";
import type { StateValue, VariableDefinition } from "./manifest";

/**
 * The state variables scenes read and write, wherever the game keeps them: a manifest's flat
 * variables, or a projection of the game's own structured state (see `projectVariables`). Ink
 * scripts see each one as a global variable.
 */
export interface VariableStore {
  /** Every variable with its current value. Raw Ink scripts get these declared automatically. */
  values(): Readonly<Record<string, StateValue>>;
  /** Throws for unknown names. */
  get(name: string): StateValue;
  /** Sets a value; the store may coerce or clamp it. Throws for unknown names or invalid values. */
  set(name: string, value: StateValue): void;
  /** Called after a value changes. */
  subscribe(listener: (name: string, value: StateValue, previous: StateValue) => void): () => void;
}

/** Converts a value to a variable's type. Throws when a number isn't one. */
export function coerceVariable(
  type: VariableDefinition["type"],
  value: StateValue,
  name: string,
): StateValue {
  if (type === "number") {
    const number = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(number)) throw new Error(`${name} must be a number.`);
    return number;
  }
  if (type === "boolean")
    return typeof value === "boolean" ? value : value === "true" || value === 1;
  return String(value);
}

/** A value coerced to its definition's type and clamped into its range. */
export function normalizeVariable(
  definition: Pick<VariableDefinition, "type" | "min" | "max">,
  value: StateValue,
  name: string,
): StateValue {
  let next = coerceVariable(definition.type, value, name);
  if (typeof next === "number") {
    if (definition.min !== undefined) next = Math.max(definition.min, next);
    if (definition.max !== undefined) next = Math.min(definition.max, next);
  }
  return next;
}

/** Default values by name. */
export const variableDefaults = (definitions: Readonly<Record<string, VariableDefinition>>) =>
  Object.fromEntries(
    Object.entries(definitions).map(([name, definition]) => [name, definition.default]),
  ) as Record<string, StateValue>;

/** A store for flat, declared variables (type, default and range), kept in memory. */
export function createVariableStore(
  definitions: Readonly<Record<string, VariableDefinition>>,
  initial: Readonly<Record<string, StateValue>> = {},
): VariableStore & { reset(values?: Readonly<Record<string, StateValue>>): void } {
  let values: Record<string, StateValue> = {};
  const listeners = new Set<(name: string, value: StateValue, previous: StateValue) => void>();
  const definition = (name: string) => {
    const found = definitions[name];
    if (!found) throw new Error(`Unknown variable: ${name}`);
    return found;
  };
  const store = {
    values: () => values,
    get: (name: string) => {
      definition(name);
      return values[name];
    },
    set(name: string, value: StateValue) {
      const next = normalizeVariable(definition(name), value, name);
      const previous = values[name];
      if (previous === next) return;
      values = { ...values, [name]: next };
      listeners.forEach((listener) => listener(name, next, previous));
    },
    subscribe(listener: (name: string, value: StateValue, previous: StateValue) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Back to the defaults, then `values` over them, without notifying. */
    reset(next: Readonly<Record<string, StateValue>> = {}) {
      values = { ...variableDefaults(definitions) };
      for (const [name, value] of Object.entries(next))
        if (name in definitions) values[name] = normalizeVariable(definitions[name], value, name);
    },
  };
  store.reset(initial);
  return store;
}

/** How one projected variable reads and writes the game's state. */
export interface VariableProjection<S> {
  type: VariableDefinition["type"];
  get(state: S): StateValue;
  /** Returns the next state. Omit for read-only variables (setting one throws). */
  set?(state: S, value: StateValue): S;
  min?: number;
  max?: number;
}

/** Where `projectVariables` reads and writes the game's state. */
export interface StateSource<S> {
  get(): S;
  set(next: S): void;
  subscribe(listener: () => void): () => void;
}

/**
 * Flat variables over structured game state, for scenes and Ink: each variable reads a value from
 * the state and writes it back, e.g. `lily_bond` ↔ `state.people.lily.bond`. The state stays the
 * source of truth; variables are coerced and clamped like declared ones.
 */
export function projectVariables<S>(
  source: StateSource<S>,
  projections: Readonly<Record<string, VariableProjection<S>>>,
): VariableStore {
  const read = (state: S) =>
    Object.fromEntries(
      Object.entries(projections).map(([name, projection]) => [name, projection.get(state)]),
    ) as Record<string, StateValue>;
  let state = source.get();
  let values = read(state);
  const listeners = new Set<(name: string, value: StateValue, previous: StateValue) => void>();
  const refresh = () => {
    const next = source.get();
    if (next === state) return;
    state = next;
    const previous = values;
    values = read(state);
    for (const name of Object.keys(values))
      if (values[name] !== previous[name])
        listeners.forEach((listener) => listener(name, values[name], previous[name]));
  };
  const projection = (name: string) => {
    const found = projections[name];
    if (!found) throw new Error(`Unknown variable: ${name}`);
    return found;
  };
  return {
    values: () => {
      refresh();
      return values;
    },
    get: (name) => {
      projection(name);
      refresh();
      return values[name];
    },
    set(name, value) {
      const found = projection(name);
      if (!found.set) throw new Error(`${name} is read-only.`);
      const next = normalizeVariable(found, value, name);
      refresh();
      if (values[name] === next) return;
      source.set(found.set(source.get(), next));
      refresh();
    },
    subscribe(listener) {
      listeners.add(listener);
      const off = source.subscribe(refresh);
      return () => {
        listeners.delete(listener);
        off();
      };
    },
  };
}

/**
 * Keeps an Ink story's global variables and a store in sync, both ways: the store's values go into
 * Ink now, Ink assignments go into the store (which may clamp them; the clamped value is written
 * back), and store changes reach Ink. Only variables the story declares are synced. Returns a
 * function that stops syncing.
 */
export function bindVariables(
  story: Story,
  store: VariableStore,
  options: { onError?: (message: string, error: unknown) => void } = {},
): () => void {
  const state = story.variablesState;
  let syncing = false;
  const write = (name: string, value: StateValue) => {
    if (!state.GlobalVariableExistsWithName(name) || state.$(name) === value) return;
    syncing = true;
    try {
      state.$(name, value);
    } finally {
      syncing = false;
    }
  };
  const offs: (() => void)[] = [];
  for (const [name, value] of Object.entries(store.values())) {
    if (!state.GlobalVariableExistsWithName(name)) continue;
    write(name, value);
    const observer = (_: string, value: unknown) => {
      if (syncing) return;
      try {
        store.set(name, value as StateValue);
      } catch (error) {
        options.onError?.(`Ink set ${name} to an invalid value.`, error);
      }
      // The store may have clamped or refused the value; Ink follows the store.
      write(name, store.get(name));
    };
    story.ObserveVariable(name, observer);
    offs.push(() => story.RemoveVariableObserver(observer, name));
  }
  offs.push(store.subscribe((name, value) => write(name, value)));
  return () => offs.forEach((off) => off());
}
