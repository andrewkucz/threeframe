# @threeframe/core

Shared loading and 2D scene primitives. Requires React, Three, and React Three Fiber.

## Asset ownership

```tsx
const background = textureAsset("/garden.webp");
const store = new AssetStore();
await store.preload([background]);

<AssetProvider store={store}>
  <SceneCanvas width={1280} height={720} fit="contain">
    <Suspense fallback={null}>
      <Backdrop asset={background} fit="cover" />
    </Suspense>
  </SceneCanvas>
</AssetProvider>;

// After every consumer has unmounted:
store.dispose();
```

`useOwnedAssetStore()` owns/disposes a store for a React component, including StrictMode effect replay. `AssetProvider` does **not** dispose externally supplied stores. `useAsset(asset)` reads through Suspense; add an error boundary for failed reads. `useAssetProgress(store)` subscribes to a cached snapshot with `total`, `loaded`, `failed`, `progress`, and per-key entries. Progress is completed logical assets, not bytes; a Spine asset includes its atlas pages.

`load(asset)` deduplicates by key; `preload(assets)` starts independent loads together, waits for all to settle, and rejects with an `AggregateError` if anything failed. `retryFailed()` evicts failures only. After retry, call load/preload again or remount the Suspense consumer. `dispose()` aborts fetches and releases resources, including results that arrive late. A disposed store cannot be reused. Live resources are retained until store disposal so another consumer cannot lose a shared texture.

Built-in factories: `textAsset(url)`, `jsonAsset<T>(url)`, `textureAsset(url)`, `fontAsset(family, url, descriptors?)`. URLs may be relative, absolute, or cross-origin with the appropriate server CORS configuration. Custom assets use:

```ts
const audioBuffer: Asset<AudioBuffer> = {
  key: "audio:wind:v1", // include options/version; equal keys mean equal assets
  load: async (signal) => {
    const response = await fetchAsset("/wind.ogg", signal);
    return audioContext.decodeAudioData(await response.arrayBuffer());
  },
};
```

## File sources

Every factory takes an optional `FileSource` as its last argument, a read-only file system the asset loads from instead of plain URLs: `textAsset(path, source)`, `jsonAsset(path, source)`, `textureAsset(path, source)`, `fontAsset(family, path, descriptors, source)`. The source's `id` is part of each asset key.

```ts
import { memorySource, subSource, textureAsset, urlSource } from "@threeframe/core";

const folder = urlSource("/games/harbor/"); // files under a base URL
const files = memorySource({ "art/bg.png": blob, "notes.txt": "hi" }); // mutable, in memory
const art = subSource(files, "art"); // a folder of another source
textureAsset("bg.png", art);
```

A `FileSource` is `{ id, fetch(path, signal?) => Promise<Response>, list?() }`, so archives, IndexedDB, or a bundler's asset map fit the same shape. `httpSource` is the default. `memorySource` adds `files`, `write`, `remove` and `readText`; change its `id` (create a new one) when cached assets should notice changed contents. Path helpers: `normalizePath`, `joinPath`, `dirname`, `contentType`, `toBlob`.

## Scene primitives

- `SceneCanvas`: R3F `Canvas` props plus every `Camera2D` prop and `background` (clear color; omit for a transparent canvas). Defaults to a flat, orthographic, 1280×720 scene with DPR capped at 2. Use the continuous render loop when animating Spine.
- `Camera2D`: design `width`/`height`, `fit: 'contain' | 'cover'`, `zoom` (multiplies the fitted scale), `center: [x, y]` (pan), and `near`/`far` (0.1/2000; the camera sits midway so z = 0 is visible). Installs its camera and restores the previous camera on unmount.
- `Backdrop`: texture asset, bounds `width`/`height`, `fit: 'cover' | 'contain' | 'stretch' | 'none'`, `scale`, `align: [x, y]` (-1…1: which part survives a cover crop, or where a contained image sits), `offset: [x, y]`, `opacity`, `tint`, `flipX`/`flipY`, `z` (default -100), and `renderOrder`. `layoutBackdrop(image, options)` is the same math as a pure function. A containing camera naturally clips cover overflow.
- `CanvasPanel`: a native scene plane painted with `draw(context, width, height)`, with mesh props, dimensions, `resolution` (default 2), `opacity`, `pixelated` (nearest-neighbor sampling), and `depthTest` (false: always on top). Textures dispose on unmount and reuse their canvas between draws; callers decide pointer semantics.
- `wrapText`, `paginateText`, `graphemes`, `revealStops`: pure layout utilities. Wrapping takes an explicit measurement function, so tests and renderers can use consistent font metrics. A grapheme wider than a whole line is placed intact on its own line.

