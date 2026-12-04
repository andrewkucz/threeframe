/** A point in game time: a day (0 is the first day) and a slot within it (an index into `slots`). */
export interface CalendarTime {
  day: number;
  slot: number;
}

/** Something on the calendar: an appointment, a deadline, a delivery. */
export interface CalendarEntry<T = unknown> {
  /** Unique within the calendar; scheduling an existing id replaces that entry. */
  id: string;
  day: number;
  /** The slot it takes; omitted for something that lasts the whole day. */
  slot?: number;
  /** Whatever the game needs to know about it (JSON, so it saves). */
  data: T;
}

/** The serializable part of a calendar: keep it in your game state and save it with the game. */
export interface CalendarState<T = unknown> {
  now: CalendarTime;
  /** Sorted by time; whole-day entries come before the day's slots. */
  entries: readonly CalendarEntry<T>[];
}

export interface CalendarSpec {
  /** A day's time slots in order, e.g. `["morning", "afternoon", "evening", "night"]`. */
  slots: readonly string[];
  /** Day names in order; their count is the length of a week. Defaults to Monday–Sunday. */
  weekdays?: readonly string[];
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/**
 * Game time in days and named slots, with weeks, and entries scheduled on it. Headless and pure:
 * every method takes a `CalendarState` and returns a new one, so the state can live wherever the
 * game keeps its state.
 *
 * ```ts
 * const calendar = new Calendar({ slots: ["morning", "afternoon", "evening"] });
 * let state = calendar.create();
 * state = calendar.schedule(state, { id: "date", day: 2, slot: 2, data: { with: "ada" } });
 * const { state: next, passed } = calendar.advance(state, 3); // passed: entries reached on the way
 * ```
 */
export class Calendar {
  readonly slots: readonly string[];
  readonly weekdays: readonly string[];

  constructor(spec: CalendarSpec) {
    if (!spec.slots.length) throw new Error("A calendar needs at least one slot.");
    this.slots = spec.slots;
    this.weekdays = spec.weekdays?.length ? spec.weekdays : WEEKDAYS;
  }

  /** Days in a week. */
  get weekLength() {
    return this.weekdays.length;
  }

  create<T = unknown>(now: CalendarTime = { day: 0, slot: 0 }): CalendarState<T> {
    return { now: this.normalize(now), entries: [] };
  }

  // Time ------------------------------------------------------------------------------------------

  /** A slot's index by name. Throws for unknown names. */
  slotIndex(name: string) {
    const index = this.slots.indexOf(name);
    if (index < 0) throw new Error(`Unknown slot: ${name}`);
    return index;
  }
  slotName(slot: number) {
    return this.slots[slot];
  }
  /** 0 for the first week. */
  week(day: number) {
    return Math.floor(day / this.weekLength);
  }
  /** Index of the day within its week: 0 is the first weekday. */
  dayOfWeek(day: number) {
    return ((day % this.weekLength) + this.weekLength) % this.weekLength;
  }
  weekday(day: number) {
    return this.weekdays[this.dayOfWeek(day)];
  }
  /** The first day of a week. */
  weekStart(week: number) {
    return week * this.weekLength;
  }
  /** A day by week and weekday (index or name). */
  dayOf(week: number, weekday: number | string) {
    const index = typeof weekday === "number" ? weekday : this.weekdays.indexOf(weekday);
    if (index < 0 || index >= this.weekLength) throw new Error(`Unknown weekday: ${weekday}`);
    return this.weekStart(week) + index;
  }
  /** Slots since day 0, slot 0. */
  ordinal(time: CalendarTime) {
    return time.day * this.slots.length + time.slot;
  }
  fromOrdinal(ordinal: number): CalendarTime {
    return { day: Math.floor(ordinal / this.slots.length), slot: ordinal % this.slots.length };
  }
  /** Negative when `a` is earlier, 0 when equal, positive when later. */
  compare(a: CalendarTime, b: CalendarTime) {
    return this.ordinal(a) - this.ordinal(b);
  }
  /** A time `slots` slots later (or earlier, when negative). */
  add(time: CalendarTime, slots: number) {
    return this.fromOrdinal(this.ordinal(time) + slots);
  }
  /** Carries out-of-range slots into days, e.g. `{ day: 0, slot: 5 }` with 4 slots → day 1, slot 1. */
  normalize(time: CalendarTime): CalendarTime {
    return this.fromOrdinal(this.ordinal(time));
  }

