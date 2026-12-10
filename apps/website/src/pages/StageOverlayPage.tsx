import {
  AssetProvider,
  Backdrop,
  SceneCanvas,
  StageFrame,
  StageLayer,
  useOwnedAssetStore,
  useStageFrame,
  type StageFitMode,
  type StageLayerScaling,
} from "@threeframe/core";
import {
  SpineBoneAnchors,
  SpineSprite,
  useSpineSnapshot,
  type SpineSnapshotOptions,
  type SpineSpriteHandle,
} from "@threeframe/spine";
import { Suspense, useRef, useState } from "react";
import { spineboy, valley } from "../demo";
import { CodeBlock, Preview } from "../docs/DocsExample";

const SHAPES = {
  wide: { label: "Wide 21:9", ratio: [21, 9] },
  stage: { label: "Stage 16:9", ratio: [16, 9] },
  tall: { label: "Tall 3:4", ratio: [3, 4] },
} as const;
type Shape = keyof typeof SHAPES;

/** Marks at fixed design coordinates, laid out in the stage's 1280 × 720 design pixels. */
function DesignMarks() {
  const frame = useStageFrame();
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <div className="stage-demo-corner" style={{ left: 0, top: 0 }}>
        0, 0
      </div>
      <div
        className="stage-demo-corner"
        style={{ right: 0, bottom: 0, borderRadius: "12px 0 0 0" }}
      >
        1280, 720
      </div>
      <div className="stage-demo-pin" style={{ left: 640, top: 48 }}>
        Pinned at design (640, 48)
      </div>
      <button
        className="stage-demo-button"
        style={{ right: 32, top: 32 }}
        onPointerMove={(event) => setPointer(frame.toDesign(event.clientX, event.clientY))}
        onPointerLeave={() => setPointer(null)}
      >
        {pointer ? `${Math.round(pointer.x)}, ${Math.round(pointer.y)}` : "Menu"}
      </button>
      <div className="stage-demo-scale">
        scale {frame.scale.toFixed(3)} · offset {Math.round(frame.left)}, {Math.round(frame.top)}
      </div>
    </>
  );
}

