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
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { CustomSceneOverlay, CustomSceneView } from "./custom";
import { StageActors, StageView, type StageViewProps } from "./StageView";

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
   * character names and colors.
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
      },
      resolveDialoguePreset(preset) as SceneDialogueOptions,
      { speakers },
      own,
    );
  }, [dialogue, speakers, width, height]);

  const { controller, scene } = snapshot;
  const custom = scene && !hideCustom ? snapshot.custom : null;
  // Custom scenes show their conversations one at a time; story scenes show their whole story.
  const talk = snapshot.custom ? snapshot.custom.talk : controller;
  const talkKey = snapshot.custom
    ? `custom:${snapshot.custom.handle.id}:${snapshot.custom.talkId}`
    : `${controller?.storyId}:${controller?.flow ?? ""}:${String(scene?.id)}`;
  const report = (error: Error) => onSceneError?.(error);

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
                      paused={paused}
                      actors={actors}
                      onError={report}
                    />
                  )}
                  {children}
                </StageView>
                {scene && talk && snapshot.stage.dialogue.visible && !hideDialogue && (
                  <InkDialogue
                    key={talkKey}
                    {...dialogueOptions}
                    controller={talk}
                    ref={dialogueRef}
                    paused={paused}
                    onError={onError}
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
          paused={paused}
          actors={actors}
          onError={report}
          store={store}
        />
      )}
    </>
  );
}