  // Moving time -----------------------------------------------------------------------------------

  /**
   * Moves time on by `slots`, reporting the entries reached on the way: those whose slot was
   * entered (not the one it started in), and whole-day entries of each day entered.
   */
  advance<T>(state: CalendarState<T>, slots = 1) {
    return this.advanceTo(state, this.add(state.now, slots));
  }

  /** Moves time on to `time` (never backwards), reporting the entries reached on the way. */
  advanceTo<T>(state: CalendarState<T>, time: CalendarTime) {
    const target = this.normalize(time);
    if (this.compare(target, state.now) <= 0) return { state, passed: [] as CalendarEntry<T>[] };
    const from = state.now;
    const passed = state.entries.filter((entry) =>
      entry.slot === undefined
        ? entry.day > from.day && entry.day <= target.day
        : this.compare({ day: entry.day, slot: entry.slot }, from) > 0 &&
          this.compare({ day: entry.day, slot: entry.slot }, target) <= 0,
    );
    return { state: { ...state, now: target }, passed };
  }

  /** Moves to the first slot of the next day. */
  nextDay<T>(state: CalendarState<T>) {
    return this.advanceTo(state, { day: state.now.day + 1, slot: 0 });
  }

  // Entries ---------------------------------------------------------------------------------------

  /** Adds an entry, replacing any with the same id. */
  schedule<T>(state: CalendarState<T>, entry: CalendarEntry<T>): CalendarState<T> {
    if (entry.slot !== undefined && (entry.slot < 0 || entry.slot >= this.slots.length))
      throw new Error(`Slot ${entry.slot} is out of range.`);
    const entries = [...state.entries.filter((existing) => existing.id !== entry.id), entry];
    const key = (value: CalendarEntry<T>) =>
      value.day * (this.slots.length + 1) + (value.slot === undefined ? 0 : value.slot + 1);
    entries.sort((a, b) => key(a) - key(b));
    return { ...state, entries };
  }

  /** Removes an entry by id. */
  cancel<T>(state: CalendarState<T>, id: string): CalendarState<T> {
    return state.entries.some((entry) => entry.id === id)
      ? { ...state, entries: state.entries.filter((entry) => entry.id !== id) }
      : state;
  }

  /** Removes entries that are over: before today, or in an earlier slot today. */
  prune<T>(state: CalendarState<T>): CalendarState<T> {
    const entries = state.entries.filter((entry) =>
      entry.slot === undefined
        ? entry.day >= state.now.day
        : this.compare({ day: entry.day, slot: entry.slot }, state.now) >= 0,
    );
    return entries.length === state.entries.length ? state : { ...state, entries };
  }

  get<T>(state: CalendarState<T>, id: string) {
    return state.entries.find((entry) => entry.id === id);
  }

  /** Entries in a slot (plus that day's whole-day entries, unless `slotOnly`). */
  at<T>(state: CalendarState<T>, time: CalendarTime, options: { slotOnly?: boolean } = {}) {
    return state.entries.filter(
      (entry) =>
        entry.day === time.day &&
        (entry.slot === time.slot || (entry.slot === undefined && !options.slotOnly)),
    );
  }

  /** Entries on a day, whole-day ones first. */
  on<T>(state: CalendarState<T>, day: number) {
    return state.entries.filter((entry) => entry.day === day);
  }

  /** Entries from `from` (default now) through the end of `days` days (default the rest of the week). */
  upcoming<T>(state: CalendarState<T>, options: { from?: CalendarTime; days?: number } = {}) {
    const from = options.from ?? state.now;
    const last =
      options.days !== undefined
        ? from.day + options.days - 1
        : this.weekStart(this.week(from.day)) + this.weekLength - 1;
    return state.entries.filter(
      (entry) =>
        entry.day <= last &&
        (entry.slot === undefined
          ? entry.day >= from.day
          : this.compare({ day: entry.day, slot: entry.slot }, from) >= 0),
    );
  }

  /** The first free slot (with no entry, and no whole-day entry that day) at or after `from`. */
  nextFree<T>(
    state: CalendarState<T>,
    options: { from?: CalendarTime; slot?: number; limit?: number } = {},
  ): CalendarTime | null {
    let time = options.from ?? state.now;
    for (let i = 0; i < (options.limit ?? 1000); i++, time = this.add(time, 1)) {
      if (options.slot !== undefined && time.slot !== options.slot) continue;
      if (!this.at(state, time).length) return time;
    }
    return null;
  }
}