/** The canvas plus a layer whose bubble follows the character's head through bone anchors. */
function DemoStage({ scaling }: { scaling: StageLayerScaling }) {
  const frame = useStageFrame();
  const latest = useRef(frame);
  latest.current = frame;
  const sprite = useRef<SpineSpriteHandle>(null);
  const bubble = useRef<HTMLDivElement>(null);
  return (
    <>
      <SceneCanvas width={1280} height={720} fit={frame.fitMode}>
        <Suspense fallback={null}>
          <Backdrop asset={valley} />
          <SpineSprite
            ref={sprite}
            asset={spineboy}
            animation="idle"
            position={[-185, -190, 0]}
            scale={0.62}
          />
          <SpineBoneAnchors
            sprite={sprite}
            anchors={{ head: { bone: "head", x: 230 } }}
            onFrame={({ head }) => {
              if (!head || !bubble.current) return;
              const point = latest.current.canvasToDesign(head);
              bubble.current.style.transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -100%)`;
            }}
          />
        </Suspense>
      </SceneCanvas>
      <StageLayer scaling={scaling}>
        <DesignMarks />
        <div ref={bubble} className="stage-demo-bubble">
          Laid out in design pixels
        </div>
      </StageLayer>
    </>
  );
}

const PORTRAITS: { label: string; options: SpineSnapshotOptions }[] = [
  {
    label: "Bounds",
    options: { animation: "idle", crop: { kind: "bounds", padding: 20 }, height: 140 },
  },
  {
    label: "Head",
    options: {
      animation: "idle",
      crop: { kind: "bone", bone: "head", width: 320, height: 320, offset: [40, 120] },
      width: 140,
      height: 140,
    },
  },
  {
    label: "Head, flipped",
    options: {
      animation: "idle",
      flipX: true,
      crop: { kind: "bone", bone: "head", width: 320, height: 320, offset: [40, 120] },
      width: 140,
      height: 140,
    },
  },
  {
    label: "Run at 0.3 s",
    options: {
      animation: "run",
      time: 0.3,
      crop: { kind: "bounds", padding: 20 },
      height: 140,
      background: "#14232c",
    },
  },
];

function Portrait({ options }: { options: SpineSnapshotOptions }) {
  const url = useSpineSnapshot(spineboy, { pixelRatio: 2, ...options });
  return url ? (
    <img src={url} alt="" height={140} className="snapshot-image" />
  ) : (
    <span className="snapshot-pending">Rendering…</span>
  );
}

const usage = `import { SceneCanvas, StageFrame, StageLayer } from "@threeframe/core";
import { useSpineSnapshot } from "@threeframe/spine";

<StageFrame width={1280} height={720}>
  <SceneCanvas width={1280} height={720}>{/* backdrop, sprites */}</SceneCanvas>
  <StageLayer>
    {/* children are laid out in 1280 × 720 design pixels */}
    <button style={{ position: "absolute", right: 32, top: 32, pointerEvents: "auto" }}>Menu</button>
  </StageLayer>
</StageFrame>;

function Portrait() {
  const url = useSpineSnapshot(hero, {
    animation: "idle",
    crop: { kind: "bone", bone: "head", width: 320, height: 320, offset: [40, 120] },
    width: 140,
    height: 140,
  });
  return url && <img src={url} alt="" />;
}`;

export default function StageOverlayPage() {
  const store = useOwnedAssetStore();
  const [shape, setShape] = useState<Shape>("stage");
  const [fit, setFit] = useState<StageFitMode>("contain");
  const [scaling, setScaling] = useState<StageLayerScaling>("zoom");
  return (
    <div className="example-column">
      <Preview
        label="Stage-locked overlay"
        actions={
          <>
            {(Object.keys(SHAPES) as Shape[]).map((key) => (
              <button
                key={key}
                className="small-button"
                aria-pressed={shape === key}
                onClick={() => setShape(key)}
              >
                {SHAPES[key].label}
              </button>
            ))}
            <button
              className="small-button"
              aria-pressed={fit === "cover"}
              onClick={() => setFit(fit === "contain" ? "cover" : "contain")}
            >
              fit: {fit}
            </button>
            <button
              className="small-button"
              aria-pressed={scaling === "transform"}
              onClick={() => setScaling(scaling === "zoom" ? "transform" : "zoom")}
            >
              scaling: {scaling}
            </button>
          </>
        }
        footer={
          <span className="preview-caption">
            The layer's marks sit at fixed design coordinates; the bubble follows a bone anchor.
            Hover the Menu button to read the pointer in design units. Compare the layer's text with
            scaling set to zoom and to transform.
          </span>
        }
      >
        <div
          className="stage-demo-viewport"
          style={{
            aspectRatio: `${SHAPES[shape].ratio[0]} / ${SHAPES[shape].ratio[1]}`,
            maxWidth: `${(520 * SHAPES[shape].ratio[0]) / SHAPES[shape].ratio[1]}px`,
          }}
        >
          <AssetProvider store={store}>
            <StageFrame width={1280} height={720} fit={fit}>
              <DemoStage scaling={scaling} />
            </StageFrame>
          </AssetProvider>
        </div>
      </Preview>
      <Preview label="Snapshots">
        <div className="snapshot-row">
          <AssetProvider store={store}>
            {PORTRAITS.map(({ label, options }) => (
              <figure key={label} className="snapshot-card">
                <Suspense fallback={<span className="snapshot-pending">Loading…</span>}>
                  <Portrait options={options} />
                </Suspense>
                <figcaption>{label}</figcaption>
              </figure>
            ))}
          </AssetProvider>
        </div>
      </Preview>
      <CodeBlock file={{ name: "Example.tsx", source: usage }} />
    </div>
  );
}
