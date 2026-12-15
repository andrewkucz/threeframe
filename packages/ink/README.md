# @threeframe/ink

Ink runtime orchestration and native R3F dialogue. All scene components go inside a Canvas.

## Raw Ink in a scene

```tsx
<InkStory
  source={`Hello, traveler. # speaker:ada
* [Hello!]
  A friendship begins.
  -> END`}
  speed={32}
  speakers={{ ada: { name: "Ada", color: "#a9d6cb" } }}
  onReady={(controller) => {
    /* retain controller for save/restore or variables */
  }}
  onError={(error) => console.error(error)}
/>
```

`source` changes compile/restart. `format="json"` accepts precompiled JSON text and avoids the compiler. `fallback` must be a Three scene node. Compilation failures call `onError` or throw to an error boundary if it is absent. The ref exposes dialogue controls; `onReady` exposes the story controller. `configureStory(story)` runs before playback. `onEvent` observes line, tags, choice, reset, restore, and end events.

## Bring your own state

```tsx
const controller = new InkController(await compileInk(source), {
  configure: (story) => story.BindExternalFunction("award", (amount) => award(amount)),
});

<InkProvider controller={controller}>
  <InkDialogue />
</InkProvider>;
```

`InkProvider` starts once by default (`autoStart={false}` disables this). `InkDialogue` can also take a controller prop. `useInk()` reads the stable external-store snapshot. `useInkController()` returns the controller. These hooks also accept an explicit controller.

Controller methods:

| Method                                           | Behavior                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------- |
| `start()`                                        | Start if idle; repeated calls do not advance.                       |
| `advance()`                                      | Continue to one nonempty passage or decision. Never bypass choices. |
| `choose(index)`                                  | Select a currently available Ink choice, then continue.             |
| `jump(path)` / `restart()`                       | Jump to a knot/stitch or reset runtime state (see flows below).     |
| `getVariable(name)` / `setVariable(name, value)` | Read/write Ink values, including lists.                             |
| `observeVariable(name, callback)`                | Returns an unsubscribe function.                                    |
| `bindExternal(name, callback, lookaheadSafe?)`   | Bind a host function; returns unbind.                               |
| `evaluate(name, args?)`                          | Evaluate an Ink function.                                           |
| `save()` / `restore(save, { lenient? })`         | Preserve the runtime and currently displayed passage.               |
| `onCommand` / `isCommand(line)`                  | Handler for `>>>` command lines (see below).                        |
| `onEvent(callback)` / `subscribe(callback)`      | Events or snapshot subscription, with unsubscribe.                  |
| `refresh()`                                      | Notify views after direct changes through `.story`.                 |
| `dispose()`                                      | Cancel a held line's delay and pending command continuations.       |

`advance()` on the final passage acknowledges the end on the following click. Choices on that passage remain available, while `InkDialogue` waits until reveal and pagination finish before exposing them. `getSnapshot()` includes text, speaker, tags, choices, status, history (with the `history` option), pending (a line held back by `pace`, see Parallel conversations), lineId, and revision. A `speaker:` tag applies to its passage; untagged lines use the narrator label. Raw tags and choice tags are preserved.

`save()` returns a versioned object containing Ink JSON and display state. The compiled story fingerprint rejects incompatible saves. The controller does not own a renderer's page/reveal state; `NarrativeGame` additionally saves that, while standalone callers can use the dialogue ref's `save()` and `initialPlayback` on remount.

### Saves across story edits

A save records the fingerprint of the story it was made with, and `restore(save)` refuses one from any other version. `restore(save, { lenient: true })` restores what still fits the story as it is now instead, and returns an `InkRestoreReport` of what it kept and dropped (all empty, with `exact: true`, for a save of the same story):

- **Variables** the story still has keep their value if it's still the same type (numbers count as one type); others start at the story's own value. List values lose the items the story no longer has.
- **Visit counts and turn indices** stay for every knot, stitch and other container the story still has, so `{knot: …}` checks and once-only content keep working.
- **Each flow's place** is found again: positions carry anchors (a hash of the content before and after them in their container), so a place stays put when its passage is unchanged up to it, follows the content after it when lines were added or removed before it, and a flow waiting at choices keeps them while their targets exist. A flow whose place can't be found ends where it was, keeping its displayed line and transcript; `jump` starts it again. `moved` and `ended` list them.
- `warnings` has one line per kind of change, for a development warning.

