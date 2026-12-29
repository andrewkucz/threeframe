import { AssetProvider, SceneCanvas, type AssetStore, type FileSource } from "@threeframe/core";
import { stageSize, type SceneRunner } from "@threeframe/game";
import {
  InkDialogue,
  mergeDialogueOptions,
  resolveDialoguePreset,
  type DialogueHandle,
  type InkDialogueProps,
  type SpeakerStyle,
} from "@threeframe/ink";
import {
  Suspense,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { stageAssets } from "./assets";
import { SceneCurtain } from "./curtain";
import { CustomSceneOverlay, CustomSceneView } from "./custom";
import { StageActors, StageView, type StageViewProps } from "./StageView";

/** The longest a curtain waits for the new stage's assets before opening anyway, in ms. */
const CURTAIN_LOAD_LIMIT = 6000;

export type SceneDialogueOptions = Omit<
  InkDialogueProps,
  "controller" | "paused" | "initialPlayback"
> & { preset?: string };

/** The runner's current snapshot, re-rendering on every change. */
export function useRunnerSnapshot(runner: SceneRunner) {
  return useSyncExternalStore(runner.subscribe, runner.getSnapshot, runner.getSnapshot);
}

export interface ScenePlayerProps {
  runner: SceneRunner;
  /** Where the runner's world files are; plain URLs by default. */
  source?: FileSource;
  /** Loads sprites and backdrops; share the host's store so preloaded assets are reused. */
  store: AssetStore;
  /**
   * Dialogue presentation over a layout scaled to the design size. Speakers default to the world's
   * character names and colors. A click anywhere on the stage advances a story scene's lines
   * (`clickAnywhere`); in a custom scene, whose own objects take clicks, only one on the box does.
   */
  dialogue?: SceneDialogueOptions;
  /** Hides the dialogue box, e.g. while the host shows its own UI over the stage. */
  hideDialogue?: boolean;
  /** Custom one-shot effect renderers by effect type. */
  effects?: StageViewProps["effects"];
  /** Extra R3F nodes inside the stage camera. */
  children?: ReactNode;
  /** Freezes animation, timers and dialogue input. */
  paused?: boolean;
  /** Draws only the canvas background until true, e.g. while the host preloads. Default true. */
  ready?: boolean;
  /** Receives the live sprites of on-stage characters (bone anchors, hit zones). */
  actors?: StageActors;
  /** The dialogue box, for keyboard input (`advance`, `choose`). */
  dialogueRef?: Ref<DialogueHandle>;
  /** Stops drawing the running custom scene, e.g. after it failed. */
  hideCustom?: boolean;
  /**
   * Draws the runner's curtain over the player during transitions (default). Pass `false` to
   * place a `SceneCurtain` yourself, above DOM layers of your own that it should cover too.
   */
  curtain?: boolean;
  /** A custom scene's component threw. */
  onSceneError?: (error: Error) => void;
  /** The dialogue view failed to render a line. */
  onError?: (error: Error) => void;
  /** Non-fatal stage problems, such as unknown skins or animations. */
  onWarning?: (message: string) => void;
  /** Classes for the canvas wrapper, which fills its parent. */
  className?: string;
  style?: CSSProperties;
}

/**
 * Draws a `SceneRunner`: the stage in a canvas that fills its parent, the dialogue box for the
 * scene's story, and a custom scene's canvas and DOM parts. It has no menus or title screen; put
 * it inside your own UI (or a `StageFrame`), or use `GamePlayer` for packages.
 */
export function ScenePlayer({
  runner,
  source,
  store,
  dialogue,
  hideDialogue = false,
  effects,
  children,
  paused = false,
  ready = true,
  actors: providedActors,
  dialogueRef,
  hideCustom = false,
  curtain: drawCurtain = true,
  onSceneError,
  onError,
  onWarning,
  className,
  style,
}: ScenePlayerProps) {
  const snapshot = useRunnerSnapshot(runner);
  const [ownActors] = useState(() => new StageActors());
  const actors = providedActors ?? ownActors;
  const { world } = runner;
  const { width, height } = stageSize(world);
  const clickAnywhere = !snapshot.custom;

  const speakers = useMemo(() => {
    const result: Record<string, SpeakerStyle> = {};
    for (const [id, character] of Object.entries(world.characters ?? {}))
      result[id] = { name: character.name, ...(character.color && { color: character.color }) };
    return result;
  }, [world]);
  const dialogueOptions = useMemo(() => {
    const { preset, ...own } = (dialogue ?? {}) as SceneDialogueOptions;
    return mergeDialogueOptions<SceneDialogueOptions>(
      {
        width: width * 0.875,
        height: height * 0.292,
        padding: (width * 28) / 1280,
        position: [0, -height * 0.306, 100],
        clickAnywhere,
      },
      resolveDialoguePreset(preset) as SceneDialogueOptions,
      { speakers },
      own,
    );
  }, [dialogue, speakers, width, height, clickAnywhere]);

  const { controller, scene } = snapshot;
  const live = scene && !hideCustom ? snapshot.custom : null;
  // A custom scene that has ended stays on screen, frozen, until a transition's curtain covers it.
  const custom = live ?? (hideCustom ? null : (snapshot.leaving?.custom ?? null));
  // While the curtain is up, play takes no input, and lines wait for the screen to be uncovered.
  const covered = !!snapshot.curtain;
  const customPaused = paused || covered || !live;
  // Custom scenes show their conversations one at a time; story scenes show their whole story.
  const talk = snapshot.custom ? snapshot.custom.talk : controller;
  const talkKey = snapshot.custom
    ? `custom:${snapshot.custom.handle.id}:${snapshot.custom.talkId}`
    : `${controller?.storyId}:${controller?.flow ?? ""}:${String(scene?.id)}`;
  // Whoever's line is typing out plays their talk animation.
  const [typing, setTyping] = useState<string | null>(null);
  const talking = !!(scene && talk && snapshot.stage.dialogue.visible && !hideDialogue && !covered);
  const { onDisplayChange } = dialogueOptions;
  const report = (error: Error) => onSceneError?.(error);

  // Once the curtain has covered the screen, it stays closed until the new stage's backdrop and
  // sprites have loaded, so it never opens on a stage that's still coming in.
  const { stage } = snapshot;
  const holding = snapshot.curtain?.phase === "closed" && ready;
  const needed = useMemo(() => {
    if (!holding) return [];
    const assets = stageAssets(world, source);
    return [
      stage.backdrop.id ? assets.backdrop(stage.backdrop.id) : null,
      ...Object.values(stage.characters)
        .filter((character) => character.visible)
        .map((character) => assets.sprite(character.id, character.view)),
    ].filter((asset) => !!asset);
  }, [holding, world, source, stage.backdrop.id, stage.characters]);
  const neededKey = needed.map((asset) => asset.key).join("\n");
  useEffect(() => {
    if (!needed.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, CURTAIN_LOAD_LIMIT)));
    runner.holdCurtain(
      Promise.race([store.preload(needed).catch(() => {}), limit]).finally(() =>
        clearTimeout(timer),
      ),
    );
  }, [runner, store, neededKey]);

  return (
    <>
      <div
        className={["tf-scene-canvas", className].filter(Boolean).join(" ")}
        style={{ position: "absolute", inset: 0, ...style }}
      >
        <SceneCanvas
          width={width}
          height={height}
          fallback={<div role="alert">WebGL is required.</div>}
        >
          <AssetProvider store={store}>
            {ready && (
              <Suspense fallback={null}>
                <StageView
                  world={world}
                  source={source}
                  stage={snapshot.stage}
                  speaking={talking ? typing : null}
                  paused={paused}
                  effects={effects}
                  onWarning={onWarning}
                  actors={actors}
                >
                  {custom && (
                    <CustomSceneView
                      key={custom.handle.id}
                      runner={runner}
                      source={source}
                      custom={custom}
                      paused={customPaused}
                      actors={actors}
                      onError={report}
                    />
                  )}
                  {children}
                </StageView>
                {talking && (
                  <InkDialogue
                    key={talkKey}
                    {...dialogueOptions}
                    controller={talk}
                    ref={dialogueRef}
                    paused={paused}
                    onError={onError}
                    onDisplayChange={(display) => {
                      setTyping(display.printing ? (talk?.getSnapshot().speaker ?? null) : null);
                      onDisplayChange?.(display);
                    }}
                  />
                )}
              </Suspense>
            )}
          </AssetProvider>
        </SceneCanvas>
      </div>
      {custom && ready && (
        <CustomSceneOverlay
          key={custom.handle.id}
          runner={runner}
          source={source}
          custom={custom}
          paused={customPaused}
          actors={actors}
          onError={report}
          store={store}
        />
      )}
      {drawCurtain && <SceneCurtain runner={runner} />}
    </>
  );
}
