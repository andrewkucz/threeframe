import { hitTestZones, useAsset, type ZoneShape } from "@threeframe/core";
import {
  SpineBoneAnchors,
  SpineBoneZones,
  SpineSprite,
  type BoneZone,
  type SpineSpriteHandle,
} from "@threeframe/spine";
import { useEffect, useMemo, useRef, useState } from "react";
import { spineboy, spineboyBinary } from "../demo";
import { useBackdropPicker } from "../docs/BackdropPicker";
import { Controls, options } from "../docs/Controls";
import { CodeBlock, Disclosure, DocsExample, Preview } from "../docs/DocsExample";
import { code, componentExample, jsx, printValue, sceneHost, sharedAssets } from "../docs/examples";
import { spineControls, spineDefaults, spineProps, spineReference } from "../docs/options";
import { LabScene } from "../LabScene";
import { Icon } from "../ui";

function AnimationCatalog({
  binary,
  onAnimations,
}: {
  binary: boolean;
  onAnimations: (names: string[]) => void;
}) {
  const { data } = useAsset(binary ? spineboyBinary : spineboy);
  useEffect(
    () => onAnimations(data.animations.map((animation) => animation.name)),
    [data, onAnimations],
  );
  return null;
}
/** A bone anchor's live position, written straight to a label's style every frame. */
const ANCHORS = { head: { bone: "head", x: 120 } };
function placeLabel(
  label: HTMLElement | null,
  point: { x: number; y: number; visible: boolean } | undefined,
) {
  if (!label || !point) return;
  label.style.transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -100%)`;
  label.style.opacity = point.visible ? "1" : "0";
}

/** Hit zones on spineboy's bones: a circle on his head, capsules along his limbs. */
const ZONES: Record<string, BoneZone> = {
  head: { at: { bone: "head", x: 110 }, radius: 110 },
  torso: { from: "hip", to: "neck", radius: 80 },
  "front arm": { along: "front-upper-arm", radius: 30 },
  "front thigh": { along: "front-thigh", radius: 45 },
  "front shin": { along: "front-shin", radius: 35 },
  "rear thigh": { along: "rear-thigh", radius: 45 },
  "rear shin": { along: "rear-shin", radius: 35 },
};
const MAGNET = 24;

/** Draws the zones into an SVG and highlights the one the pointer hits, written to the DOM each frame. */
function drawZones(
  svg: SVGSVGElement | null,
  zones: Record<string, ZoneShape & { visible: boolean }>,
  pointer: { x: number; y: number } | null,
) {
  if (!svg) return;
  const hit = pointer && hitTestZones(zones, pointer, { snap: MAGNET });
  svg.replaceChildren(
    ...Object.entries(zones).map(([name, zone]) => {
      const shape = document.createElementNS("http://www.w3.org/2000/svg", "line");
      const [ax, ay, bx, by] =
        zone.kind === "circle"
          ? [zone.x, zone.y, zone.x, zone.y]
          : [zone.ax, zone.ay, zone.bx, zone.by];
      shape.setAttribute("x1", String(ax));
      shape.setAttribute("y1", String(ay));
      shape.setAttribute("x2", String(bx));
      shape.setAttribute("y2", String(by));
      shape.setAttribute("stroke-width", String(zone.r * 2));
      shape.setAttribute("class", hit?.name === name ? "hit" : "");
      return shape;
    }),
  );
  svg.dataset.hit = hit ? `${hit.name}${hit.inside ? "" : " (magnet)"}` : "";
  const readout = svg.nextElementSibling as HTMLElement | null;
  if (readout) readout.textContent = svg.dataset.hit || "Point at him";
}

export default function SpineSpritePage() {
  const ref = useRef<SpineSpriteHandle>(null);
  const label = useRef<HTMLSpanElement>(null);
  const [anchorLabel, setAnchorLabel] = useState(false);
  const [showZones, setShowZones] = useState(false);
  const zoneSvg = useRef<SVGSVGElement>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [settings, setSettings] = useState(spineDefaults);
  const [animations, setAnimations] = useState(["idle", "walk", "run", "jump"]);
  const [events, setEvents] = useState<string[]>([]);
  const binary = settings.format === "binary";
  const stageColor = settings.previewBackground;
  const backdropPicker = useBackdropPicker(stageColor);
  const backdrop = backdropPicker.asset;
  const assets = useMemo(
    () => [binary ? spineboyBinary : spineboy, ...(backdrop ? [backdrop] : [])],
    [binary, backdrop],
  );
  const props = { ...spineProps(settings), position: [0, -270, 0] as [number, number, number] };
  const listener = useMemo(
    () => ({
      start: (entry: { animation: { name: string } | null }) =>
        setEvents((previous) => [`start: ${entry.animation?.name}`, ...previous].slice(0, 5)),
      complete: (entry: { animation: { name: string } | null }) =>
        setEvents((previous) => [`complete: ${entry.animation?.name}`, ...previous].slice(0, 5)),
    }),
    [],
  );
  const specs = spineControls.map((spec) =>
    spec.key === "animation" ? { ...spec, options: options(...animations) } : spec,
  );
  const assetDeclaration = `const spineboy = spineAsset(${printValue({ skeleton: `/assets/spineboy/spineboy-pro.${binary ? "skel" : "json"}`, atlas: "/assets/spineboy/spineboy.atlas", format: binary ? "binary" : "json", transitions: [["run", "idle", ["run-to-idle"]]] })});`;
  const usage = componentExample(
    `import { SpineSprite, spineAsset } from "@threeframe/spine";\n\n${assetDeclaration}`,
    jsx("SpineSprite", { asset: code("spineboy"), ...props }),
  );
  return (
    <div className="docs-layout">
      <div className="example-column">
        <Preview
          label="SpineSprite preview"
          actions={
            <button
              className="text-button"
              onClick={() => ref.current?.play(settings.animation, settings.loop)}
            >
              <Icon name="reset" size={14} />
              Replay
            </button>
          }
          footer={
            <>
              {backdropPicker.picker}
              <span className="preview-caption">Spineboy · Spine 4.3</span>
              <button
                className="small-button"
                onClick={() => {
                  ref.current?.play("jump", false);
                  ref.current?.queue(settings.animation, settings.loop);
                }}
              >
                Queue a jump
                <Icon name="arrow" size={14} />
              </button>
            </>
          }
        >
          <LabScene
            assets={assets}
            background={stageColor}
            overlay={
              <>
                {anchorLabel && (
                  <span ref={label} className="bone-anchor-label">
                    head
                  </span>
                )}
                {showZones && (
                  <div
                    className="bone-zones"
                    onPointerMove={(event) => {
                      const box = event.currentTarget.getBoundingClientRect();
                      pointer.current = { x: event.clientX - box.left, y: event.clientY - box.top };
                    }}
                    onPointerLeave={() => (pointer.current = null)}
                  >
                    <svg ref={zoneSvg} />
                    <span className="bone-zone-readout">Point at him</span>
                  </div>
                )}
              </>
            }
          >
            {backdropPicker.scene}
            <AnimationCatalog binary={binary} onAnimations={setAnimations} />
            <SpineSprite
              ref={ref}
              asset={binary ? spineboyBinary : spineboy}
              {...props}
              listener={listener}
            />
            {anchorLabel && (
              <SpineBoneAnchors
                sprite={ref}
                anchors={ANCHORS}
                onFrame={(points) => placeLabel(label.current, points.head)}
              />
            )}
            {showZones && (
              <SpineBoneZones
                sprite={ref}
                zones={ZONES}
                onFrame={(zones) => drawZones(zoneSvg.current, zones, pointer.current)}
              />
            )}
          </LabScene>
        </Preview>
        <DocsExample
          usage={usage}
          setup={[
            { name: "assets.ts", source: sharedAssets },
            { name: "App.tsx", source: sceneHost({ ...backdropPicker.host, font: false }) },
          ]}
          reference={spineReference}
          note="Put the JSON or binary skeleton, atlas, and atlas images in public/assets/spineboy. The 4.3 runtime requires matching exports. This wrapper provides the canvas and asset cache."
          recipes={[
            {
              name: "Animation tracks",
              source: `const sprite = useRef<SpineSpriteHandle>(null);\n// Pass ref={sprite} to SpineSprite.\nsprite.current?.play("jump", false);\nsprite.current?.queue(${JSON.stringify(settings.animation)}, ${settings.loop});\nsprite.current?.play("shoot", false, 1);\nsprite.current?.clear(1, ${settings.mixDuration});`,
            },
          ]}
        />
        <Disclosure title="Bone anchors">
          <label className="inline-toggle">
            <input
              type="checkbox"
              checked={anchorLabel}
              onChange={(event) => setAnchorLabel(event.target.checked)}
            />
            Label the head bone
          </label>
          <CodeBlock
            file={{
              name: "Follow a bone with DOM",
              source:
                'const sprite = useRef<SpineSpriteHandle>(null);\nconst label = useRef<HTMLSpanElement>(null);\n\n// Inside the canvas, next to <SpineSprite ref={sprite} … />:\n<SpineBoneAnchors\n  sprite={sprite}\n  anchors={{ head: { bone: "head", x: 120 } }}\n  onFrame={({ head }) => {\n    // CSS pixels from the canvas\'s top-left corner.\n    label.current!.style.transform = `translate(${head.x}px, ${head.y}px)`;\n  }}\n/>',
            }}
          />
        </Disclosure>
        <Disclosure title="Hit zones">
          <label className="inline-toggle">
            <input
              type="checkbox"
              checked={showZones}
              onChange={(event) => setShowZones(event.target.checked)}
            />
            Show hit zones and hit-test the pointer
          </label>
          <CodeBlock
            file={{
              name: "Hit-test a character's body",
              source:
                'const sprite = useRef<SpineSpriteHandle>(null);\nconst zones = useRef<Record<string, ZoneShape>>({});\n\n// Inside the canvas, next to <SpineSprite ref={sprite} … />:\n<SpineBoneZones\n  sprite={sprite}\n  zones={{\n    head: { at: { bone: "head", x: 110 }, radius: 110 },\n    torso: { from: "hip", to: "neck", radius: 80 },\n    shin: { along: "front-shin", radius: 35 },\n  }}\n  onFrame={(shapes) => (zones.current = shapes)}\n/>\n\n// On pointer move, in CSS pixels from the canvas\'s top-left corner:\nconst hit = hitTestZones(zones.current, { x, y }, { snap: 24 });\n// hit?.name, hit?.inside, and hit?.snap (the nearest point of its core)',
            }}
          />
        </Disclosure>
        <Disclosure title="Animation events">
          <CodeBlock
            file={{
              name: "Listen to animations",
              source:
                "<SpineSprite\n  asset={spineboy}\n  listener={{\n    complete: (entry) => console.log(entry.animation?.name),\n    event: (_, event) => console.log(event.data.name),\n  }}\n/>",
            }}
          />
          <ol className="event-list">
            {events.map((event, index) => (
              <li key={`${index}-${event}`}>
                <code>{event}</code>
              </li>
            ))}
          </ol>
        </Disclosure>
      </div>
      <Controls
        specs={specs}
        values={settings}
        onChange={(key, value) => setSettings((previous) => ({ ...previous, [key]: value }))}
        collapsible
        onReset={() => {
          setSettings(spineDefaults);
          setEvents([]);
          ref.current?.play("idle", true);
        }}
      />
    </div>
  );
}
