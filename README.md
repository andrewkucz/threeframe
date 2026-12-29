# Threeframe

A composable 2D narrative game toolkit for React Three Fiber, Ink, and Spine. The demo is an interactive documentation app with live examples for GamePlayer, DialogueBox / InkStory, SpineSprite, and scenes / assets.

## Run the playground

```sh
vp install
vp run dev
```

Open http://localhost:5173. Click dialogue to reveal/advance, or focus the player and use Space/Enter. Number keys choose an option after the passage finishes. Controls update the preview and copyable JSX together. Each page includes setup files and a prop reference with types, defaults, and descriptions. Ink editors, event logs, and loading experiments sit in expandable panels. Save/restore uses this browser's local storage.

```sh
vp check             # formatting, lint, and type checking
vp test              # package and example-generation regression tests
vp run build         # all five libraries (ESM + declarations), then the demo
vp run ready         # all of the above
```

Node 22.18+ and Vite+ are required. `vp run dev` invokes the workspace script; `vp dev` is the separate built-in command. Workspace development resolves each package's source through the `development` export condition. Normal package imports resolve built ESM. Source is included in package artifacts so both conditions work outside the workspace.

## Packages

| Package                                           | Responsibility                                               | Main exports                                                                           |
| ------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| [`@threeframe/core`](packages/core/README.md)     | Asset ownership, loading, orthographic scenes, measured text | `AssetStore`, `AssetProvider`, `SceneCanvas`, `Camera2D`, `Backdrop`, `CanvasPanel`    |
| [`@threeframe/ink`](packages/ink/README.md)       | Ink runtime, state, native scene dialogue                    | `InkStory`, `InkController`, `InkProvider`, `InkDialogue`, `DialogueBox`, `compileInk` |
| [`@threeframe/spine`](packages/spine/README.md)   | Spine 4.3 assets and independent animated sprites            | `spineAsset`, `SpineSprite`                                                            |
| [`@threeframe/game`](packages/game/README.md)     | Headless game packages, levels, scenes, directives, saves    | `loadGamePackage`, `GameSession`, `SaveStore`, `parseDirective`, `lintScript`          |
| [`@threeframe/engine`](packages/engine/README.md) | Complete game loading and playback                           | `GamePlayer`, `ScenePlayer`, `StageView`, `defineCustomScene`                          |

The dependency direction is `core → ink/spine → game → engine` (`game` depends on `core` and `ink` only, and renders nothing). Each layer can be used independently. React 19, R3F 9, and Three 0.184 are the shared peers. Spine is pinned to 4.3.13; its declared Three peer range excludes 0.185 and newer.

## Your first game

The package names below are local workspace packages. They are not published to npm by this repository.

A game is a folder with a `game.json` at its root. Put this one in `public/games/my-story/`, beside the Spine export and image it names:

```json
{
  "format": "threeframe.game",
  "formatVersion": 1,
  "id": "my-story",
  "title": "A new beginning",
  "state": { "variables": { "courage": { "type": "number", "default": 0 } } },
  "characters": {
    "hero": {
      "name": "Ada",
      "color": "#eabd78",
      "sprite": { "skeleton": "hero/hero.json", "atlas": "hero/hero.atlas" },
      "animation": "idle",
      "scale": 0.6,
      "y": -190
    }
  },
  "backdrops": { "garden": { "type": "image", "image": "garden.webp" } },
  "levels": [
    {
      "id": "one",
      "title": "The garden",
      "scenes": [
        {
          "id": "garden",
          "script": "garden.ink",
          "backdrop": "garden",
          "cast": [{ "id": "hero", "at": "center" }]
        }
      ]
    }
  ],
  "dialogue": { "preset": "storybook" }
}
```

`garden.ink`:

```ink
The garden is quiet. # speaker:hero
* [Take a step forward.]
    ~ courage += 1
    >>> anim hero walk
    A new adventure begins. # speaker:hero
    -> END
* [Stay a little longer.]
    Some things are worth waiting for. # speaker:hero
    -> END
```

Then load it and play it:

```tsx
import { GamePlayer, useGameSession } from "@threeframe/engine";
import { loadGamePackage, type GamePackage } from "@threeframe/game";
import { use } from "react";

// Outside render, so it loads once. Render MyGame inside a <Suspense>.
const pkg = loadGamePackage("/games/my-story/");

export function MyGame() {
  return <Player pkg={use(pkg)} />;
}

function Player({ pkg }: { pkg: GamePackage }) {
  const session = useGameSession(pkg);
  return <GamePlayer session={session} dialogue={{ speed: 36 }} />;
}
```

Keep the package's identity stable: a new one starts a new session. For a game with its own structure and interface, use `ScenePlayer` (see the [engine README](packages/engine/README.md#sceneplayer)).

## Rendering and composition

The default design space is **1280 × 720**, centered at `(0, 0)`, with positive Y up and positive Z toward the camera. `Camera2D` adapts the orthographic frustum to the container; the scene uses design units independent of device pixels. `GamePlayer` maintains its design aspect ratio.

Dialogue and choice buttons are native Three meshes with canvas textures. Font metrics determine wrapping and pagination, and Unicode graphemes stay intact during reveal. Text updates are isolated inside the dialogue component; Spine updates its own mesh in `useFrame` without React state changes on every animation frame. Assets are shared; skeletons, animation state, and mesh geometry are per character. Canvas text redraws reuse the same backing surface.

Children of `GamePlayer` and `ScenePlayer` are **R3F scene nodes** inside the stage camera. Add interactive meshes, effects, or custom stage components there. For a minigame with its own state, dialogue and outcomes, define a [custom scene](packages/engine/README.md#custom-scenes).

## Story state and supported Ink features

The runtime is inkjs, including choices, knots/stitches/diverts, conditions, variables, lists, functions, tunnels, threads, visit counts, and external functions. `InkController.story` exposes the complete runtime for advanced flows and APIs; call `controller.refresh()` after directly mutating it. Use `configureStory` to bind external functions **before** playback begins.

Scripts direct the stage with directives (`>>> show hero from=left`, or as a tag: `# show hero`), and a `speaker:id` tag says whose line it is. Unknown ones are skipped with a warning. These are presentation conventions, not additions to the Ink language. The [game README](packages/game/README.md#scripts-and-directives) lists them all.

A session's saves contain versioned Ink state, the displayed passage, game variables and progress, and the stage. They only load into the game with the same id. Presentation props such as fonts are application preferences and are not saved.

## Current scope

This is a browser/WebGL narrative engine. Rich inline markup, localization catalogs, physics, arbitrary scene-transition timelines, and editor tooling are extension points. Standard text layout is left aligned; applications needing advanced bidirectional typography should supply a custom dialogue renderer. Browser font loading is supported; raw Ink `INCLUDE` resolution needs compiler options or precompilation. `GamePlayer` provides keyboard controls and DOM menus, but dialogue is canvas text, which screen readers can't read: a host that needs to can announce the runner's current passage in a live region.

Use compiled Ink JSON in shipped games to avoid loading the authoring compiler. The compiler and optional demo workshops load in separate chunks. The Three renderer, Spine runtime, and Ink runtime still make the demo a substantial download; no claim is made that this is a minimal mobile bundle.

## References and assets

- [React Three Fiber documentation](https://r3f.docs.pmnd.rs/getting-started/introduction)
- [Three.js documentation](https://threejs.org/docs/)
- [Ink writing guide](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md)
- [InkJS](https://github.com/y-lohse/inkjs)
- [Spine runtimes](https://github.com/EsotericSoftware/spine-runtimes)
- [Third-party asset notices](THIRD_PARTY_NOTICES.md)

The demo's Spineboy JSON, binary, atlas, and texture are Esoteric Software's Spineboy 4.3 example exports (see `THIRD_PARTY_NOTICES.md`). The earlier `/Users/andrew/dev/r3f2dge` implementation informed the review, but these packages have their own APIs and loaders. The demo's SVG scenery is local, editable assets.