Font assets are registered with `document.fonts` before preloading finishes. Dialogue uses the same family name for measurement and drawing. Preloading avoids font swaps; dialogue also responds to browser `loadingdone` events.

## Projecting onto the canvas

`projectToCanvas(point, camera, size)` maps a world-space point to CSS pixels from the canvas's top-left corner, with `visible` false outside the canvas or the camera's depth range. Inside a `Canvas`, `useCanvasProjection(points, onFrame)` projects named points (read fresh every frame, so animated objects work) and calls `onFrame` after each frame, for DOM overlays that follow scene content. `objectPointToWorld(object, x, y)` turns a point in an object's local space into world space.

## Stage-locked overlays

DOM over the canvas (dialogue, menus, a HUD, a phone) usually wants the stage's design units, not CSS pixels. `StageFrame` is a box (filling its parent by default) that a `SceneCanvas` and any number of `StageLayer`s share. It measures itself and fits the design area exactly the way `Camera2D` does, and each `StageLayer` is a `width` × `height` design-pixel box scaled and placed over that area, so its children are laid out in design pixels:

```tsx
<div style={{ width: "100vw", height: "100vh" }}>
  <StageFrame width={1280} height={720} fit="contain">
    <SceneCanvas width={1280} height={720}>
      {/* … */}
    </SceneCanvas>
    <StageLayer>
      <button style={{ position: "absolute", right: 24, bottom: 24, pointerEvents: "auto" }}>
        Menu
      </button>
    </StageLayer>
  </StageFrame>
</div>
```

- Layers have `pointer-events: none` so clicks reach the canvas; give interactive children `pointer-events: auto`. The scale is available to CSS as `--tf-stage-scale` (for example, to keep a hairline border at one device pixel). Layers render nothing until the frame is measured, and later layers draw above earlier ones.
- With `contain`, content placed outside the design box shows in the letterbox margins; with `cover`, the frame crops (it clips overflow by default).
- `useStageFrame()` returns the fit (`scale`, `left`, `top`, `width`, `height`, `viewport`, `design`, `ready`) and converters: `toDesign(clientX, clientY)` for pointer events, `canvasToDesign(point)` for canvas points such as `projectToCanvas` results and bone anchors, and `designToCanvas(point)`.
- The same math as pure functions: `fitStage(viewport, design, fit)`, `canvasToDesign`, `designToCanvas`, `clientToDesign(clientX, clientY, rect, fit)`, and `worldToDesign`/`designToWorld` between an unpanned, unzoomed scene's world units (origin at the center, y up) and design units (origin at the top-left, y down).
- Layers scale with CSS `zoom` by default (`scaling="zoom"`), so the browser lays them out at their final size: text, borders and box edges land on whole device pixels and stay crisp at any scale. A layer scaled with a transform instead (`scaling="transform"`) is laid out in design pixels and then scaled, so at a fractional scale (any window that isn't exactly the design size) every baseline and edge falls between device pixels and text comes out soft. Measuring works the same either way: `getBoundingClientRect` gives on-screen pixels, while `offsetWidth`, `clientWidth` and scroll positions give design pixels. Under `zoom`, text is shaped at its final size, so a line can wrap a hair differently than at the design size. Browsers without standard `zoom` (`supportsStandardZoom()`, measured once) get the transform. The layer's element carries the scaling in use as `data-scaling`, and `stageLayerStyle(fit, design, scaling)` gives its placement style.
- Keep content in a layer upright and still where it should be sharp: a rotated element's text can't sit on the pixel grid either, and an element with a running transform animation (or `will-change: transform`) can be drawn from a cached bitmap until it stops.
- The canvas's camera zoom and pan, shake and post effects don't move layers.

## Hit zones

`ZoneShape` is a circle (`{ kind: "circle", x, y, r }`) or a capsule (`{ kind: "capsule", ax, ay, bx, by, r }`), in any one 2D space. `hitTestZones(zones, point, { snap, accept, priority })` returns the zone under a point, or the nearest one within `snap` as a magnet, with its signed `distance`, `inside`, and `snap`, the nearest point of its core. Zones the point is inside win over zones it's only near; among those, `priority` and then the closest core win, so a small zone over a big one wins near its own center. `zoneDistance`, `zoneCore` and `zoneCenter` are the underlying geometry.

`projectZoneToCanvas(zone, camera, size)` maps a world-space `WorldZone` onto the canvas, and `useCanvasZones(zones, onFrame)` does it every frame inside a `Canvas`, for zones that follow scene objects.