Limits: positions are matched by content, so a passage rewritten both before and after a flow's place ends that flow, and paths without names (choices, gathers) are matched by their place in a knot, so reordering a knot's choices can shift which choice a count belongs to. Saves made before anchors resolve positions by path only. `hasInkPath(story, path)` tells whether a knot or stitch still exists, and `migrateInkState` and `inkStateAnchors` expose the steps for hosts that store Ink state themselves.

`compileInk(source, options?)` dynamically imports the Ink compiler. Pass `{ includes, filename }` to resolve `INCLUDE`s from memory (like ink, every include resolves relative to the main file's folder); `readInkIncludes(source, filename, read)` gathers them transitively. `{ countAllVisits: true }` counts visits to every knot and stitch (ink's `-c`), so `story.state.VisitCountAtPathString(knot)` works for knots the story never reads, such as ones played by jumping to them. An inkjs `CompilerOptions` still works for custom file handlers. `inkAsset(url, { format, source, globals })` loads `.ink` or compiled JSON through a core `FileSource`, including its includes, and `inkSourceAsset(key, source, options?)` compiles inline text; both integrate with the core asset store. The latter keys by both name and source, so source edits do not return stale compiled content.

`declareInkGlobals(source, { variables, externals })` appends `VAR` and `EXTERNAL` declarations for host-provided globals that the story (or its includes) doesn't declare itself, so authors can use them directly. Appending keeps compiler line numbers matching the author's text.

### Command lines

Lines whose text starts with `>>>` are commands, not dialogue: the controller never displays them, emits a `command` event, and passes `{ text, tags }` to `onCommand` in story order, between passages. Return a promise from `onCommand` to hold the story; the snapshot reports `status: "waiting"` (the previous passage stays displayed; `InkDialogue` hides when there is none), `advance()` and `choose()` are ignored, and the story continues by itself when the promise settles. A rejected promise emits an `error` event and continues. Saves taken while waiting resume after the command. `commandPrefix` changes the prefix, or `false` displays every line.

```ts
const controller = new InkController(compiled, {
  onCommand: ({ text }) => (text.startsWith("wait ") ? sleep(Number(text.slice(5))) : run(text)),
});
```

## Parallel conversations

Ink flows let one story run several conversations at once, each with its own position and choices while sharing every variable: a scene on the default flow while chat threads, each a named flow, are left and resumed. `InkFlows` owns the story and hands out one `InkController` per flow:

```ts
const flows = new InkFlows(compiled, {
  configure: (story) => story.BindExternalFunction("award", award),
  defaults: { history: true }, // every flow keeps a transcript
});
const scene = flows.flow(); // the default flow
const ada = flows.flow("chat:ada"); // named flows are created on first use
const ben = flows.flow("chat:ben");

scene.start();
ada.jump("ada_hello"); // named flows usually begin at a knot
ben.jump("ben_hello");
ada.choose(0); // `~ trust += 1` in Ada's thread is visible to the scene and to Ben's thread

ada.getSnapshot().history; // [{ type: "line", id, text, tags, speaker }, { type: "choice", id, index, text, tags }, …]
ada.jump("ada_day_two"); // the transcript is kept, so one thread holds many conversations

const save = flows.save(); // { version, storyId, ink, anchors, flows: { "": …, "chat:ada": …, "chat:ben": … } }
flows.restore(save); // every flow's position, display and transcript, and the variables
flows.restore(save, { lenient: true }); // a save of an earlier version of the story: what still fits
```

