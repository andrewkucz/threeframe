# @threeframe/engine

Players built from `@threeframe/core`, `@threeframe/ink`, `@threeframe/spine` and `@threeframe/game`:

- **`GamePlayer`** renders a `@threeframe/game` session: a whole game package with levels, scenes, directives, state, menus and saves. Use it for full games.
- **`ScenePlayer`** renders a `SceneRunner`: the stage, dialogue and custom scenes with no menus, for games that bring their own structure and UI.

## GamePlayer

```tsx
import { GamePlayer, useGameSession } from "@threeframe/engine";
import { loadGamePackage } from "@threeframe/game";

const pkg = await loadGamePackage("/games/harbor.zip");

function Game() {
  const session = useGameSession(pkg); // created once per package, disposed on unmount
  return <GamePlayer session={session} dialogue={{ speed: 40 }} />;
}
```

The player preloads every character sprite and image backdrop in the package (with a progress screen), then shows the title screen. It renders the session's stage, animating every change toward the target state:

- Backdrops cross-fade (images, solid colors and gradients).
- Characters fade or slide in and out, move, tint, and animate. Skins, attachments and animations the sprite doesn't have are skipped with a warning, so a typo never crashes the game.
- Camera pan, zoom and shake; full-screen fades and flashes; a vignette; GPU particle weather (`rain`, `snow`, `dust`, `petals`, `fireflies`, `embers`, or your own via `weatherPresets`).
- Music and sound effects play from the package.

Dialogue uses `InkDialogue` with the manifest's `dialogue` options, then the `dialogue` prop; speakers default to the characters' names and colors.

The DOM layer has a title screen (continue, new game, load, credits), a HUD of variables marked `hud`, a menu button and Escape menu (resume, save, load, quit), save/load slots (autosave, overwrite, delete, export and import save files), level-complete cards, game over (retry level, load, title), a credits roll and an end screen. Space/Enter advance and 1–9 choose.

Customize it with:

- `ui`: replace any screen (`Title`, `PauseMenu`, `SaveLoad`, `LevelComplete`, `GameOver`, `Credits`, `Complete`, `Hud`, `MenuButton`), or pass `null` to drop one. Each screen gets `{ session, snapshot, labels, menu, openMenu, onError }`; the defaults are exported.
- `labels`: every string, for localization (`defaultGameLabels`).
- CSS variables on `.tf-game` (`--tf-game-accent`, `-bg`, `-fg`, `-muted`, `-card`, `-border`, `-font`, `-title-font`); `unstyled` drops the built-in stylesheet so your CSS owns the `tf-game-*` classes.
- `effects`: renderers for custom one-shot effect types queued by custom directives. Each gets `{ effect, width, height, done }`.
- `children` (R3F nodes inside the stage camera), `overlay` (DOM nodes over it), `audio` (`{ muted, volume }` or `false`), `keyboard`, `paused`, `store`, `onWarning`.

