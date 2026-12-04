import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from "react";

export interface StageSize {
  width: number;
  height: number;
}
export type StageFitMode = "contain" | "cover";

/** Where the design area sits in a viewport: its scale and its offset, in CSS pixels. */
export interface StageFit {
  /** CSS pixels per design unit. */
  scale: number;
  /** Offset of the design area's top-left corner from the viewport's; negative when cropped. */
  left: number;
  top: number;
  /** Size of the design area in CSS pixels. */
  width: number;
  height: number;
}

/**
 * Fits a design area into a viewport the way `Camera2D` does (same scale, centered), so DOM laid
 * out in design units lines up with a `SceneCanvas` filling the same viewport. `contain`
 * letterboxes; `cover` fills and crops. An empty viewport gets scale 1, like the camera.
 */
export function fitStage(
  viewport: StageSize,
  design: StageSize,
  fit: StageFitMode = "contain",
): StageFit {
  if (!(design.width > 0 && design.height > 0 && Number.isFinite(design.width * design.height)))
    throw new Error("A stage's design size must be positive.");
  const scale =
    (fit === "contain" ? Math.min : Math.max)(
      viewport.width / design.width,
      viewport.height / design.height,
    ) || 1;
  const width = design.width * scale;
  const height = design.height * scale;
  return {
    scale,
    left: (viewport.width - width) / 2,
    top: (viewport.height - height) / 2,
    width,
    height,
  };
}

export interface Point2D {
  x: number;
  y: number;
}

/**
 * A point on a canvas filling the viewport (CSS pixels from its top-left, as `projectToCanvas` and
 * bone anchors give) in design units: x right and y down from the design area's top-left.
 */
export function canvasToDesign(point: Point2D, fit: StageFit): Point2D {
  return { x: (point.x - fit.left) / fit.scale, y: (point.y - fit.top) / fit.scale };
}
/** A design-unit point in CSS pixels from the viewport's top-left. */
export function designToCanvas(point: Point2D, fit: StageFit): Point2D {
  return { x: point.x * fit.scale + fit.left, y: point.y * fit.scale + fit.top };
}
/** A pointer's client coordinates in design units, given the viewport element's client rect. */
export function clientToDesign(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number },
  fit: StageFit,
): Point2D {
  return canvasToDesign({ x: clientX - rect.left, y: clientY - rect.top }, fit);
}
/**
 * A world point of an unpanned, unzoomed `Camera2D` scene (origin at the center, y up) in design
 * units (origin at the top-left, y down).
 */
export function worldToDesign(point: Point2D, design: StageSize): Point2D {
  return { x: point.x + design.width / 2, y: design.height / 2 - point.y };
}
/** The inverse of `worldToDesign`. */
export function designToWorld(point: Point2D, design: StageSize): Point2D {
  return { x: point.x - design.width / 2, y: design.height / 2 - point.y };
}

export interface StageFrameValue extends StageFit {
  /** False until the frame has been measured; layers render nothing until then. */
  ready: boolean;
  design: StageSize;
  fitMode: StageFitMode;
  /** The frame's own size in CSS pixels. */
  viewport: StageSize;
  /** A pointer's client coordinates (e.g. `event.clientX`) in design units. */
  toDesign(clientX: number, clientY: number): Point2D;
  /** A canvas point (CSS pixels, as `projectToCanvas` gives) in design units. */
  canvasToDesign(point: Point2D): Point2D;
  /** A design-unit point in CSS pixels from the frame's top-left. */
  designToCanvas(point: Point2D): Point2D;
}

const FrameContext = createContext<StageFrameValue | null>(null);

/** The enclosing `StageFrame`'s fit and coordinate converters. */
export function useStageFrame(): StageFrameValue {
  const frame = useContext(FrameContext);
  if (!frame) throw new Error("useStageFrame must be used inside a StageFrame.");
  return frame;
}

export interface StageFrameProps extends Omit<ComponentProps<"div">, "children"> {
  /** Design size, matching the `SceneCanvas` inside. Defaults to 1280 × 720. */
  width?: number;
  height?: number;
  fit?: StageFitMode;
  children?: ReactNode;
}

/**
 * A box (filling its parent by default) that a `SceneCanvas` and `StageLayer`s share: it measures
 * itself and fits the design area the way the canvas camera does, so DOM in its layers is laid out
 * in the stage's design units. Put the canvas first, then the layers, which draw above it.
 */
export function StageFrame({
  width = 1280,
  height = 720,
  fit = "contain",
  style,
  children,
  ...props
}: StageFrameProps) {
  const element = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<StageSize | null>(null);
  useLayoutEffect(() => {
    const node = element.current;
    if (!node) return;
    const measure = (next: StageSize) =>
      setViewport((current) =>
        current && current.width === next.width && current.height === next.height ? current : next,
      );
    const rect = node.getBoundingClientRect();
    measure({ width: rect.width, height: rect.height });
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) =>
      measure({ width: entry.contentRect.width, height: entry.contentRect.height }),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const value = useMemo<StageFrameValue>(() => {
    const design = { width, height };
    const size = viewport ?? { width: 0, height: 0 };
    const fitted = fitStage(size, design, fit);
    return {
      ...fitted,
      ready: viewport !== null,
      design,
      fitMode: fit,
      viewport: size,
      toDesign: (clientX, clientY) =>
        clientToDesign(
          clientX,
          clientY,
          element.current?.getBoundingClientRect() ?? { left: 0, top: 0 },
          fitted,
        ),
      canvasToDesign: (point) => canvasToDesign(point, fitted),
      designToCanvas: (point) => designToCanvas(point, fitted),
    };
  }, [viewport, width, height, fit]);
  return (
    <div
      ref={element}
      style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden", ...style }}
      {...props}
    >
      <FrameContext.Provider value={value}>{children}</FrameContext.Provider>
    </div>
  );
}

export type StageLayerProps = ComponentProps<"div">;

/**
 * A DOM layer exactly the stage's design size, scaled and placed over the design area, so its
 * children are laid out in design pixels (a 1280 × 720 stage is a 1280 × 720 box). The layer lets
 * pointer events through to the canvas; give interactive children `pointer-events: auto`. The
 * scale is available to CSS as `--tf-stage-scale`. Renders nothing until the frame is measured.
 */
export function StageLayer({ style, children, ...props }: StageLayerProps) {
  const frame = useStageFrame();
  if (!frame.ready) return null;
  const layout: CSSProperties & Record<"--tf-stage-scale", number> = {
    position: "absolute",
    left: 0,
    top: 0,
    width: frame.design.width,
    height: frame.design.height,
    transform: `translate(${frame.left}px, ${frame.top}px) scale(${frame.scale})`,
    transformOrigin: "0 0",
    pointerEvents: "none",
    "--tf-stage-scale": frame.scale,
  };
  return (
    <div style={{ ...layout, ...style }} {...props}>
      {children}
    </div>
  );
}