- **Controllers.** Each one switches the story to its flow before every step, so flows can be advanced in any order; `onCommand` is set per controller, and a flow waiting on an asynchronous command resumes in its own flow. `flows.subscribe` reports changes to any flow. `remove(name)` discards a named flow; `has(name)` and `names` list the flows with controllers (`DEFAULT_FLOW`, `""`, is the default flow, also its key in saves).
- **Transcripts.** `history: true` (or `{ limit }` to keep the latest entries) records each displayed line and each choice taken in `snapshot.history`, a new array on every entry. Without it, `history` is always empty. `jump` keeps the transcript; `restart` clears it.
- **Options by name.** `flowOptions(name)` gives a flow its options whenever its controller is created, over `defaults` and under `flow(name, options)`. Flows a save brings back are created by `restore`, before the host asks for them, so options that depend on the kind of flow (a transcript, a pace, an `onCommand`) belong here: `flowOptions: (name) => (name.startsWith("chat:") ? { history: true, pace } : undefined)`.
- **Paced threads.** `pace: (line) => milliseconds` plays a flow on its own, as if typed: each line is held back for its delay before it shows, then the story goes on to the next, until choices or the end. While a line is held, `snapshot.pending` has its `text`, `tags` and `speaker` (so a view can show who's typing), and it isn't in `text` or `history` yet, so unread counts and previews leave it out. Commands before it have already run. Choices wait until the line before them shows, and a choice taken is followed by a held line too, so a reply is never answered at once. `advance()` shows a held line at once (the next is held in turn), `choose` and `jump` show it first, and `restart` drops it. Saves keep it (`pending` beside each flow's display); `restore` holds it again from the start of its delay, or shows it at once for a controller without a pace. `flows.dispose()` cancels every flow's timers.
- **Restarting.** On a shared story, `restart()` starts only its own flow over: a named flow is recreated at the top of the story, and the default flow returns to the top. Variables, visit counts and other flows are kept. A controller that created its own story still resets all of it.
- **New named flows** start at the top of the story, like the default flow.
- **Reentrancy.** inkjs can't switch flows mid-evaluation, so a controller refuses to step its flow while another flow is inside an inkjs call (from an external function or a variable observer called during `Continue`); defer such calls, e.g. with `queueMicrotask`. Reading snapshots and variables is always fine.

`InkController` also takes a shared `Story` (`new InkController(story, { flow: "side", storyId })`) for hosts that manage the story themselves; without `storyId` it fingerprints the story's JSON, which serializes the whole story. Its `save()` covers every flow's Ink state but only its own display, so save shared stories through `InkFlows`.

## Dialogue configuration

`DialogueBox` is the renderer without Ink: pass `text`, `speaker`, optional `choices`, `onAdvance`, and `onChoose`. `InkStory` and `InkDialogue` accept all of its presentation props.

### Presets

`preset` takes a built-in name or your own preset object, and sits beneath every other prop. Explicit props deep-merge over it, so any part of a preset can be tweaked. `InkStory`, `InkDialogue`, and `NarrativeGame`'s `dialogue` prop accept the same `preset`.

```tsx
<DialogueBox preset="noir" text="Rain again." />
<DialogueBox preset="noir" theme={{ accentColor: "#ffd166" }} nameplate={false} text="…" />
<NarrativeGame definition={game} dialogue={{ preset: "visualNovel", speed: 24 }} />
```

Built-ins (`dialoguePresets`): `threeframe` (the package defaults), `parchment`, `visualNovel`, `terminal`, `subtitles`, `storybook`, `noir`, `topHud`, `chatBubble`, `royalFantasy`.

Presets are plain JSON data (choice markers use named formats), so you can store them, share them, or build one in the docs site's Presets panel and paste the export. Helpers:

```ts
import { defineDialoguePreset, dialoguePresets, mergeDialogueOptions } from "@threeframe/ink";

// Type-checked custom preset.
export const brand = defineDialoguePreset({
  theme: { fontFamily: "Inter", accentColor: "#7c9cff", radius: 10 },
  nameplate: { placement: "border" },
  labels: { continue: "Next" },
});

// Extend a built-in.
export const rainyNoir = mergeDialogueOptions(dialoguePresets.noir, {
  theme: { accentColor: "#6fb1ff" },
});
```

`mergeDialogueOptions(...layers)` merges nested part objects key by key. Arrays (`position`, `padding`, offsets), functions, and `false` replace earlier values; an object after `false` turns a hidden part back on; `undefined` never erases. `resolveDialoguePreset(nameOrObject)` returns the preset object and throws on unknown names.

### Option layers

Props are organized in four layers. Each layer only overrides what you set, so partial objects are always safe:

1. **Theme tokens** (`theme`) — shared fonts, colors, border, and radius. Every part reads its defaults from these, so `theme={{ accentColor: "#9cd" }}` restyles the nameplate, choice markers, hover borders, and pager together.
2. **Parts** (`panel`, `body`, `nameplate`, `prompt`, `pageCounter`, `choiceMenu`) — one prop per visual element. Set a part to `false` to remove it.
3. **Speakers** (`speakers[id]`) — per-speaker `name`, accent `color`, and `nameplate`, `body`, or `panel` overrides, applied above the part props.
4. **Labels** (`labels`) — every drawn string in one object, ready for localization.

```tsx
<DialogueBox
  text="The lantern flickers."
  speaker="keeper"
  choices={choices}
  width={900}
  padding={[24, 32]}
  theme={{ fontFamily: "Lora", accentColor: "#99d2c4", radius: 6 }}
  nameplate={{ placement: "border", align: "center", surface: { radius: 99 } }}
  body={{ textAlign: "center" }}
  pageCounter={false}
  choiceMenu={{ columns: 2, width: 720, marker: false, hover: { color: "#fff" } }}
  speakers={{ keeper: { name: "The keeper", color: "#99d2c4", body: { fontStyle: "italic" } } }}
  labels={{ continue: "Tap to continue", choose: "What will you do?" }}
/>
```

### Content, playback, and geometry

| Prop              | Default / meaning                                                            |
| ----------------- | ---------------------------------------------------------------------------- |
| `text`, `speaker` | Passage text; key into `speakers` (`null` shows `labels.narrator`)           |
| `choices`         | `[]`; shown once the final page finishes printing                            |
| `reveal`          | `character`; also `word`, `line` (wrapped visual lines), `instant`           |
| `speed`           | 36 reveal units/second; 0 means instant                                      |
| `allowFastSkip`   | true; click during reveal shows this page, not the next one                  |
| `paused`          | false; pauses printing and ignores player actions                            |
| `clickAnywhere`   | false; a click anywhere on the canvas advances, not only on the box          |
| `initialPlayback` | Page and UTF-16 reveal offset when the component mounts                      |
| `position`        | `[0, -220, 100]`; panel center. Its Y also picks the `auto` choice placement |
| `width`, `height` | 1120, 210 design units                                                       |
| `padding`         | 28; also `[vertical, horizontal]` or `[top, right, bottom, left]`            |
| `resolution`      | 2 canvas pixels per design unit for every dialogue texture                   |
| `onDisplayChange` | Fires for page/printing/choice changes, not every printed character          |
| `onPrintComplete` | Fires once per completed page                                                |

### Theme tokens (`theme`)

| Token                                                | Default                                      | Used by                                                                                    |
| ---------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `fontFamily`, `fontSize`, `lineHeight`               | `Georgia, serif`, 25, 1.5                    | Body; choices use the family at 85% size                                                   |
| `uiFontFamily`                                       | `system-ui, sans-serif`                      | Nameplate, prompt, page counter, markers, pager                                            |
| `textColor`, `mutedColor`                            | `#f3eee2`, `#abb7be`                         | Body and choices; prompt and page counter                                                  |
| `accentColor`                                        | `#eabd78`                                    | Nameplate and badge border (unless the speaker sets `color`), markers, hover border, pager |
| `background`, `borderColor`, `borderWidth`, `radius` | `rgba(15, 24, 33, 0.96)`, `#50606b`, 1.5, 14 | Panel; badge and pager share the background; choices and badges cap the radius at 10 and 8 |
| `choiceBackground`, `choiceHoverBackground`          | `#182d3a`, `#2b4756`                         | Choice fills                                                                               |

### Parts

All text-bearing parts accept the same `DialogueTextStyle`: `fontFamily`, `fontSize`, `fontWeight`, `fontStyle`, `color`, `lineHeight`, `letterSpacing`, `textTransform`. Surfaces accept `DialogueSurfaceStyle`: `background`, `borderColor`, `borderWidth` (0 removes it), `radius`.

| Part          | Options (defaults)                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `panel`       | Surface style. `false` draws no surface; the area stays clickable.                                                                                                                                                                         |
| `body`        | Text style + `textAlign` (`start`). Lines align by their full width, so centered text does not drift while printing.                                                                                                                       |
| `nameplate`   | `placement`: `inside` (text row), `border` (badge on the top edge), `outside` (badge above, `gap` away); `align` (`start`); `gap` (10); `offset` (`[0, 0]`); badge `surface` and `padding` (`[6, 14]`); text style (15px, 600, uppercase). |
| `prompt`      | The reveal / continue / choose / paused hint: `align` (`start`), `gap` above the footer (8), text style (12px, uppercase, muted).                                                                                                          |
| `pageCounter` | Same as `prompt` with `align` `end`, plus `showWhenSinglePage` (false). Footer height is reserved while either footer part is enabled.                                                                                                     |
| `choiceMenu`  | See below. `false` hides the rendered menu; `ref.choose()` and host UI still work.                                                                                                                                                         |

`choiceMenu` options:

| Option                              | Default                     | Meaning                                                                                                          |
| ----------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `placement`                         | `auto`                      | `auto` stacks above a panel in the lower half of the scene and below one in the upper half; or `above` / `below` |
| `align`, `width`, `offset`          | `center`, `panel`, `[0, 0]` | Menu position and width relative to the panel                                                                    |
| `margin`, `gap`                     | 12, 8                       | Space from the panel (plus any nameplate badge in the way); space between choices, rows, and the pager           |
| `columns`, `perPage`                | 1, 3                        | Grid columns (rows share the tallest item's height); choices per page                                            |
| `padding`, `minHeight`, `textAlign` | `[12, 30]`, 50, `start`     | Per-choice box; wrapped labels grow past `minHeight`                                                             |
| `surface`                           | choice tokens               | Idle choice surface                                                                                              |
| `hover`                             | hover tokens                | `{ color, markerColor, surface }`; hover never changes metrics, so the layout cannot shift                       |
| `marker`                            | `{}`                        | Text style, `gap` (16), fixed `width` (defaults to the widest marker), or `false`                                |
| `pager`                             | `{}`                        | Text style, `height` (36), `surface`, or `false`. Click its left half for previous, right half for next          |
| text style                          | body family, 85%            | Styles the choice labels themselves                                                                              |

Choices always read top to bottom regardless of placement.

### Labels (`labels`)

| Label                                                            | Default                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `narrator`                                                       | `"Narrator"`; `null` hides the nameplate for narration                                                                                                                                                                                                                |
| `reveal`, `printing`, `nextPage`, `continue`, `choose`, `paused` | Prompt per state: printing with or without fast skip (`""` for both), more pages follow (`"Click to continue  ›"`), passage done (`"Click to continue  ›"`), choices open (`"Make your choice"`), paused (`"Paused"`). An empty string hides the prompt in that state |
| `page(page, count)`                                              | `` `${page} / ${count}` `` (1-based)                                                                                                                                                                                                                                  |
| `choiceMarker`                                                   | `"padded"` (01, 02); also `"numbered"` (1.), `"letters"` (A, B … AA), `"roman"` (I, II), `"bullets"` (◆), or `(n, choice) => string`                                                                                                                                  |
| `choicePage(page, count)`, `previousChoices`, `nextChoices`      | `` `Choices ${page} / ${count}` ``, `"‹ Previous"`, `"Next ›"`                                                                                                                                                                                                        |

`textTransform` applies after labels are resolved, so the default uppercase prompt accepts naturally cased labels.

### Layout behavior

Long passages wrap by measured font width and split into pages without discarding trailing text. Long unbroken words split at grapheme boundaries. Blank paragraphs are preserved. Changing size, padding, or any body font metric restarts the current passage at its first page so reflow cannot silently skip text. The body area is what remains after padding, an `inside` nameplate row, and the footer row. Keep enough room around a panel for choices; extremely long individual choice labels may need a taller layout or a custom renderer. The player also exposes all choices as accessible DOM buttons.

The pure helpers behind the component (`resolveDialogueStyle`, `layoutPanel`, `layoutChoiceMenu`, `resolvePadding`) are exported for custom renderers that want the same cascade and layout.

With `clickAnywhere`, a click that lands on nothing in front of the box advances it, as a click on the box does: it shows the rest of a page that's still printing, then goes on. Choices still take their own click. An interactive object elsewhere on the canvas keeps its clicks to itself with `event.stopPropagation()`.

The ref supports `advance`, `skip`, `choose`, and `save`. Skip still respects `allowFastSkip` and `paused`. Standalone `DialogueBox` does not announce text to assistive technology or capture global keyboard events; provide host controls or use `NarrativeGame`.
