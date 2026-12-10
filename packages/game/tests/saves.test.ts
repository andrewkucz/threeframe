import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  SAVE_FILE_FORMAT,
  SaveError,
  SaveStore,
  isQuotaError,
  localStoragePersister,
  memoryPersister,
  openSaveFile,
  type Persister,
  type SaveResult,
} from "../src/saves";

/** A game's save data: version 2 has a `coins` count, version 1 called it `gold`. */
interface Data {
  coins: number;
  place: string;
}
const parse = (data: unknown, version: number): Data => {
  const value = data as Partial<Data> & { gold?: number };
  if (typeof value?.place !== "string") throw new Error("No place.");
  if (version < 2) return { coins: value.gold ?? 0, place: value.place };
  if (typeof value.coins !== "number") throw new SaveError("malformed", "No coins.");
  return { coins: value.coins, place: value.place };
};

function store(options: { persister?: Persister; autosaves?: number } = {}) {
  return new SaveStore<Data, { place: string; coins: number }>({
    gameId: "demo",
    gameTitle: "Demo",
    version: 2,
    parse,
    describe: (data) => ({ place: data.place, coins: data.coins }),
    persister: options.persister ?? memoryPersister(),
    slots: 3,
    autosaves: options.autosaves ?? 3,
  });
}

const value = <T>(result: SaveResult<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};
const failure = <T>(result: SaveResult<T>) => {
  expect(result.ok).toBe(false);
  return (result as { error: SaveError }).error;
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("SaveStore", () => {
  it("saves, lists, loads and deletes manual slots", async () => {
    const saves = store();
    expect((await saves.list()).map((slot) => [slot.slot, slot.kind, slot.entry])).toEqual([
      ["auto", "auto", null],
      ["1", "manual", null],
      ["2", "manual", null],
      ["3", "manual", null],
    ]);
    const entry = value(await saves.save("2", { coins: 5, place: "hall" }, { label: "Before" }));
    expect(entry).toMatchObject({
      slot: "2",
      kind: "manual",
      version: 2,
      label: "Before",
      meta: { place: "hall", coins: 5 },
    });
    const listed = await saves.list();
    expect(listed.find((slot) => slot.slot === "2")?.entry).toEqual(entry);
    expect(value(await saves.load("2"))).toEqual({ entry, data: { coins: 5, place: "hall" } });
    expect(failure(await saves.load("1")).code).toBe("empty");
    expect(failure(await saves.save("auto", { coins: 1, place: "x" })).code).toBe("slot");
    expect(failure(await saves.save("9", { coins: 1, place: "x" })).code).toBe("slot");

    value(await saves.delete("2"));
    expect(failure(await saves.load("2")).code).toBe("empty");
    expect((await saves.list()).every((slot) => !slot.entry)).toBe(true);
  });

  it("lists without reading saves, from an index it rebuilds when it's gone", async () => {
    const persister = memoryPersister();
    const saves = store({ persister });
    value(await saves.save("1", { coins: 1, place: "a" }));
    const get = vi.spyOn(persister, "get");
    await saves.list();
    expect(get.mock.calls.map(([key]) => key)).toEqual(["threeframe:demo:saves"]);
    persister.data.delete("threeframe:demo:saves");
    const rebuilt = await store({ persister }).list();
    expect(rebuilt.find((slot) => slot.slot === "1")?.entry?.meta).toEqual({
      place: "a",
      coins: 1,
    });
    expect(persister.data.has("threeframe:demo:saves")).toBe(true);
  });

  it("rotates autosaves through their own slots, never touching manual ones", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));
    const saves = store();
    value(await saves.save("1", { coins: 100, place: "manual" }));
    const slots: string[] = [];
    for (let i = 1; i <= 5; i++) {
      vi.setSystemTime(new Date(`2026-01-01T11:0${i}:00Z`));
      slots.push(value(await saves.autosave({ coins: i, place: "auto" })).slot);
    }
    expect(slots).toEqual(["auto", "auto-2", "auto-3", "auto", "auto-2"]);
    const listed = await saves.list();
    // Newest first: 5, 4, 3.
    expect(listed.map((slot) => [slot.slot, slot.entry?.meta.coins ?? null])).toEqual([
      ["auto-2", 5],
      ["auto", 4],
      ["auto-3", 3],
      ["1", 100],
      ["2", null],
      ["3", null],
    ]);
    expect(value(await saves.load("1")).data.coins).toBe(100);
    expect(failure(await store({ autosaves: 0 }).autosave({ coins: 1, place: "x" })).code).toBe(
      "slot",
    );
  });

  it("continues from the latest save of any kind, even within one millisecond", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));
    const saves = store();
    expect(await saves.latest()).toBeNull();
    value(await saves.autosave({ coins: 1, place: "a" }));
    value(await saves.save("3", { coins: 2, place: "b" }));
    expect((await saves.latest())?.slot).toBe("3");
    value(await saves.autosave({ coins: 3, place: "c" }));
    expect((await saves.latest())?.slot).toBe("auto-2");
    vi.setSystemTime(new Date("2026-01-01T09:00:00Z"));
    // A save with an earlier time isn't the latest, though it was written last.
    value(await saves.save("1", { coins: 4, place: "d" }));
    expect((await saves.latest())?.slot).toBe("auto-2");
  });

  it("reports full storage, and leaves the slot as it was", async () => {
    const persister = memoryPersister({}, { quota: 2000 });
    const saves = store({ persister });
    value(await saves.save("1", { coins: 1, place: "small" }));
    const big = { coins: 2, place: "x".repeat(3000) };
    const error = failure(await saves.save("1", big));
    expect(error).toBeInstanceOf(SaveError);
    expect(error.code).toBe("quota");
    expect(error.message).toMatch(/no room/);
    expect(value(await saves.load("1")).data.place).toBe("small");
    expect(failure(await saves.autosave(big)).code).toBe("quota");
    expect((await saves.list())[0].entry).toBeNull();

    // A full localStorage, too.
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("Full", "QuotaExceededError");
      },
      removeItem: () => {},
    };
    vi.stubGlobal("localStorage", full);
    expect(failure(await store({ persister: localStoragePersister() }).save("1", big)).code).toBe(
      "quota",
    );
    expect(isQuotaError(new Error("other"))).toBe(false);
  });

  it("reports storage that fails otherwise, without throwing", async () => {
    const broken: Persister = {
      get: () => {
        throw new Error("Blocked");
      },
      set: () => {},
      remove: () => {},
    };
    const saves = store({ persister: broken });
    expect(failure(await saves.load("1")).code).toBe("storage");
    expect(failure(await saves.save("1", { coins: 1, place: "a" })).code).toBe("storage");
    expect((await saves.list()).every((slot) => !slot.entry)).toBe(true);
  });
});