For a different interface entirely, use [`ScenePlayer`](#sceneplayer) with `session.runner`, or the pieces: `StageView` (stage renderer for a `world` and its file `source`, inside a `SceneCanvas`; `StageActors` exposes its live sprites), `CharacterSprite`, `CustomSceneView` and `CustomSceneOverlay`, `Weather`, `useGameSnapshot(session)`, `useRunnerSnapshot(runner)`, `useSaveSlots(store)`, `useStageAudio(pkg, stage)`, `gameAssets(pkg)` and `stageAssets(world, source)` (asset descriptors for every sprite and image backdrop, cached per world) and `Tween`.

To draw a manifest's sprite somewhere other than its stage (a character viewer, a dress-up screen), `spriteViewAssets(sprite, { skin, colors, source })` gives every one of its views in turning order, as `{ name, asset, flip }` for a `SpineSprite`. `spriteAsset(sprite, options, view)` gives one.

See the [root quick start](../../README.md#your-first-game) for a working definition.

### Custom scenes

`defineCustomScene` adds what a custom scene draws to its headless type (see `@threeframe/game`'s custom scenes): `Component` renders in the canvas inside the stage camera (above the cast; shake and zoom apply), `Overlay` renders DOM over it, in a layer that fills the player and passes pointer events through, so its own controls set `pointer-events: auto` (`GamePlayer`'s stylesheet does that for buttons and form fields). Inside a `StageFrame`, a `StageLayer` lays the overlay out in design pixels. Register definitions with the session; the player renders whichever scene is running.

```tsx
const lockpick = defineCustomScene<{ pins: number }>({
  id: "lockpick",
  props: { pins: { type: "number", default: 4, min: 1, max: 8 } },
  outcomes: ["won", "lost"],
  externals: ["reveal_pin()"],
  knots: ["intro", "hint"],
  Component({ props, scene }) {
    const [picks, setPicks] = scene.useVariable<number>("picks"); // game state, reactive
    const [lock, setLock] = scene.useSaved("lock", () => newLock(props.pins)); // saved and shared
    const ada = scene.useCharacter("ada"); // directives plus her live sprite: ada.actor()
    scene.useExternal("reveal_pin", () => setLock(reveal(lock)));
    useEffect(() => void scene.dialogue("intro"), []);
    async function fail() {
      setPicks(picks - 1);
      ada.play("gasp", { loop: false });
      scene.directive("shake", [], { strength: 8 });
      if (picks <= 1) scene.complete("lost");
      else await scene.dialogue("hint"); // a full conversation, choices included
    }
    return <LockMeshes lock={lock} paused={scene.paused || scene.talking} onFail={fail} />;
  },
  Overlay: ({ scene }) => <button onClick={() => scene.complete("lost")}>Give up</button>,
});

const session = useGameSession(pkg, { customScenes: [lockpick] });
```

Both parts get `{ props, scene }`. The scene context has `paused` (menus) and `talking` (a conversation has the input), `dialogue`, `say`, `directive`, `wait`, `complete`, variables (`useVariable`, `getVariable`, `setVariable`), scene state shared by both parts (`useSceneState`, or `useSaved` to include it in saves; `restored` says the scene resumed from one), `useExternal`, `useCharacter`, `asset.texture/json/text(path)` descriptors for `useAsset`, and the stage size. Nested components reach it with `useCustomScene()`; `<SceneCharacter id x y animation />` draws a manifest character the scene positions itself.

Keyboard: Space/Enter and number keys go to a conversation while one is on screen, and otherwise reach the scene. The DOM overlay ignores pointer events except on buttons, inputs, links and `[data-interactive]`, so the canvas below stays clickable. A component that throws shows the error screen, whose Retry restarts the scene.

## ScenePlayer

`ScenePlayer` draws a `SceneRunner` (see `@threeframe/game`): the stage in a `SceneCanvas` that fills its parent, the dialogue box for the running scene's story, and a custom scene's canvas and DOM parts. It has no title screen, menus, HUD or saves, so the host builds its own interface around it, typically in a `StageFrame` from `@threeframe/core` with `StageLayer`s of DOM in design pixels over the canvas.

```tsx
import { AssetProvider, StageFrame, StageLayer } from "@threeframe/core";
import { ScenePlayer, StageActors } from "@threeframe/engine";

const actors = new StageActors(); // live sprites, e.g. for bone anchors over characters

<AssetProvider store={store}>
  <StageFrame width={1280} height={720}>
    <ScenePlayer runner={runner} store={store} actors={actors} dialogue={{ preset: "visualNovel" }}>
      {/* R3F nodes inside the stage camera */}
    </ScenePlayer>
    <StageLayer>{/* HUD, markers, a phone… in design pixels */}</StageLayer>
  </StageFrame>
</AssetProvider>;
```

Sprites and image backdrops load through `store` from `source` (plain URLs by default); share the host's store so assets it preloaded with `stageAssets(world, source)` are reused. `dialogue` takes `InkDialogue` options over a layout scaled to the world's design size, with speakers from its characters. In a story scene a click anywhere on the stage advances (`clickAnywhere`, on by default here; pass `false` for the box alone); in a custom scene, whose own objects take clicks, only one on the box does. `hideDialogue`, `paused`, `ready` (draws only the background until true), `effects`, `dialogueRef` (for keyboard input), `hideCustom`, `curtain`, `onSceneError`, `onError` and `onWarning` complete it. `GamePlayer` is a `ScenePlayer` of `session.runner` plus menus.

### Transitions

The player draws the runner's [transitions](../game/README.md#transitions). While a curtain is up the dialogue box is hidden (so a new scene's first line types once it's visible), a custom scene gets `scene.paused`, and a scene that just ended keeps drawing, frozen, until the curtain covers it. Once the screen is covered, the player keeps it covered until the new stage's backdrop and visible sprites have loaded through `store`, for up to 6 s.

`SceneCurtain` is the curtain itself: a DOM layer that fills its parent, fades in step with the runner, shows the caption while covered, and takes pointer events while it's up. The caption fades in and stays for the transition's `hold` on its time on screen, frame by frame, and the curtain stays covered until it has (`holdCurtain`). So a page that stalls while it loads, as it often does on the first scene, doesn't eat the caption or freeze it half faded in. `ScenePlayer` renders one over its canvas. To cover your own DOM too, such as a HUD or a phone in `StageLayer`s, pass `curtain={false}` and render `SceneCurtain` after them:

```tsx
<StageFrame width={1280} height={720}>
  <ScenePlayer runner={runner} store={store} curtain={false} />
  <StageLayer>{/* HUD */}</StageLayer>
  <SceneCurtain runner={runner} captionClassName="caption" />
  {menuOpen && <StageLayer>{/* a menu, over the curtain */}</StageLayer>}
</StageFrame>
```

It takes `className` and `style`, and `captionClassName` (which drops the default caption look) and `captionStyle`. `renderCaption` draws the caption's text as you like, inside the caption element, which still fades it: `renderCaption={(text) => <Title text={text} />}` can split a place from a time and style each part. The curtain doesn't block keys: check `runner.getSnapshot().curtain` in your handlers. `GamePlayer` puts it over its stage and HUD and under its menus, and ignores play keys while it's up.
