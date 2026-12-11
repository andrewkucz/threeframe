# @threeframe/game

The headless model of a narrative game: a portable **package** of files described by a manifest, made of **levels** of **scenes**, each scene an Ink script whose **directives** drive a serializable **stage**. A `GameSession` plays it, keeps **state variables** and **progress**, and **saves** to pluggable storage. Nothing here renders; `@threeframe/engine`'s `GamePlayer` draws a session with Three.js and DOM menus, and you can build your own UI on the same session.

The session is one way to put the pieces together. Games with their own structure (free roaming, a calendar, a phone, several conversations at once) use the pieces directly: a [`SceneRunner`](#scene-runner) plays scenes on a stage without a package, [variable stores](#variables) put the game's own state in front of Ink, and a [`Calendar`](#calendar) keeps days and time slots.

## Packages

A package is a folder with a `game.json` manifest at its root. Every path in the manifest is relative to that root, so the same package plays from a web folder, a zip archive, or memory.

```
game.json
characters/ada/ada.json, ada.atlas, ada.png   # Spine exports
backdrops/harbor.webp
levels/one/arrival.ink                         # one script per scene
audio/rain.mp3
```

```ts
import { loadGamePackage, createGameArchive, packageFromFiles } from "@threeframe/game";

await loadGamePackage("/games/harbor/"); // folder URL (or …/game.json)
await loadGamePackage("/games/harbor.zip"); // archive URL (.zip or .tfgame)
await loadGamePackage(fileFromInput); // Blob, ArrayBuffer or Uint8Array of a zip
await loadGamePackage(memorySource({ "game.json": json, ...files })); // any FileSource

const zip = await createGameArchive(source); // portable archive bytes; game.json first
packageFromFiles(manifest, files); // an in-memory package, e.g. an editor's working copy
```

Loading validates the manifest and, for enumerable sources, that every referenced file exists. A zip whose only `game.json` sits in a single wrapping folder works too. `validateManifest(json, files?)` returns every problem (with dotted paths such as `levels.0.scenes.1.backdrop`) without throwing, for editors.

### Manifest

```jsonc
{
  "format": "threeframe.game",
  "formatVersion": 1,
  "id": "harbor", // saves only load into the game with this id
  "title": "Harbor Lights",
  "version": "1.0.0",
  "stage": { "width": 1280, "height": 720, "background": "#0b0d12", "positions": { "door": 420 } },
  "state": {
    "variables": {
      "coins": { "type": "number", "default": 0, "min": 0, "hud": true, "icon": "🪙" },
      "brave": { "type": "boolean", "default": false },
    },
  },
  "characters": {
    "ada": {
      "name": "Ada",
      "color": "#eabd78",
      "sprite": {
        "skeleton": "characters/ada/ada.json",
        "atlas": "characters/ada/ada.atlas",
        "colorGroups": { "hair": { "slots": ["hair"], "presets": { "blonde": "#c1b01c" } } },
        "hides": { "accessories/gag": ["mouth"] }, // slots hidden while a skin (folder) is worn
        "holds": { "accessories/handcuffs": "pose/behind-back" }, // animations held while worn
        // Other drawings of the character, in the order it turns to its right (`view`, `turn`):
        "views": [
          { "name": "front" },
          {
            "name": "side-left",
            "skeleton": "characters/ada/ada-side.json",
            "atlas": "characters/ada/ada-side.atlas",
            "flip": true,
          },
          {
            "name": "back",
            "skeleton": "characters/ada/ada-back.json",
            "atlas": "characters/ada/ada-back.atlas",
          },
          {
            "name": "side-right",
            "skeleton": "characters/ada/ada-side.json",
            "atlas": "characters/ada/ada-side.atlas",
          },
        ],
      },
      "skin": ["body/ada", "clothes/top/shirt1"], // combined in export order
      "outfits": {
        "gala": ["body/ada", "clothes/top/dress2"],
        "night": { "skin": ["body/ada", "clothes/top/dress2"], "colors": { "top": "#1d2747" } },
      },
      "colors": { "hair": "#2e1a0e" }, // by the sprite's colorGroups (see @threeframe/spine)
      "animation": "idle",
      "overlays": ["breathe"], // looping animations blended on upper tracks (see `overlay`)
    },
  },
  "backdrops": {
    "harbor": { "type": "image", "image": "backdrops/harbor.webp", "fit": "cover" },
    "dusk": { "type": "gradient", "colors": ["#1d2747", "#e3946b"] },
    "black": { "type": "color", "color": "#000" },
  },
  "levels": [
    {
      "id": "night",
      "title": "The Long Night",
      "completeWhen": "coins >= 10", // optional; otherwise after the last scene
      "scenes": [
        {
          "id": "arrival", // unique across the game
          "script": "levels/night/arrival.ink", // or compiled .json
          "backdrop": "dusk",
          "cast": [{ "id": "ada", "at": "left" }],
          "next": "storm", // optional; defaults to the next scene
          "music": "audio/rain.mp3",
        },
      ],
    },
  ],
  "gameOverWhen": "coins < 0 && !brave",
  "credits": { "title": "Harbor Lights", "sections": [{ "heading": "Story", "lines": ["…"] }] },
  "saves": { "slots": 3, "autosave": true },
  "dialogue": { "preset": "visualNovel", "speed": 40 }, // InkDialogue options, as JSON
}
```

Scenes are `ink` (the default: the script plays from start to end) or `custom` (a minigame; see [Custom scenes](#custom-scenes)). Character ids, backdrop ids and scene ids are identifiers (`[A-Za-z_][\w-]*`).

A scene can end with a named **outcome**, from a script (`>>> end_scene caught`) or a custom scene's code, and the manifest wires each outcome to what happens next:

```jsonc
"outcomes": {
  "won": { "set": { "opened": true }, "next": "cellar" }, // next: any scene in the game
  "lost": { "add": { "trust": -1 }, "flow": "game-over" }, // or end-level / end-game (+ ending)
}
```

Unwired outcomes continue to the scene's usual successor. The latest outcome of each scene is kept in `progress.outcomes` and readable from Ink as `outcome("scene_id")`.

## Scripts and directives

Each scene is an Ink story. Game variables are declared automatically, so scripts read and write them as ordinary Ink variables (`~ coins += 5`, `{coins}`), and `completed("scene_or_level_id")` and `outcome("scene_id")` are available as functions. Raw `.ink` scripts are compiled at load time, with `INCLUDE`s resolved from the package; declarations are appended, so compiler line numbers match the author's text.

Directives change the presentation. They run in two places:

- **Command lines** start with `>>>` and run in story order between passages, never displayed. Add `wait` to a timed directive to hold the story until it finishes.
- **Tags** on a line of dialogue run when that line appears: `Hello. # show ada at=left`. The compact form `# show:ada` works too.

```ink
>>> fade in duration=1.5 wait
>>> show ada from=left at=center
Hello? # speaker:ada
>>> anim ada wave loop=false then=idle
>>> wear ada clothes/top/raincoat
* [Run] >>> shake strength=16
```

Grammar: `name positional… key=value… flag…`; quote values with spaces. Ink starts a tag at `#`, so write colors as `ffcc00`, a CSS name, or `\#ffcc00`.

| Directive                                                                            | Does                                                |
| ------------------------------------------------------------------------------------ | --------------------------------------------------- |
| `backdrop <id\|none> [duration] [wait]`                                              | Cross-fades the backdrop (alias `bg`)               |
| `show <char> [at] [from=edge] [fade] [anim] [outfit] [skin=a+b] [flip] [wait]`       | Brings a character on stage, optionally sliding in  |
| `hide <char> [to=edge] [fade] [wait]`                                                | Takes a character off                               |
| `move <char> <at> [duration] [ease] [wait]`                                          | Moves to a named mark or X                          |
| `anim <char> <name> [loop=false] [then=<name>]`                                      | Plays an animation (aliases `animation`, `play`)    |
| `overlay <char> <anim…\|none>`                                                       | Blends looping animations on upper tracks           |
| `expression <char> <anim\|none>`                                                     | Plays a face (or any one-shot) above, and holds it  |
| `wear` / `remove` / `outfit <char> …`                                                | Mix-and-match skins by editor folder; named outfits |
| `attach <char> <slot> <name\|none\|reset>`                                           | Slot attachment override                            |
| `color <char> <group>=<preset\|color\|reset>...`                                     | Recolor parts by the sprite's color groups          |
| `face <char> left\|right\|flip`, `tint <char> <color>`                               | Facing and color                                    |
| `view <char> <view>`, `turn <char> left\|right [steps]`                              | Another of the sprite's views; turn through them    |
| `camera [zoom] [x] [y] [focus=char] [duration]`, `camera reset`                      | Pans and zooms                                      |
| `shake`, `flash [color]`, `fade out\|in [color]`, `vignette <0–1>`                   | Screen effects                                      |
| `weather rain\|snow\|dust\|petals\|fireflies\|embers\|none [intensity] [wind]`       | Ambient particles                                   |
| `dialogue hide\|show`, `wait <seconds>`                                              | Pacing                                              |
| `set <var> <value>`, `add <var> <n>`                                                 | State (Ink assignments work too)                    |
| `goto <scene>`, `end_scene [outcome]`, `end_level`, `game_over`, `end_game [ending]` | Flow                                                |
| `music <file>\|stop [volume] [fade]`, `sound <file> [volume]`                        | Audio from the package                              |

Positions are named marks (`farLeft`, `left`, `center`, `right`, `farRight`, plus the manifest's own) or X coordinates. Skins are mix-and-match by folder: wearing `clothes/top/shirt2` replaces any other `clothes/top/…`; `remove ada clothes/top` removes the folder.

### Custom directives

```ts
const session = new GameSession(pkg, {
  directives: [
    {
      name: "confetti",
      usage: "confetti [count=80]",
      description: "Bursts confetti.",
      run: (directive, context) =>
        context.effect("confetti", { count: directiveReader(directive).number("count", 80) }),
      check: (directive, manifest) => [], // static problems for editors
    },
  ],
});
```

A directive's `run` gets a context with the `world` (characters, backdrops, stage settings) to update the stage, queue one-shot effects (renderers pick them up by type), read and set variables, `wait`, and change flow. Returning a promise from a command line holds the story until it settles. Definitions with an existing name replace the built-in.

`lintScript(source, { manifest, directives })` reports unknown directives, characters, backdrops, positions, scenes and variables with line and column, for editors.

## Custom scenes

A `custom` scene runs a component from the game's code instead of playing a script: a minigame with its own interaction and logic. It still reads and writes game state, uses the stage (backdrop, cast, effects), and can stop for full conversations, choices included, from knots of its own script.

```jsonc
{
  "id": "cellar-lock",
  "kind": "custom",
  "component": "lockpick", // a registered custom scene type
  "props": { "pins": 5 }, // checked against the type's prop schema
  "script": "levels/night/cellar-lock.ink", // optional: knots the component plays
  "backdrop": "cellar",
  "cast": [{ "id": "ada", "at": "left" }],
  "outcomes": { "won": { "next": "cellar" }, "lost": { "next": "caught" } },
}
```

The session needs only the headless part of a type, a `CustomSceneType`: its props schema (editors build forms from it), the outcomes it reports, the Ink functions it provides to its script (declared automatically, like game variables), and the knots it plays. Renderers add what they draw; `@threeframe/engine`'s `defineCustomScene` adds React components.

```ts
const session = new GameSession(pkg, { customScenes: [lockpick] });
```

While a custom scene runs, `snapshot.custom.handle` is its API, one per run of the scene and inert once it ends:

```ts
const { handle } = session.getSnapshot().custom!;
handle.props; // manifest props over the schema's defaults
await handle.dialogue("hint"); // plays a knot in the dialogue box; resolves when it runs out
await handle.say("ada", ["Careful.", "Slowly…"]); // lines without a script
handle.provide("reveal_pin", () => reveal()); // implements an external the script calls
handle.directive("shake strength=8"); // any directive
handle.setVariable("picks", 2); // game state, clamped, mirrored into Ink
handle.setState("lock", lock, { save: true }); // scene state; saved keys go into save files
handle.complete("won", { time: 12 }); // ends the scene with an outcome
```

Conversations queue and play one at a time (`snapshot.custom.talk` is the one on screen). A knot ends the conversation when it runs out (`-> DONE`), not the scene; a knot can still end the scene with `>>> end_scene <outcome>`. `checkCustomScene(scene, type, manifest)` reports unknown components, invalid props and outcomes the type never reports, for editors.

Saving inside a custom scene restarts it on load, unless it keeps saved state (`setState(key, value, { save: true })`); then the save restores that state and the stage, and `handle.restored` is true. A scene whose component isn't registered still plays: the session warns, and `GamePlayer` shows a stand-in offering each outcome.

## Sessions

```ts
const session = new GameSession(pkg, {
  saves: { persister: localStoragePersister() }, // default; or createSessionSaves(manifest), or false
  autosave: { sceneStart: true, choice: true, levelComplete: true },
  externals: { roll: (sides: number) => 1 + Math.floor(Math.random() * sides) }, // Ink functions
});
session.subscribe(() => render(session.getSnapshot()));
session.onEvent((event) => log(event)); // phase, scene-start, variable, directive, saved, warning…

await session.newGame(); // or continueGame(), loadSlot("1"), load(saveFile), playScene("storm")
session.getSnapshot().controller?.advance(); // the scene's InkController
session.setVariable("coins", 10); // clamped, mirrored into Ink
```

Phases: `title` → `playing` → `level-complete` (`proceed()`) → … → `credits` (`proceed()`) → `complete`; `game-over` offers `retryLevel()` (variables as the level began). `toTitle()`, `setPaused()` (also pauses `wait`s) and `setSkipping()` (resolves waits instantly) cover menus and fast-forward. Unknown directives and failed ones are reported as `warning` events and skipped, so a script typo never stops play; a script that fails to compile sets `snapshot.error`.

### Saves

`SaveStore<T, M>` keeps any game's saves in slots over a `Persister` — `{ get, set, remove }`, sync or async — defaulting to `localStorage` (`memoryPersister()` for tests, with a `quota` to test full storage). It has manual slots and a rotation of autosaves, and knows nothing of what a save holds: the game gives its save data's `version`, a `parse(data, version)` that checks and upgrades older data, and a `describe(data)` for what menus list with each save.

```ts
const saves = new SaveStore<MySave, { chapter: string }>({
  gameId: "harbor",
  version: 3, // of MySave; older saves go through parse, newer ones are refused
  parse: (data, version) => upgrade(data, version), // throw (a SaveError or anything) to refuse
  describe: (save) => ({ chapter: save.chapter }),
  slots: 6,
  autosaves: 3, // "auto", "auto-2", "auto-3": each autosave replaces the oldest
});
await saves.save("2", mySave, { label: "Before the storm" }); // a manual slot
await saves.autosave(mySave); // only ever the autosave rotation
await saves.list(); // autosaves newest first, then each manual slot: { slot, kind, entry: { savedAt, label, meta } | null }
await saves.latest(); // "Continue": the latest save of any kind
const loaded = await saves.load("2"); // { ok: true, value: { entry, data } } or { ok: false, error }
```

Each slot is one key holding a **save file**: a `SaveEnvelope` (`format: "threeframe.save-file"`) with the game's id, title and version, the data's `version`, the time, the label, the listed `meta` and the `data`. An index key holds every slot's entry, so `list()` never reads a save. Nothing throws: every operation returns a `SaveResult`, `{ ok: true, value }` or `{ ok: false, error }`, with a `SaveError` whose `code` is `empty`, `malformed`, `wrong-game`, `newer`, `quota` (storage is full), `storage` or `slot`, and whose `message` a menu can show. A write that fails leaves the slot as it was. Writes are serialized; `subscribe` and `getVersion` keep menus current (`useSaveSlots` in `@threeframe/engine`).

`exportSlot(slot)` and `exportData(data)` give a file to save (`{ fileName, text }`), which `downloadSaveFile` downloads in a browser; `import(slot, text)` checks a file (`readSaveFile(file)` reads a picked one) and stores it, keeping its time and label. `open(text)` and `openSaveFile(text, { gameId, version, parse })` check a file without storing it: its format, that it's this game's, and that neither the file nor its data is newer than this build.

A session's saves are a `SaveStore<SaveFile, SessionSaveMeta>` (`createSessionSaves(manifest)`). A `SaveFile` is portable JSON (`format: "threeframe.save"`, `version: 1`): game id and version, timestamp, label, phase, progress (level, scene, completed scenes and levels, ending, playtime, variables at level start), variables, and optionally the exact scene state (Ink state and stage). If the scene's script changed since, the save resumes at the start of that scene instead. `session.load(text)` takes an exported save file or a bare `SaveFile`, and `parseSave(value, manifest)` checks one.

## Scene runner

`GameSession` plays each scene with a `SceneRunner`, which you can also use on its own. It plays one scene at a time on a stage that persists between scenes, running directives, custom scenes and outcomes, and needs only a `StageWorld`: the `characters`, `backdrops` and `stage` settings of a manifest, without levels or files. A `StageScene` is a scene's presentation (`id`, `backdrop`, `cast`, `music`, and `kind`, `component` and `props` for custom scenes); scripts come with each start.

```ts
import { SceneRunner, sceneStage } from "@threeframe/game";

const runner = new SceneRunner({
  world: { stage: { width: 1280, height: 720 }, characters, backdrops },
  variables, // a VariableStore (below); scripts read and write it as Ink variables
  externals: { roll: (sides: number) => 1 + Math.floor(Math.random() * sides) },
  customScenes: [lockpick],
});
runner.onEvent((event) => log(event)); // scene-start, scene-end, directive, narrative, warning, error

const end = await runner.play(
  { id: "harbor", backdrop: "dusk", cast: [{ id: "ada", at: "left" }] },
  { story: compiled, knot: "arrival" }, // or a loader: (signal) => fetchCompiled(…)
);
end?.action; // { type: "end-scene", outcome: "won" }, a goto…; null if the script just ran out

runner.setStage(sceneStage(world, { id: "harbor-idle", backdrop: "dusk" })); // between scenes
```

Each scene starts from the previous stage: characters it casts keep the look they had (skins, colors, attachments), and new ones start in their manifest's. A cast entry can give a character a look for that scene alone with `skin` (replacing its skins) and `colors` (over its colors), for example someone still dressed as an earlier scene left them: `cast: [{ id: "ada", at: "left", skin: ["body/ada", "clothes/top/coat"], colors: { top: "#1d2747" } }]`.

`play` resolves when the scene ends, or with null when it is stopped or replaced by another `start`. `start` resolves as soon as the scene is running and reports its end with a `scene-end` event. The runner never chooses what plays next: `goto`, `end_scene`, `end_level`, `game_over` and `end_game` end the scene and come back as its `action`, for the host to act on. `getSnapshot()` has the scene, its `controller`, the custom scene, the stage, `loading`, `paused` and `error`, and `curtain` and `leaving` for [transitions](#transitions).

`story` can also be an `InkController`, such as a flow of a story the whole game shares (`InkFlows` in `@threeframe/ink`). The runner then plays it from `knot` and hands it back when the scene ends: while the scene plays it takes the controller's command lines (`>>>`) and binds the scene type's externals, and restores both afterwards. Variables are the host's to bind, since the story outlives the scene. Stories the runner compiles or loads get their variables bound for the scene.

`saveScene()` returns the stage and, for stories the runner made, the exact story position (`{ stage, narrative?, custom? }`); `start(scene, { story, restore })` resumes it. A shared story is saved by its host, so restoring with a controller only restores the stage. `run(text)` runs a directive, `updateStage(fn)` changes the stage directly, and `setPaused`, `setSkipping` and `stop` cover menus and fast-forward.

### Transitions

A transition covers the screen while play moves somewhere else: it closes a curtain (black by default), swaps what's on screen while it's covered, holds a beat and opens again. Pass one to `start`, `play` or `setStage`, or run any change behind one with `transition`:

```ts
runner.start(scene, { story, knot: "harbor", transition: { caption: "The harbor · Dusk" } });
runner.setStage(sceneStage(world, { id: "harbor-idle", backdrop: "dusk" }), { transition: {} });
await runner.transition(() => hideMap(), { color: "#fff", out: 0.3 }); // resolves once open again
runner.holdCurtain(loadNextArea()); // while one is up: keeps it covered until this settles
```

- **Timing** (`SceneTransition`): `color`, `out`, `hold` and `in` in seconds, and an optional `caption` to show while it's covered. Missing values come from `DEFAULT_TRANSITION` (0.5 s out, 0.2 s held, 0.6 s in).
- **State changes at once; the screen changes when covered.** The scene starts (and its `start` resolves) only once the curtain is closed, and a stage set behind one takes no cross-fade. A scene that ends or is replaced stays on screen as `snapshot.leaving` (its `scene`, and its custom scene's state, frozen) until a curtain covers it or, with none coming, until the next task, so renderers can keep drawing it through the fade.
- **One curtain at a time.** A transition requested while one is up joins it: its change runs once the screen is covered, or straight away if it already is, and one asked for while the curtain is opening closes it again. A change that returns a promise, such as a story loader, keeps the screen covered until it settles, and so does `holdCurtain`.
- **`snapshot.curtain`** is `{ id, phase, color, duration, since, caption, hold }` while one is up, with `phase` going `closing`, `closed` and `opening`, and `since` the `performance.now()` the phase started, so a renderer can animate it in step. `hold` is the transition's hold in seconds, and 0 while skipping, so a renderer that keeps the screen covered for its caption (`holdCurtain`) knows how long, and when to let go. It runs on real time: pausing doesn't stop it, and skipping makes it instant.
- **Saves are never mid-transition.** `saveStage()` is the stage play is going to, and `saveScene()` is null for a scene still waiting for its curtain, so a save made under one loads with no curtain and that scene from its start.

`@threeframe/engine`'s `ScenePlayer` and `GamePlayer` draw the curtain (`SceneCurtain`).

## Variables

A `VariableStore` is what scenes read and write as Ink variables: `values()`, `get`, `set` and `subscribe`. Writes are coerced to each variable's type and clamped to its range.

```ts
import { bindVariables, createVariableStore, projectVariables } from "@threeframe/game";

// Flat variables with definitions, like a manifest's `state.variables`:
const variables = createVariableStore({ coins: { type: "number", default: 0, min: 0 } });

// Or Ink variables projected from your own structured state, which stays the source of truth:
const variables = projectVariables(store, {
  money: { type: "number", min: 0, get: (s) => s.money, set: (s, v) => ({ ...s, money: v }) },
  ada_trust: {
    type: "number",
    min: 0,
    max: 100,
    get: (s) => s.people.ada.trust,
    set: (s, v) => ({ ...s, people: { ...s.people, ada: { ...s.people.ada, trust: v } } }),
  },
  week: { type: "number", get: (s) => calendar.week(s.time.now.day) }, // read-only
});

const unbind = bindVariables(story, variables); // two-way, for stories the runner doesn't own
```

`projectVariables` takes any `{ get, set, subscribe }` state source, such as a small external store. Writes to a projection without `set` throw. `bindVariables` declares nothing: declare the variables in the script (`VAR money = 0`) or with `declareInkGlobals` from `@threeframe/ink`, then bind. It pushes the store's values into the story, writes the story's assignments back (clamped, and written back into Ink when clamping changed them), and follows the store's changes. Ink reports assignments at the end of each `Continue`, so a line printed in the same step as an assignment shows the value before clamping.

## Calendar

`Calendar` is a pure model of days, named time slots, weeks and dated entries; all of its state is a plain, serializable `CalendarState` you keep wherever your game state lives.

```ts
import { Calendar } from "@threeframe/game";

const calendar = new Calendar({ slots: ["morning", "afternoon", "evening", "night"] }); // weekdays: Mon–Sun
let time = calendar.create(); // { now: { day: 0, slot: 0 }, entries: [] }

time = calendar.schedule(time, { id: "dinner", day: 2, slot: 2, data: { with: "ada" } });
const { state, passed } = calendar.advance(time, 3); // passed: entries reached on the way
calendar.at(state, state.now); // entries in this slot, plus the day's whole-day entries
calendar.nextFree(state, { from: { day: 1, slot: 1 }, slot: 1 }); // the next day with that slot free
```

Days count from 0; `week`, `weekday`, `dayOfWeek`, `weekStart` and `dayOf(week, weekday)` convert between days and weeks. `add`, `compare`, `ordinal` and `normalize` do time arithmetic, `advanceTo` and `nextDay` move time, and `cancel`, `prune`, `get`, `on` and `upcoming` manage entries. An entry without a `slot` lasts the whole day.