describe("Save files", () => {
  it("exports a slot and imports it into another store", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-31T14:15:00Z"));
    const saves = store();
    value(await saves.save("1", { coins: 7, place: "hall" }, { label: "Mine" }));
    const file = value(await saves.exportSlot("1"));
    expect(file.fileName).toBe("demo-2026-01-31-14-15.save.json");
    expect(JSON.parse(file.text)).toMatchObject({
      format: SAVE_FILE_FORMAT,
      formatVersion: 1,
      game: { id: "demo", title: "Demo" },
      version: 2,
      savedAt: "2026-01-31T14:15:00.000Z",
      label: "Mine",
      meta: { place: "hall", coins: 7 },
      data: { coins: 7, place: "hall" },
    });

    vi.setSystemTime(new Date("2026-02-01T00:00:00Z"));
    const other = store();
    const entry = value(await other.import("3", file.text));
    // It keeps when it was saved, and its name.
    expect(entry).toMatchObject({ slot: "3", savedAt: "2026-01-31T14:15:00.000Z", label: "Mine" });
    expect(value(await other.load("3")).data).toEqual({ coins: 7, place: "hall" });
    expect(failure(await other.import("auto", file.text)).code).toBe("slot");
    expect(failure(await other.exportSlot("2")).code).toBe("empty");
    // The game as it is now, without a slot.
    expect(JSON.parse(other.exportData({ coins: 1, place: "now" }).text).data.place).toBe("now");
  });

  it("refuses newer versions, other games and anything that isn't a save", () => {
    const saves = store();
    const file = saves.wrap({ coins: 1, place: "a" });
    expect(saves.open(file).ok).toBe(true);
    expect(failure(saves.open({ ...file, version: 3 }))).toMatchObject({
      code: "newer",
      message: "This save is from a newer version of the game.",
    });
    expect(failure(saves.open({ ...file, formatVersion: 2 })).code).toBe("newer");
    expect(failure(saves.open({ ...file, game: { id: "other", title: "Other" } }))).toMatchObject({
      code: "wrong-game",
      message: "This save is from a different game (Other).",
    });
    for (const input of [
      "not json",
      "{}",
      "null",
      JSON.stringify({ ...file, format: "else" }),
      { ...file, version: "2" },
      { ...file, savedAt: undefined },
      { ...file, data: { place: 3 } },
    ])
      expect(failure(saves.open(input)).code).toBe("malformed");
    // The game's own check can refuse with a message of its own.
    expect(failure(saves.open({ ...file, data: { place: "a" } })).message).toBe("No coins.");
  });

  it("brings older save data up to date with the game's parse", async () => {
    const opened = openSaveFile(
      {
        format: SAVE_FILE_FORMAT,
        formatVersion: 1,
        game: { id: "demo" },
        version: 1,
        savedAt: "2025-01-01T00:00:00.000Z",
        meta: {},
        data: { gold: 4, place: "old" },
      },
      { gameId: "demo", version: 2, parse },
    );
    expect(value(opened).data).toEqual({ coins: 4, place: "old" });
    const saves = store();
    const entry = value(await saves.import("1", value(opened).envelope));
    expect(entry).toMatchObject({ version: 1, meta: { coins: 4, place: "old" } });
    expect(value(await saves.load("1")).data).toEqual({ coins: 4, place: "old" });
  });
});
