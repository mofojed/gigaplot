import Log from '@deephaven/log';
import { PlotEventEmitter } from '../model/PlotEventEmitter';
import type {
  PlotDataSource,
  SeriesDataRequest,
} from '../model/PlotDataSource';
import {
  PRIMARY_X_AXIS,
  PRIMARY_Y_AXIS,
  boundsEqual,
  getSeriesBounds,
  padBounds,
  unionBounds,
  type Bounds,
  type PlotRange,
  type PlotShape,
  type SeriesData,
  type SeriesDelta,
  type SeriesDescriptor,
} from '../model/PlotTypes';
import type { PlotRenderer, SeriesResolution } from '../renderers/PlotRenderer';
import { type RendererRegistry } from '../renderers/RendererRegistry';
import { defaultRendererRegistry } from '../renderers/defaultRendererRegistry';
import { STALE_STRETCH_THRESHOLD } from '../renderers/pixelGrid';
import {
  fromPlotBounds,
  getDataRange,
  getSeriesScales,
  isLinearScale,
  linearScale,
  toPlotBounds,
  toPlotSeriesData,
  toPlotShape,
  type PlotScale,
  type PlotScales,
} from '../scale/PlotScale';
import { panBounds, zoomBounds } from '../scale/viewportUtils';
import {
  createPlotThemeFromElement,
  plotThemesEqual,
  type PlotTheme,
  type PlotThemeOverrides,
} from '../theme/PlotTheme';
import { observeThemeChanges } from '../theme/observeThemeChanges';
import { AxisPainter, type PlotArea } from './AxisPainter';
import { BarLabelPainter } from './BarLabelPainter';
import { HoverPainter } from './HoverPainter';
import {
  LegendPainter,
  hasColorBar,
  isLegendListed,
  type PlotLegendPosition,
} from './LegendPainter';
import {
  createLegendClickEvent,
  isolateHidden,
  setsEqual,
  toggleHidden,
  type PlotLegendClickEvent,
} from './legendInteraction';
import {
  findHover,
  hoverPointsEqual,
  isTooltipVisible,
  resolveTooltipOptions,
  type PlotHover,
  type PlotHoverPoint,
  type PlotTooltipOptions,
  type ResolvedTooltipOptions,
} from './hover';
import {
  getShapeAxes,
  hasSecondaryAxis,
  normalizeShapeAxes,
  placeAxes,
  type PlacedAxis,
} from './plotAxes';
import {
  SeriesAnimator,
  easeInOutCubic,
  easeOutCubic,
  type Easing,
  interpolateBounds,
  isAnimatedSeriesType,
  resolveAnimationOptions,
  type PlotAnimationOptions,
} from './seriesAnimation';

const log = Log.module('PlotView');

const DEFAULT_VIEWPORT: Bounds = { xMin: 0, xMax: 1, yMin: 0, yMax: 1 };
const ZOOM_STEP = 1.1;
/** Pixels scrolled per line, for wheel events that count lines. */
const WHEEL_LINE_PIXELS = 16;
/**
 * A zoom box this few pixels across or less zooms only along its other
 * side, so a wide flat box zooms x alone, and a tall thin one y alone.
 */
const ZOOM_BOX_MIN_PIXELS = 5;
/** Space between the widest y tick label and the left edge, in pixels. */
const Y_TICK_LABEL_EDGE_GAP = 4;
/** The left margin grows in steps of this many pixels to fit y tick labels. */
const Y_TICK_LABEL_MARGIN_STEP = 8;
/** How long stale data takes to fade out under the finer data replacing it. */
const RETAINED_FADE_MS = 200;
/** Loads quicker than this never show the pending hatch, so it does not flash. */
const PENDING_SHOW_DELAY_MS = 100;
const PENDING_FADE_IN_MS = 150;
const PENDING_FADE_OUT_MS = 200;
/** A press that moves farther than this many pixels is a drag, not a click. */
const CLICK_SLOP_PIXELS = 4;
/** The viewport settles this long after the last wheel step or call. */
const RELAYOUT_DELAY_MS = 200;

type XRange = readonly [number, number];

/** Sorts and merges overlapping ranges. */
function mergeRanges(ranges: XRange[]): XRange[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const last = merged[merged.length - 1];
    if (last != null && sorted[i][0] <= last[1]) {
      last[1] = Math.max(last[1], sorted[i][1]);
    } else {
      merged.push([sorted[i][0], sorted[i][1]]);
    }
  }
  return merged;
}

/** Hatched regions of the plot whose data has not loaded yet. */
interface PendingOverlay {
  ranges: XRange[];
  /** `performance.now()` when the regions first appeared. */
  shownAt: number;
  /** `performance.now()` when the regions loaded, once they have. */
  clearedAt?: number;
  /** Opacity when the regions loaded, which fades out from there. */
  clearedOpacity?: number;
}

export interface PlotViewOptions {
  registry?: RendererRegistry;
  /** Renderer names in order of preference. Defaults to WebGPU then Canvas. */
  rendererPreference?: readonly string[];
  /**
   * Applied on top of the theme read from the Deephaven chart CSS variables in
   * scope for the container, which fall back to {@link defaultPlotTheme}.
   */
  theme?: PlotThemeOverrides;
  /**
   * Re-reads the CSS theme whenever the page's stylesheets or theme attributes
   * change, so the plot follows a theme switch. Defaults to true.
   */
  followCssTheme?: boolean;
  /**
   * Enables wheel zoom, drag pan, shift drag box zoom, and double click
   * reset. The wheel over an axis zooms it alone. Defaults to true.
   */
  interactive?: boolean;
  /**
   * What the mouse wheel does. `zoom`, the default, zooms about the cursor.
   * `pan` scrolls the plot instead, down and across as a trackpad or wheel
   * moves, and across with shift held, as a long schedule or document
   * scrolls; it zooms with ctrl or cmd held, which is also how browsers report
   * a trackpad pinch.
   */
  wheel?: PlotWheelBehavior;
  /**
   * The region to show first, in data units, in place of the whole of the
   * data, such as the first rows of a long schedule. The plot starts pinned
   * there, as if zoomed, so double clicking still shows everything. Takes
   * precedence over the shape's `initialViewport`.
   */
  initialViewport?: Bounds;
  /**
   * While zooming in past the resolution a downsampled series was loaded at,
   * draws it like its last frame scaled up as an image: blocky but in place,
   * so nothing jumps. Finer data fills in over it as it arrives, while the
   * blocky data fades out. Zooming out instead hatches the regions the loaded
   * data does not reach until they load. Defaults to true.
   */
  smoothZoom?: boolean;
  /**
   * What to draw while hovering the plot. Line series snap to the cursor's x;
   * scatter series need the cursor over a point. `true` or omitted draws a
   * tooltip box and markers, `false` draws nothing, and an object changes only
   * the parts it sets. The `hover` event fires either way.
   */
  tooltip?: boolean | PlotTooltipOptions;
  /**
   * Where to draw the legend: `overlay` across the top of the plot area, over
   * the data, or `right` in a column beside it. Defaults to `overlay`.
   */
  legendPosition?: PlotLegendPosition;
  /**
   * The x axis' scale, in place of the shape's `xScale`, such as a business
   * calendar that removes nights and weekends, or `linearScale` to show them.
   */
  xScale?: PlotScale;
  /** The y axis' scale, in place of the shape's `yScale`, such as a log scale. */
  yScale?: PlotScale;
  /**
   * Keeps a unit along y this many times the screen size of a unit along x,
   * in plot units, in place of the shape's `aspectRatio`, such as 1 for a
   * map. The viewport widens along one axis to keep it, however the plot is
   * sized, zoomed, or panned, and zooming over an axis zooms both.
   */
  aspectRatio?: number;
  /**
   * Moves series from where they were to where they are when the source's
   * data changes, pairing points by index, in every column they are drawn
   * from, such as a candle's open, high, low, and close, or a region's color.
   * Points added appear in place, and points removed disappear. Data that
   * arrives mid flight sends points on from where they are drawn. While the
   * plot follows its data, the axes ease to their new ranges too. Zooming,
   * panning, and resizing never animate. `true` animates with the defaults,
   * and an object changes only the parts it sets. Defaults to false.
   */
  animation?: boolean | PlotAnimationOptions;
}

/** What the mouse wheel does: zoom about the cursor, or scroll the plot. */
export type PlotWheelBehavior = 'zoom' | 'pan';

/** A legend beside the plot never takes more than this share of its width. */
const MAX_LEGEND_WIDTH_FRACTION = 0.4;

/** A click on the plot area, in data units. */
export interface PlotClick {
  /** Where the click was, along the primary axes. */
  x: number;
  y: number;
  /**
   * What the tooltip shows at the click: lines snapped to its x, and the
   * scatter point, bar, or region under it. Empty for a click on nothing.
   * Hidden series are left out.
   */
  points: PlotHoverPoint[];
}

/** The range every axis shows, in data units, by id, primary ones included. */
export type PlotAxisRanges = Record<string, PlotRange>;

/** Where the plot settled after the user or a call moved it. */
export interface PlotRelayout {
  /** The viewport along the primary axes, in data units. */
  viewport: Bounds;
  axes: PlotAxisRanges;
}

export interface PlotViewEventMap {
  rendererchanged: { name: string };
  /**
   * The viewport in data units, whenever it changes, including while
   * dragging and when the plot follows its data.
   */
  viewportchanged: { viewport: Bounds };
  /**
   * Fired once a zoom, pan, reset, or `setViewport` has settled: when a drag
   * ends, or shortly after the last wheel step. Unlike `viewportchanged`, it
   * never fires as the plot follows its data.
   */
  relayout: PlotRelayout;
  /**
   * A click, not a drag, on the plot area. Fires for each click of a double
   * click, which also resets the viewport when the plot is interactive.
   */
  click: PlotClick;
  /**
   * A click on a legend entry, which shows or hides its series unless
   * prevented. Fires for the first click of a double click.
   */
  legendclick: PlotLegendClickEvent;
  /**
   * A double click on a legend entry, which shows its series alone unless
   * prevented, or every series if the others were all hidden.
   */
  legenddoubleclick: PlotLegendClickEvent;
  /** The series hidden changed, with the ids of those hidden now. */
  visibilitychanged: { hiddenSeries: string[] };
  shapechanged: { shape: PlotShape };
  themechanged: { theme: PlotTheme };
  /** Fired after the renderer has drawn a frame. */
  frame: Record<string, never>;
  /** Fired once the plot has drawn all outstanding data requests. */
  idle: Record<string, never>;
  /**
   * Fired when the points under the cursor change, including to none.
   * Listening turns on hit testing even when no tooltip is drawn.
   */
  hover: { hover: PlotHover | undefined };
  error: { error: unknown };
}

/** True if every axis, primary or not, is linear. */
function isAllLinear(scales: PlotScales): boolean {
  return (
    isLinearScale(scales.x) &&
    isLinearScale(scales.y) &&
    (scales.axes == null ||
      Array.from(scales.axes.values()).every(scale => isLinearScale(scale)))
  );
}

/** True if both place every value on every axis in the same position. */
function scalesEqual(a: PlotScales, b: PlotScales): boolean {
  if (a.x !== b.x || a.y !== b.y) {
    return false;
  }
  const ids = new Set([...(a.axes?.keys() ?? []), ...(b.axes?.keys() ?? [])]);
  return Array.from(ids).every(
    id => (a.axes?.get(id) ?? linearScale) === (b.axes?.get(id) ?? linearScale)
  );
}

/** A hover in plot units to data units, for reporting it. */
function hoverToData(
  hover: PlotHover | undefined,
  scales: PlotScales
): PlotHover | undefined {
  if (hover == null || isAllLinear(scales)) {
    return hover;
  }
  return {
    x: scales.x.fromPlot(hover.x),
    y: scales.y.fromPlot(hover.y),
    points: hover.points.map(point => {
      const { x, y } = getSeriesScales(point, scales);
      const toY = (value: number | undefined) =>
        value == null ? undefined : y.fromPlot(value);
      return {
        ...point,
        x: x.fromPlot(point.x),
        ...(point.xEnd != null ? { xEnd: x.fromPlot(point.xEnd) } : {}),
        y: y.fromPlot(point.y),
        // A region's value is its color, not a place on the y axis
        value: point.type === 'choropleth' ? point.value : toY(point.value),
        open: toY(point.open),
        high: toY(point.high),
        low: toY(point.low),
      };
    }),
  };
}

/**
 * How an axis besides the primary ones follows the primary axis of its
 * dimension: its range is the primary's times `scale`, plus `offset`. Zooming
 * and panning move the primary, and every axis with it.
 */
interface AxisLink {
  scale: number;
  offset: number;
}

/** Pads a range the way {@link padBounds} pads bounds. */
function padRange({ min, max }: PlotRange, fraction = 0.05): PlotRange {
  const span = max - min;
  const pad = span > 0 ? span * fraction : 0.5;
  return { min: min - pad, max: max + pad };
}

function unionRange(
  range: PlotRange | undefined,
  min: number,
  max: number
): PlotRange | undefined {
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return range;
  }
  return range == null
    ? { min, max }
    : { min: Math.min(range.min, min), max: Math.max(range.max, max) };
}

function axisLinksEqual(
  a: ReadonlyMap<string, AxisLink>,
  b: ReadonlyMap<string, AxisLink>
): boolean {
  return (
    a.size === b.size &&
    Array.from(a).every(([id, link]) => {
      const other = b.get(id);
      return (
        other != null &&
        other.scale === link.scale &&
        other.offset === link.offset
      );
    })
  );
}

function mapsEqual(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>
): boolean {
  return (
    a.size === b.size &&
    Array.from(a).every(([key, value]) => b.get(key) === value)
  );
}

interface SeriesState {
  /** True when the renderer holds every point, so deltas can be applied directly. */
  complete: boolean;
  /**
   * True for series always drawn sharp, from outlines rather than points,
   * such as a choropleth, which neither pixelate nor fade while zooming.
   */
  isSharp?: boolean;
  /** Data units per pixel column of the request the held data was made for. */
  xPerPixel: number;
  /** X range the held data covers. Its start is a pixel column boundary. */
  xCoverage: { min: number; max: number };
  /**
   * Y pixel grid to pixelate the held data on once it is stale: the screen's,
   * as of the last frame it was drawn sharp.
   */
  yOrigin: number;
  yPerPixel: number;
  /** `performance.now()` when the stale data this replaced began fading out. */
  fadeStart?: number;
  /**
   * The `viewRevision` the held data was asked for in. Data asked for after
   * the user moved the viewport does not animate, since its points pair with
   * nothing drawn now. The plot area's size is left out: it changes whenever
   * tick labels widen, as a live plot's often do.
   */
  viewRevision: number;
}

/** What the plot shows: the viewport, and how other axes follow it. */
interface PlotView2D {
  viewport: Bounds;
  axisLinks: Map<string, AxisLink>;
}

/** The view easing from where it was to the latest, while following data. */
interface ViewAnimation {
  from: PlotView2D;
  ease: Easing;
  /** `performance.now()` when the view left `from`. */
  start: number;
}

/**
 * Owns the DOM, the renderer, and the data request lifecycle for one plot.
 *
 * Framework free on purpose. `Plot` is a thin React wrapper around this.
 */
export class PlotView extends PlotEventEmitter<PlotViewEventMap> {
  private container: HTMLElement;

  private source: PlotDataSource;

  private options: PlotViewOptions;

  private registry: RendererRegistry;

  private axesCanvas: HTMLCanvasElement;

  private dataCanvas: HTMLCanvasElement;

  private axisPainter: AxisPainter;

  private labelsCanvas: HTMLCanvasElement;

  private barLabelPainter: BarLabelPainter;

  private legendCanvas: HTMLCanvasElement;

  private legendPainter: LegendPainter;

  private legendPosition: PlotLegendPosition;

  /** Width of the legend beside the plot, for the shape and theme it measured. */
  private legendWidthCache:
    { shape: PlotShape; theme: PlotTheme; width: number } | undefined;

  /** Width of the color bars beside the plot, for the shape and theme it measured. */
  private colorBarWidthCache:
    { shape: PlotShape; theme: PlotTheme; width: number } | undefined;

  /**
   * Plot units of x per pixel the viewport was last kept at, to keep while
   * resizing a plot with an aspect ratio, as a map shows more as it grows.
   */
  private aspectXPerPixel: number | undefined;

  private hoverCanvas: HTMLCanvasElement;

  private hoverPainter: HoverPainter;

  private tooltip: ResolvedTooltipOptions;

  /** Cursor position relative to the container, while it is over it. */
  private pointer: { x: number; y: number } | undefined;

  private hover: PlotHover | undefined;

  /** True when only the hover overlay needs drawing. */
  private hoverDirty = false;

  private renderer: PlotRenderer | null = null;

  private theme: PlotTheme;

  private themeOverrides: PlotThemeOverrides | undefined;

  private unobserveTheme: (() => void) | undefined;

  /** The shape as the source describes it, in data units. */
  private dataShape: PlotShape = { series: [] };

  /**
   * The shape in plot units, which everything that draws reads. The same as
   * `dataShape` when both axes are linear.
   */
  private shape: PlotShape = { series: [] };

  private scales: PlotScales = { x: linearScale, y: linearScale };

  private seriesStates = new Map<string, SeriesState>();

  /** The region on screen, in plot units. */
  private viewport: Bounds = DEFAULT_VIEWPORT;

  private homeViewport: Bounds = DEFAULT_VIEWPORT;

  /**
   * True when the shape's bounds have no position on a scale, such as a log
   * axis whose data reaches zero, so home is fitted to the data loaded.
   */
  private isHomeFromData = false;

  private width = 0;

  private height = 0;

  /**
   * Space the tick labels of each y axis need, by id, where measured: for
   * every axis besides the primary ones, and the primary one when its ticks
   * are not plain numbers. The primary never takes less than the theme's.
   */
  private tickLabelMargins: ReadonlyMap<string, number> = new Map();

  /** How each axis besides the primary ones follows the viewport, by id. */
  private axisLinks = new Map<string, AxisLink>();

  /** The range each axis besides the primary ones shows at home, by id. */
  private axisHomes = new Map<string, PlotRange>();

  /**
   * True when an axis besides the primary ones has no range from the shape,
   * so its home is fitted to the data loaded.
   */
  private isAxisHomeFromData = false;

  private frame: number | undefined;

  private dirty = false;

  private requestTimeout: ReturnType<typeof setTimeout> | undefined;

  /** Defers reporting idle until any stale data has faded out. */
  private idleTimeout: ReturnType<typeof setTimeout> | undefined;

  private pendingOverlay: PendingOverlay | undefined;

  private animator: SeriesAnimator;

  private viewAnimation: ViewAnimation | undefined;

  /** True while the renderer holds a view between `from` and the latest. */
  private isEasedViewPushed = false;

  /**
   * Data changes the source has reported that could not be applied as
   * deltas, and so are asked for again, and how many of those the data drawn
   * includes. Only data asked for because it changed animates.
   */
  private dataChangeCount = 0;

  private dataChangesShown = 0;

  /**
   * Counts viewport changes made by the user or the API, but not the plot
   * following its data, which is what a data change moves.
   */
  private viewRevision = 0;

  /** True once the user has zoomed or panned, which stops viewport following. */
  private isViewportPinned = false;

  /** Whether an initial viewport has been shown, which happens only once. */
  private isInitialViewportApplied = false;

  private resizeObserver: ResizeObserver | undefined;

  private abortController: AbortController | undefined;

  private requestRevision = 0;

  private pendingRequests = 0;

  private isDestroyed = false;

  private dragOrigin: { x: number; y: number } | undefined;

  /**
   * Whether each series is hidden, by id, where the user or a call has said,
   * in place of the source's `hidden`.
   */
  private visibilityOverrides = new Map<string, boolean>();

  /**
   * Where the last press started, in pixels from the container, and the
   * legend entry under it, to tell clicks from drags.
   */
  private press: { x: number; y: number; legendItem?: string } | undefined;

  /** The legend entry last clicked, which a second click double clicks. */
  private lastLegendClick: string | undefined;

  /** True once the viewport has moved since `relayout` last fired. */
  private isRelayoutPending = false;

  private relayoutTimeout: ReturnType<typeof setTimeout> | undefined;

  /**
   * Where a shift drag to zoom to a box started, and where it is now, in
   * pixels from the container, kept within the plot area.
   */
  private zoomBox:
    | { start: { x: number; y: number }; end: { x: number; y: number } }
    | undefined;

  constructor(
    container: HTMLElement,
    source: PlotDataSource,
    options: PlotViewOptions = {}
  ) {
    super();
    this.container = container;
    this.source = source;
    this.options = options;
    this.registry = options.registry ?? defaultRendererRegistry;
    this.themeOverrides = options.theme;
    this.theme = createPlotThemeFromElement(container, options.theme);

    this.container.style.position = 'relative';
    this.container.setAttribute('data-dh-plot-status', 'loading');

    this.axesCanvas = document.createElement('canvas');
    this.axesCanvas.setAttribute('data-dh-plot-layer', 'axes');
    this.axesCanvas.style.position = 'absolute';
    this.axesCanvas.style.inset = '0';
    this.axesCanvas.style.width = '100%';
    this.axesCanvas.style.height = '100%';

    this.dataCanvas = document.createElement('canvas');
    this.dataCanvas.setAttribute('data-dh-plot-layer', 'data');
    this.dataCanvas.style.position = 'absolute';

    // Labels sit just above the data, and under the legend
    this.labelsCanvas = document.createElement('canvas');
    this.labelsCanvas.setAttribute('data-dh-plot-layer', 'labels');
    this.labelsCanvas.style.position = 'absolute';
    this.labelsCanvas.style.inset = '0';
    this.labelsCanvas.style.width = '100%';
    this.labelsCanvas.style.height = '100%';
    this.labelsCanvas.style.pointerEvents = 'none';

    // Above the data so series never cover the legend
    this.legendCanvas = document.createElement('canvas');
    this.legendCanvas.setAttribute('data-dh-plot-layer', 'legend');
    this.legendCanvas.style.position = 'absolute';
    this.legendCanvas.style.inset = '0';
    this.legendCanvas.style.width = '100%';
    this.legendCanvas.style.height = '100%';
    this.legendCanvas.style.pointerEvents = 'none';

    this.hoverCanvas = document.createElement('canvas');
    this.hoverCanvas.setAttribute('data-dh-plot-layer', 'hover');
    this.hoverCanvas.style.position = 'absolute';
    this.hoverCanvas.style.inset = '0';
    this.hoverCanvas.style.width = '100%';
    this.hoverCanvas.style.height = '100%';
    this.hoverCanvas.style.pointerEvents = 'none';

    this.container.appendChild(this.axesCanvas);
    this.container.appendChild(this.dataCanvas);
    this.container.appendChild(this.labelsCanvas);
    this.container.appendChild(this.legendCanvas);
    this.container.appendChild(this.hoverCanvas);

    this.axisPainter = new AxisPainter(this.axesCanvas);
    this.barLabelPainter = new BarLabelPainter(this.labelsCanvas);
    this.legendPainter = new LegendPainter(this.legendCanvas);
    this.legendPosition = options.legendPosition ?? 'overlay';
    this.hoverPainter = new HoverPainter(this.hoverCanvas);
    this.tooltip = resolveTooltipOptions(options.tooltip);
    this.animator = new SeriesAnimator(
      (id, data) => this.renderer?.setSeriesData(id, data),
      resolveAnimationOptions(options.animation)
    );

    this.handleShapeChanged = this.handleShapeChanged.bind(this);
    this.handleDataChanged = this.handleDataChanged.bind(this);
    this.handleSourceError = this.handleSourceError.bind(this);
    this.handleWheel = this.handleWheel.bind(this);
    this.handlePointerDown = this.handlePointerDown.bind(this);
    this.handlePointerMove = this.handlePointerMove.bind(this);
    this.handlePointerUp = this.handlePointerUp.bind(this);
    this.handleDoubleClick = this.handleDoubleClick.bind(this);
    this.handleHoverMove = this.handleHoverMove.bind(this);
    this.handlePointerLeave = this.handlePointerLeave.bind(this);
    this.handlePress = this.handlePress.bind(this);
    this.handleClick = this.handleClick.bind(this);
    this.renderFrame = this.renderFrame.bind(this);
    this.refreshTheme = this.refreshTheme.bind(this);

    if (options.followCssTheme !== false) {
      this.unobserveTheme = observeThemeChanges(this.refreshTheme);
    }
  }

  /** Resolves a renderer, loads the shape, and draws the first frame. */
  async initialize(): Promise<void> {
    // Listen before awaiting anything: resolving a renderer can take long
    // enough for the source to load its bounds, and a missed shape change
    // would leave the plot requesting data for the placeholder viewport.
    let isShapeChanged = false;
    const markShapeChanged = () => {
      isShapeChanged = true;
    };
    this.source.addEventListener('shapechanged', markShapeChanged);
    this.source.addEventListener('shapechanged', this.handleShapeChanged);
    this.source.addEventListener('datachanged', this.handleDataChanged);
    this.source.addEventListener('error', this.handleSourceError);

    let initialShape: PlotShape;
    try {
      initialShape = await this.source.getShape();
    } finally {
      this.source.removeEventListener('shapechanged', markShapeChanged);
    }
    if (this.isDestroyed) {
      return;
    }
    if (!isShapeChanged) {
      this.setDataShape(initialShape);
    }

    const seriesTypes = Array.from(
      new Set(this.shape.series.map(series => series.type))
    );
    const factory = await this.registry.resolve({
      preference: this.options.rendererPreference,
      seriesTypes,
    });
    if (this.isDestroyed) {
      return;
    }
    if (factory == null) {
      const reason = await this.registry.describeUnavailable({
        preference: this.options.rendererPreference,
        seriesTypes,
      });
      throw new Error(`No renderer could be used for this plot: ${reason}`);
    }

    const renderer = factory.create();
    // The container may not have been in the document when constructed
    this.theme = createPlotThemeFromElement(
      this.container,
      this.themeOverrides
    );
    await renderer.initialize(this.dataCanvas, this.theme);
    if (this.isDestroyed) {
      renderer.destroy();
      return;
    }
    this.renderer = renderer;
    this.container.setAttribute('data-dh-plot-renderer', renderer.name);
    this.emit('rendererchanged', { name: renderer.name });

    // The shape may have changed while the renderer was resolving
    const { shape } = this;
    this.updateHomeViewport();
    this.applyInitialViewport();
    if (!this.isViewportPinned) {
      this.viewport = this.homeViewport;
    }
    this.syncAxisLinks(!this.isViewportPinned);
    renderer.setShape(shape);
    this.pushViewport();
    this.emit('shapechanged', { shape: this.dataShape });

    this.observeSize();
    // Hover, clicks, and the legend are independent of zoom and pan, so they
    // work on static plots too
    this.container.addEventListener('pointermove', this.handleHoverMove);
    this.container.addEventListener('pointerleave', this.handlePointerLeave);
    this.container.addEventListener('pointerdown', this.handlePress);
    this.container.addEventListener('click', this.handleClick);
    if (this.options.interactive !== false) {
      this.addInteractionListeners();
    }

    this.scheduleDataRequest();
  }

  /**
   * Sizes the plot to the container's layout box. The bounding client rect is
   * avoided where possible because it reports the transformed box, so a plot
   * on a rotated or scaled element would size itself to its projection.
   */
  private observeSize(): void {
    const { offsetWidth, offsetHeight } = this.container;
    if (offsetWidth > 0 && offsetHeight > 0) {
      this.setSize(offsetWidth, offsetHeight);
    } else {
      const rect = this.container.getBoundingClientRect();
      this.setSize(rect.width, rect.height);
    }
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(entries => {
        const entry = entries[entries.length - 1];
        const box = entry?.borderBoxSize?.[0];
        if (box != null) {
          this.setSize(box.inlineSize, box.blockSize);
        } else if (entry != null) {
          this.setSize(entry.contentRect.width, entry.contentRect.height);
        }
      });
      this.resizeObserver.observe(this.container);
    }
  }

  private addInteractionListeners(): void {
    this.container.addEventListener('wheel', this.handleWheel, {
      passive: false,
    });
    this.container.addEventListener('pointerdown', this.handlePointerDown);
    this.container.addEventListener('pointermove', this.handlePointerMove);
    this.container.addEventListener('pointerup', this.handlePointerUp);
    this.container.addEventListener('pointercancel', this.handlePointerUp);
    this.container.addEventListener('dblclick', this.handleDoubleClick);
  }

  private removeInteractionListeners(): void {
    this.container.removeEventListener('wheel', this.handleWheel);
    this.container.removeEventListener('pointerdown', this.handlePointerDown);
    this.container.removeEventListener('pointermove', this.handlePointerMove);
    this.container.removeEventListener('pointerup', this.handlePointerUp);
    this.container.removeEventListener('pointercancel', this.handlePointerUp);
    this.container.removeEventListener('dblclick', this.handleDoubleClick);
  }

  getPlotArea(): PlotArea {
    return this.layoutAxes().area;
  }

  /** Lays the axes out around the plot area, and the plot area inside them. */
  private layoutAxes(): {
    area: PlotArea;
    axes: Omit<PlacedAxis, 'min' | 'max'>[];
  } {
    const { axes, margins } = placeAxes(
      getShapeAxes(this.shape),
      this.theme,
      this.tickLabelMargins
    );
    // The legend sits beside the plot, outside any axes on the right
    const right =
      margins.right + this.getLegendWidth() + this.getColorBarWidth();
    return {
      area: {
        left: margins.left,
        top: margins.top,
        width: Math.max(1, this.width - margins.left - right),
        height: Math.max(1, this.height - margins.top - margins.bottom),
      },
      axes,
    };
  }

  /** Every axis as laid out, with the range it shows, in plot units. */
  private getPlacedAxes(): PlacedAxis[] {
    return this.layoutAxes().axes.map(axis => {
      const [min, max] = this.getAxisRange(axis.id, axis.dimension);
      return { ...axis, min, max };
    });
  }

  /** Space reserved beside the plot area for the legend, or 0 for an overlay. */
  private getLegendWidth(): number {
    if (this.legendPosition !== 'right') {
      return 0;
    }
    const { shape, theme } = this;
    const cache = this.legendWidthCache;
    let width: number;
    if (cache != null && cache.shape === shape && cache.theme === theme) {
      width = cache.width;
    } else {
      width = this.legendPainter.measureWidth(shape, theme);
      this.legendWidthCache = { shape, theme, width };
    }
    return Math.min(width, Math.floor(this.width * MAX_LEGEND_WIDTH_FRACTION));
  }

  /** Space reserved at the right for the color bars of choropleth series. */
  private getColorBarWidth(): number {
    const { shape, theme } = this;
    if (!shape.series.some(hasColorBar)) {
      return 0;
    }
    const cache = this.colorBarWidthCache;
    let width: number;
    if (cache != null && cache.shape === shape && cache.theme === theme) {
      width = cache.width;
    } else {
      width = this.legendPainter.measureColorBarWidth(
        shape,
        theme,
        this.height - theme.margin.top - theme.margin.bottom,
        id => this.getTargetSeriesData(id)
      );
      this.colorBarWidthCache = { shape, theme, width };
    }
    return Math.min(width, Math.floor(this.width * MAX_LEGEND_WIDTH_FRACTION));
  }

  /** The aspect ratio to keep, from the options or else the shape, if any. */
  private getAspectRatio(): number | undefined {
    const ratio = this.options.aspectRatio ?? this.dataShape.aspectRatio;
    return ratio != null && ratio > 0 && Number.isFinite(ratio)
      ? ratio
      : undefined;
  }

  /**
   * Widens a viewport along one axis, about its middle, so it keeps the
   * aspect ratio and still shows all of `viewport`. With `xPerPixel`, the
   * viewport is instead centered where it is at that zoom, as when resizing.
   */
  private fitAspect(viewport: Bounds, xPerPixel?: number): Bounds {
    const ratio = this.getAspectRatio();
    if (ratio == null || this.width <= 0 || this.height <= 0) {
      return viewport;
    }
    const { width, height } = this.getPlotArea();
    const xSpan = viewport.xMax - viewport.xMin;
    const ySpan = viewport.yMax - viewport.yMin;
    // A unit of y is `ratio` times the pixels of a unit of x
    const perPixel =
      xPerPixel ?? Math.max(xSpan / width, (ySpan / height) * ratio);
    if (!(perPixel > 0) || !Number.isFinite(perPixel)) {
      return viewport;
    }
    const xCenter = (viewport.xMin + viewport.xMax) / 2;
    const yCenter = (viewport.yMin + viewport.yMax) / 2;
    const halfWidth = (perPixel * width) / 2;
    const halfHeight = ((perPixel / ratio) * height) / 2;
    return {
      xMin: xCenter - halfWidth,
      xMax: xCenter + halfWidth,
      yMin: yCenter - halfHeight,
      yMax: yCenter + halfHeight,
    };
  }

  /** Lays the plot out again if the plot area moved or resized since `previous`. */
  private layoutIfAreaChanged(previous: PlotArea): void {
    const area = this.getPlotArea();
    if (
      area.left !== previous.left ||
      area.top !== previous.top ||
      area.width !== previous.width ||
      area.height !== previous.height
    ) {
      this.layout();
    }
  }

  /**
   * Fits the space beside the plot to the y tick labels: those of every axis
   * besides the primary ones, and the primary's when they are not plain
   * numbers, such as dates. The primary never takes less than the theme
   * margin, and numeric primary axes keep it exactly.
   */
  private fitTickLabels(): void {
    const { tickLabelPadding } = this.theme;
    const { height } = this.getPlotArea();
    const margins = new Map<string, number>();
    getShapeAxes(this.shape).forEach(axis => {
      if (axis.dimension !== 'y' || (axis.isPrimary && axis.ticks == null)) {
        return;
      }
      const [min, max] = this.getAxisRange(axis.id, 'y');
      const labelWidth = this.axisPainter.measureTickLabels(
        axis.ticks,
        min,
        max,
        this.theme,
        height
      );
      // Rounded up so labels changing width slightly while panning do not resize
      margins.set(
        axis.id,
        Math.ceil(
          (labelWidth + tickLabelPadding + Y_TICK_LABEL_EDGE_GAP) /
            Y_TICK_LABEL_MARGIN_STEP
        ) * Y_TICK_LABEL_MARGIN_STEP
      );
    });
    if (mapsEqual(margins, this.tickLabelMargins)) {
      return;
    }
    const previousArea = this.getPlotArea();
    this.tickLabelMargins = margins;
    this.layoutIfAreaChanged(previousArea);
  }

  getRendererName(): string | undefined {
    return this.renderer?.name;
  }

  /** The region on screen, in data units. */
  getViewport(): Bounds {
    return fromPlotBounds(this.viewport, this.scales);
  }

  /** The shape as the source describes it, in data units. */
  getShape(): PlotShape {
    return this.dataShape;
  }

  /**
   * The region on screen in the units of the axes a series is drawn
   * against, which for series on the primary axes is the viewport.
   */
  getSeriesViewport(seriesId: string): Bounds | undefined {
    const descriptor = this.shape.series.find(series => series.id === seriesId);
    if (descriptor == null) {
      return undefined;
    }
    return fromPlotBounds(
      this.getSeriesViewportInPlot(descriptor),
      getSeriesScales(descriptor, this.scales)
    );
  }

  /** The range an axis shows, in plot units. */
  private getAxisRange(id: string, dimension: 'x' | 'y'): [number, number] {
    const { viewport } = this;
    const min = dimension === 'x' ? viewport.xMin : viewport.yMin;
    const max = dimension === 'x' ? viewport.xMax : viewport.yMax;
    const link = this.axisLinks.get(id);
    if (link == null) {
      return [min, max];
    }
    return [min * link.scale + link.offset, max * link.scale + link.offset];
  }

  /** The region on screen in plot units of the axes a series is drawn on. */
  private getSeriesViewportInPlot(
    descriptor: Pick<SeriesDescriptor, 'xAxis' | 'yAxis'>
  ): Bounds {
    if (!hasSecondaryAxis(descriptor)) {
      return this.viewport;
    }
    const [xMin, xMax] = this.getAxisRange(
      descriptor.xAxis ?? PRIMARY_X_AXIS,
      'x'
    );
    const [yMin, yMax] = this.getAxisRange(
      descriptor.yAxis ?? PRIMARY_Y_AXIS,
      'y'
    );
    return { xMin, xMax, yMin, yMax };
  }

  /** The viewports of series on axes besides the primary ones, by id. */
  private getSeriesViewports(): ReadonlyMap<string, Bounds> | undefined {
    let viewports: Map<string, Bounds> | undefined;
    this.shape.series.forEach(descriptor => {
      if (hasSecondaryAxis(descriptor)) {
        viewports = viewports ?? new Map();
        viewports.set(descriptor.id, this.getSeriesViewportInPlot(descriptor));
      }
    });
    return viewports;
  }

  private pushViewport(): void {
    this.renderer?.setViewport(this.viewport, this.getSeriesViewports());
  }

  /**
   * Links each axis besides the primary ones to the viewport, so it shows its
   * home when the viewport is at home. With `force`, every axis is linked
   * again, as when going home; otherwise only those not yet linked are.
   *
   * @returns True if any link changed
   */
  private syncAxisLinks(force: boolean): boolean {
    const axes = this.shape.axes ?? [];
    const ids = new Set(axes.map(axis => axis.id));
    let isChanged = false;
    this.axisLinks.forEach((_link, id) => {
      if (!ids.has(id)) {
        this.axisLinks.delete(id);
        isChanged = true;
      }
    });
    const home = this.homeViewport;
    axes.forEach(axis => {
      const previous = this.axisLinks.get(axis.id);
      if (previous != null && !force) {
        return;
      }
      const isX = axis.dimension === 'x';
      const homeMin = isX ? home.xMin : home.yMin;
      const homeMax = isX ? home.xMax : home.yMax;
      const target = this.axisHomes.get(axis.id) ?? {
        min: homeMin,
        max: homeMax,
      };
      let scale = (target.max - target.min) / (homeMax - homeMin);
      if (!(Number.isFinite(scale) && scale > 0)) {
        scale = 1;
      }
      const link = { scale, offset: target.min - scale * homeMin };
      if (
        previous == null ||
        previous.scale !== link.scale ||
        previous.offset !== link.offset
      ) {
        this.axisLinks.set(axis.id, link);
        isChanged = true;
      }
    });
    return isChanged;
  }

  /** The data range each linked axis shows, to keep it through a rescale. */
  private getAxisDataRanges(): Map<string, [number, number]> {
    const ranges = new Map<string, [number, number]>();
    (this.shape.axes ?? []).forEach(axis => {
      if (this.axisLinks.has(axis.id)) {
        const [min, max] = this.getAxisRange(axis.id, axis.dimension);
        const scale = this.scales.axes?.get(axis.id) ?? linearScale;
        ranges.set(axis.id, getDataRange(scale, min, max));
      }
    });
    return ranges;
  }

  /**
   * Links axes to show the data ranges they showed before a rescale, or
   * drops their links, to link them again from home, where a range no
   * longer has a place on the axis.
   */
  private restoreAxisDataRanges(ranges: Map<string, [number, number]>): void {
    const { viewport } = this;
    (this.shape.axes ?? []).forEach(axis => {
      const range = ranges.get(axis.id);
      if (range == null) {
        return;
      }
      const scale = this.scales.axes?.get(axis.id) ?? linearScale;
      const min = scale.toPlot(range[0]);
      const max = scale.toPlot(range[1]);
      const isX = axis.dimension === 'x';
      const viewMin = isX ? viewport.xMin : viewport.yMin;
      const viewMax = isX ? viewport.xMax : viewport.yMax;
      const linkScale = (max - min) / (viewMax - viewMin);
      if (Number.isFinite(linkScale) && linkScale > 0) {
        this.axisLinks.set(axis.id, {
          scale: linkScale,
          offset: min - linkScale * viewMin,
        });
      } else {
        this.axisLinks.delete(axis.id);
      }
    });
  }

  /** The scale of each axis: the options', else the shape's, else linear. */
  getScales(): PlotScales {
    return this.scales;
  }

  /** The scales the options and a shape call for. */
  private resolveScales(shape: PlotShape): PlotScales {
    const scales: PlotScales = {
      x: this.options.xScale ?? shape.xScale ?? linearScale,
      y: this.options.yScale ?? shape.yScale ?? linearScale,
    };
    if (shape.axes != null && shape.axes.length > 0) {
      scales.axes = new Map(
        shape.axes.map(axis => [axis.id, axis.scale ?? linearScale])
      );
    }
    return scales;
  }

  /**
   * Takes a shape from the source, and moves to new scales if it brings them.
   *
   * @returns True if the scales changed
   */
  /**
   * Moves to the initial viewport, the options' or else the shape's, the
   * first time there is one, unless the user has already moved the plot. It
   * pins the viewport there, as if zoomed.
   *
   * @returns True if the viewport moved
   */
  private applyInitialViewport(): boolean {
    if (this.isInitialViewportApplied || this.isViewportPinned) {
      return false;
    }
    const initial =
      this.options.initialViewport ?? this.dataShape.initialViewport;
    const viewport =
      initial != null ? toPlotBounds(initial, this.scales) : undefined;
    if (viewport == null) {
      return false;
    }
    this.isInitialViewportApplied = true;
    this.isViewportPinned = true;
    this.viewRevision += 1;
    this.viewAnimation = undefined;
    this.viewport = viewport;
    return true;
  }

  private setDataShape(sourceShape: PlotShape): boolean {
    const shape = normalizeShapeAxes(sourceShape);
    const scales = this.resolveScales(shape);
    const isRescaled = !scalesEqual(scales, this.scales);
    const previousViewport = isRescaled
      ? fromPlotBounds(this.viewport, this.scales)
      : undefined;
    const previousAxisRanges = isRescaled
      ? this.getAxisDataRanges()
      : undefined;
    this.dataShape = shape;
    // Scales that place everything the same are kept, so data in flight for
    // them is still drawn
    if (isRescaled) {
      this.scales = scales;
    }
    this.shape = this.applyVisibility(toPlotShape(shape, this.scales));
    if (previousViewport != null) {
      // Keep showing the same data under the new scales
      const viewport = toPlotBounds(previousViewport, scales);
      if (viewport != null) {
        this.viewport = viewport;
      }
    }
    if (previousAxisRanges != null) {
      this.restoreAxisDataRanges(previousAxisRanges);
    }
    return isRescaled;
  }

  /** A plot shape with each series hidden as the user or a call last said. */
  private applyVisibility(shape: PlotShape): PlotShape {
    const { visibilityOverrides } = this;
    if (visibilityOverrides.size === 0) {
      return shape;
    }
    return {
      ...shape,
      series: shape.series.map(series => {
        const hidden = visibilityOverrides.get(series.id);
        return hidden == null || hidden === (series.hidden === true)
          ? series
          : { ...series, hidden };
      }),
    };
  }

  /** Ids of the series hidden, which the legend lists dimmed. */
  getHiddenSeries(): string[] {
    return this.shape.series
      .filter(series => series.hidden === true)
      .map(series => series.id);
  }

  /**
   * Hides the series with these ids, and shows every other. Hidden series
   * keep their data and colors, so showing them again is instant.
   */
  setHiddenSeries(ids: Iterable<string>): void {
    const hidden = new Set(ids);
    if (setsEqual(hidden, new Set(this.getHiddenSeries()))) {
      return;
    }
    const overrides = new Map<string, boolean>();
    hidden.forEach(id => overrides.set(id, true));
    this.dataShape.series.forEach(series => {
      overrides.set(series.id, hidden.has(series.id));
    });
    this.visibilityOverrides = overrides;
    this.shape = this.applyVisibility(toPlotShape(this.dataShape, this.scales));
    this.renderer?.setShape(this.shape);
    this.invalidate();
    this.invalidateHover();
    this.emit('visibilitychanged', { hiddenSeries: this.getHiddenSeries() });
  }

  /** Hides a series if shown, or shows it if hidden, as a legend click does. */
  toggleSeries(id: string): void {
    this.setHiddenSeries(toggleHidden(new Set(this.getHiddenSeries()), id));
  }

  /**
   * Shows a series alone, as a legend double click does, or every series if
   * the others are all hidden already.
   */
  isolateSeries(id: string): void {
    this.setHiddenSeries(
      isolateHidden(
        new Set(this.getHiddenSeries()),
        id,
        this.shape.series.filter(isLegendListed).map(series => series.id)
      )
    );
  }

  /**
   * Replaces the axes' scales, in place of the shape's. Pass `undefined` to
   * go back to the shape's scale for an axis. The plot reloads its data, since
   * where every point sits has changed.
   */
  setScales({ x, y }: { x?: PlotScale; y?: PlotScale }): void {
    if (x === this.options.xScale && y === this.options.yScale) {
      return;
    }
    this.options = { ...this.options, xScale: x, yScale: y };
    if (this.setDataShape(this.dataShape)) {
      this.handleRescale();
    }
  }

  /** Data already held is in the old scales' units, so load it all again. */
  private handleRescale(): void {
    const previousArea = this.getPlotArea();
    this.seriesStates.clear();
    // What is drawn is in the old scales' units, so nothing can move from it
    this.animator.stopAll();
    this.viewAnimation = undefined;
    this.dataChangesShown = this.dataChangeCount;
    this.renderer?.setShape(this.shape);
    this.updateHomeViewport();
    if (!this.isViewportPinned) {
      this.viewport = this.homeViewport;
    }
    this.syncAxisLinks(!this.isViewportPinned);
    this.pushViewport();
    this.tickLabelMargins = new Map();
    this.layoutIfAreaChanged(previousArea);
    this.emit('viewportchanged', { viewport: this.getViewport() });
    this.scheduleDataRequest();
    this.invalidate();
  }

  /**
   * Home is the shape's bounds in plot units, or else the bounds of the data
   * loaded, for bounds that have no position on a scale.
   */
  private updateHomeViewport(): void {
    this.updateAxisHomes();
    const { bounds } = this.shape;
    this.isHomeFromData = bounds == null && this.dataShape.bounds != null;
    if (bounds != null) {
      this.homeViewport = this.fitAspect(padBounds(bounds));
      return;
    }
    let dataBounds: Bounds | undefined;
    if (this.isHomeFromData) {
      this.shape.series.forEach(series => {
        const data = this.getTargetSeriesData(series.id);
        if (data != null) {
          dataBounds = unionBounds(dataBounds, getSeriesBounds(data));
        }
      });
    }
    this.homeViewport =
      dataBounds != null
        ? this.fitAspect(padBounds(dataBounds))
        : DEFAULT_VIEWPORT;
  }

  /**
   * Home for each axis besides the primary ones: its range, or else the
   * union of the bounds of its series, or else of the data loaded for them.
   */
  private updateAxisHomes(): void {
    const homes = new Map<string, PlotRange>();
    let isFromData = false;
    (this.shape.axes ?? []).forEach(axis => {
      const isX = axis.dimension === 'x';
      const series = this.shape.series.filter(descriptor =>
        isX ? descriptor.xAxis === axis.id : descriptor.yAxis === axis.id
      );
      let range = axis.range;
      if (range == null) {
        series.forEach(({ bounds }) => {
          if (bounds != null) {
            range = isX
              ? unionRange(range, bounds.xMin, bounds.xMax)
              : unionRange(range, bounds.yMin, bounds.yMax);
          }
        });
      }
      if (range == null && series.length > 0) {
        isFromData = true;
        series.forEach(({ id }) => {
          const data = this.getTargetSeriesData(id);
          const bounds = data != null ? getSeriesBounds(data) : undefined;
          if (bounds != null) {
            range = isX
              ? unionRange(range, bounds.xMin, bounds.xMax)
              : unionRange(range, bounds.yMin, bounds.yMax);
          }
        });
      }
      if (range != null) {
        homes.set(axis.id, padRange(range));
      }
    });
    this.axisHomes = homes;
    this.isAxisHomeFromData = isFromData;
  }

  getTheme(): PlotTheme {
    return this.theme;
  }

  /** The points under the cursor, if any, in data units. */
  getHover(): PlotHover | undefined {
    return hoverToData(this.hover, this.scales);
  }

  /** Changes what is drawn while hovering. See {@link PlotViewOptions.tooltip}. */
  setTooltip(tooltip: boolean | PlotTooltipOptions | undefined): void {
    this.tooltip = resolveTooltipOptions(tooltip);
    this.invalidateHover();
  }

  /**
   * Changes how series move when their data changes. See
   * {@link PlotViewOptions.animation}. Turning it off ends any animation
   * running on its final frame.
   */
  setAnimation(animation: boolean | PlotAnimationOptions | undefined): void {
    this.animator.options = resolveAnimationOptions(animation);
    if (this.animator.options == null) {
      const isMoving = this.animator.settleAll();
      if (isMoving || this.viewAnimation != null) {
        this.viewAnimation = undefined;
        this.invalidate();
      }
    }
  }

  /**
   * The data a series is drawn from once any animation ends, which is what
   * its bounds and colors follow.
   */
  private getTargetSeriesData(id: string): SeriesData | undefined {
    return this.animator.getTarget(id) ?? this.renderer?.getSeriesData?.(id);
  }

  /** True if a series of this descriptor may move rather than jump. */
  private canAnimate(descriptor: SeriesDescriptor): boolean {
    return (
      this.animator.options != null &&
      this.renderer?.getSeriesData != null &&
      isAnimatedSeriesType(descriptor.type)
    );
  }

  /**
   * Hands the renderer a series' new data from the source: moving to it if
   * asked, sending a series already on its way to it instead if allowed, or
   * else at once.
   */
  private showSeriesData(
    descriptor: SeriesDescriptor,
    data: SeriesData,
    isAnimated: boolean,
    isRetargetable: boolean
  ): void {
    const { renderer } = this;
    if (renderer == null) {
      return;
    }
    const { id } = descriptor;
    if (this.canAnimate(descriptor)) {
      const displayed = isAnimated ? renderer.getSeriesData?.(id) : undefined;
      if (displayed != null && this.animator.canMove(displayed, data)) {
        this.animator.move(id, displayed, data);
        return;
      }
      if (
        isRetargetable &&
        data.length <= (this.animator.options?.maxPoints ?? 0) &&
        this.animator.retarget(id, data)
      ) {
        return;
      }
    }
    this.animator.stop(id);
    renderer.setSeriesData(id, data);
  }

  getLegendPosition(): PlotLegendPosition {
    return this.legendPosition;
  }

  /** Moves the legend. See {@link PlotViewOptions.legendPosition}. */
  setLegendPosition(position: PlotLegendPosition | undefined): void {
    const next = position ?? 'overlay';
    if (next === this.legendPosition) {
      return;
    }
    const previousArea = this.getPlotArea();
    this.legendPosition = next;
    this.layoutIfAreaChanged(previousArea);
    this.invalidate();
  }

  setSize(width: number, height: number): void {
    if (width === this.width && height === this.height) {
      return;
    }
    this.width = width;
    this.height = height;
    this.layout();
  }

  /** Sizes and positions the canvases for the current size and margins. */
  private layout(): void {
    const { width, height } = this;
    if (width <= 0 || height <= 0) {
      return;
    }

    const ratio = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    const area = this.getPlotArea();
    this.axesCanvas.style.width = `${width}px`;
    this.axesCanvas.style.height = `${height}px`;
    this.axisPainter.resize(width, height, ratio);
    this.barLabelPainter.resize(width, height, ratio);
    this.legendPainter.resize(width, height, ratio);
    this.hoverPainter.resize(width, height, ratio);
    this.invalidateHover();

    this.dataCanvas.style.left = `${area.left}px`;
    this.dataCanvas.style.top = `${area.top}px`;
    this.dataCanvas.style.width = `${area.width}px`;
    this.dataCanvas.style.height = `${area.height}px`;
    this.renderer?.resize(area.width, area.height, ratio);
    this.refitAspect();
    this.invalidate();

    // The pixel budget changed, so even complete series may need more detail
    this.scheduleDataRequest();
  }

  /** Shows a region, given in data units. */
  setViewport(viewport: Bounds): void {
    const plotViewport = toPlotBounds(viewport, this.scales);
    if (plotViewport != null) {
      this.setPlotViewport(plotViewport);
    }
  }

  private setPlotViewport(viewport: Bounds): void {
    // An explicit viewport stops the plot from following incoming data
    this.isViewportPinned = true;
    this.viewRevision += 1;
    this.viewAnimation = undefined;
    const previous = this.viewport;
    this.applyViewport(viewport);
    this.scheduleRelayout(previous);
  }

  /** The range every axis shows, in data units, by id. */
  getAxisRanges(): PlotAxisRanges {
    const ranges: PlotAxisRanges = {};
    getShapeAxes(this.shape).forEach(({ id, dimension }) => {
      const [min, max] = this.getAxisRange(id, dimension);
      let scale = dimension === 'x' ? this.scales.x : this.scales.y;
      if (id !== PRIMARY_X_AXIS && id !== PRIMARY_Y_AXIS) {
        scale = this.scales.axes?.get(id) ?? linearScale;
      }
      ranges[id] = { min: scale.fromPlot(min), max: scale.fromPlot(max) };
    });
    return ranges;
  }

  /**
   * Fires `relayout` once the viewport settles, if it moved from `previous`:
   * when the drag in progress ends, or after the wheel or calls stop.
   */
  private scheduleRelayout(previous: Bounds): void {
    if (boundsEqual(previous, this.viewport)) {
      return;
    }
    this.isRelayoutPending = true;
    if (this.relayoutTimeout != null) {
      clearTimeout(this.relayoutTimeout);
      this.relayoutTimeout = undefined;
    }
    if (this.dragOrigin != null) {
      return;
    }
    this.relayoutTimeout = setTimeout(() => {
      this.relayoutTimeout = undefined;
      this.flushRelayout();
    }, RELAYOUT_DELAY_MS);
  }

  private flushRelayout(): void {
    if (!this.isRelayoutPending || this.isDestroyed) {
      return;
    }
    this.isRelayoutPending = false;
    this.emit('relayout', {
      viewport: this.getViewport(),
      axes: this.getAxisRanges(),
    });
  }

  /**
   * Shows a region in plot units. `force` applies it even if the viewport is
   * already there, for when the axes besides the primary ones have moved.
   */
  private applyViewport(requested: Bounds, force = false): void {
    const viewport = this.fitAspect(requested);
    this.rememberAspectZoom(viewport);
    if (!force && boundsEqual(viewport, this.viewport)) {
      return;
    }
    this.viewport = viewport;
    this.pushViewport();
    this.emit('viewportchanged', { viewport: this.getViewport() });
    // A series the renderer holds in full cannot yield more data for a new
    // viewport, so panning and zooming it costs nothing but a redraw
    if (this.hasIncompleteSeries()) {
      this.scheduleDataRequest();
    }
    this.invalidate();
  }

  private rememberAspectZoom(viewport: Bounds): void {
    if (this.getAspectRatio() != null && this.width > 0) {
      this.aspectXPerPixel =
        (viewport.xMax - viewport.xMin) / this.getPlotArea().width;
    }
  }

  /**
   * Keeps the aspect ratio through a resize: home is fitted again, and a
   * plot the user has moved keeps its middle and zoom, showing more or less
   * around it.
   */
  private refitAspect(): void {
    if (this.getAspectRatio() == null) {
      return;
    }
    const previous = this.viewport;
    this.updateHomeViewport();
    let viewport: Bounds;
    if (this.isViewportPinned) {
      viewport = this.fitAspect(this.viewport, this.aspectXPerPixel);
    } else {
      viewport = this.homeViewport;
    }
    this.rememberAspectZoom(viewport);
    if (boundsEqual(previous, viewport)) {
      return;
    }
    this.viewport = viewport;
    this.syncAxisLinks(!this.isViewportPinned);
    this.pushViewport();
    this.emit('viewportchanged', { viewport: this.getViewport() });
  }

  private hasIncompleteSeries(): boolean {
    return this.shape.series.some(
      descriptor => this.seriesStates.get(descriptor.id)?.complete !== true
    );
  }

  resetViewport(): void {
    this.isViewportPinned = false;
    this.viewRevision += 1;
    this.viewAnimation = undefined;
    const previous = this.viewport;
    this.applyHome();
    this.scheduleRelayout(previous);
  }

  /** Shows home, with every axis at its own home. */
  private applyHome(): void {
    const isLinked = this.syncAxisLinks(true);
    this.applyViewport(this.homeViewport, isLinked);
  }

  /**
   * Replaces the theme overrides. They are applied on top of the CSS theme, so
   * passing `undefined` returns the plot to following the page theme.
   */
  setTheme(overrides: PlotThemeOverrides | undefined): void {
    this.themeOverrides = overrides;
    this.refreshTheme();
  }

  /**
   * Re-reads the CSS theme and applies it if anything changed. Called
   * automatically on page theme changes unless `followCssTheme` is false; call
   * it directly after changing CSS variables on an ancestor of the container.
   */
  refreshTheme(): void {
    if (this.isDestroyed) {
      return;
    }
    const theme = createPlotThemeFromElement(
      this.container,
      this.themeOverrides
    );
    if (plotThemesEqual(theme, this.theme)) {
      return;
    }
    const previousArea = this.getPlotArea();
    this.theme = theme;
    this.renderer?.setTheme(theme);
    this.layoutIfAreaChanged(previousArea);
    this.emit('themechanged', { theme });
    this.invalidate();
  }

  /** Queues a redraw on the next animation frame. */
  invalidate(): void {
    this.dirty = true;
    this.scheduleFrame();
  }

  /** Queues a redraw of only the hover overlay, leaving the data alone. */
  private invalidateHover(): void {
    this.hoverDirty = true;
    this.scheduleFrame();
  }

  private scheduleFrame(): void {
    if (this.frame == null && !this.isDestroyed) {
      this.frame = requestAnimationFrame(this.renderFrame);
    }
  }

  /**
   * Queues a data request.
   *
   * A ticking source can fire several times in a turn, and each request
   * supersedes the last anyway, so they collapse into one. This deliberately
   * does not use `requestAnimationFrame`: that never fires in a hidden tab, and
   * a plot should still have its data ready when the tab is brought forward.
   */
  private scheduleDataRequest(): void {
    if (this.requestTimeout != null || this.isDestroyed) {
      return;
    }
    this.requestTimeout = setTimeout(() => {
      this.requestTimeout = undefined;
      this.requestData();
    }, 0);
  }

  private renderFrame(): void {
    this.frame = undefined;
    if (this.isDestroyed) {
      return;
    }
    const isHoverDirty = this.hoverDirty || this.dirty;
    this.hoverDirty = false;
    this.withDrawnView(() => {
      if (this.dirty) {
        this.dirty = false;
        this.renderData();
      }
      // The data or viewport may have moved under a cursor that has not
      if (isHoverDirty) {
        this.renderHover();
      }
    });
  }

  private snapshotView(): PlotView2D {
    return {
      viewport: this.viewport,
      axisLinks: new Map(
        Array.from(this.axisLinks, ([id, link]) => [id, { ...link }])
      ),
    };
  }

  /**
   * The view drawn now while easing to the latest after following data, or
   * undefined once there.
   */
  private getEasedView(now: number): PlotView2D | undefined {
    const animation = this.viewAnimation;
    if (animation == null) {
      return undefined;
    }
    const { options } = this.animator;
    const progress = (now - animation.start) / (options?.duration ?? 1);
    if (!(progress < 1) || options == null) {
      this.viewAnimation = undefined;
      return undefined;
    }
    const { from } = animation;
    const viewport = interpolateBounds(
      from.viewport,
      this.viewport,
      progress,
      animation.ease
    );
    // Each other axis eases its own range, by linking it to the eased viewport
    const axisLinks = new Map<string, AxisLink>();
    this.axisLinks.forEach((link, id) => {
      const isX =
        this.shape.axes?.find(axis => axis.id === id)?.dimension !== 'y';
      const [min, max] = isX
        ? (['xMin', 'xMax'] as const)
        : (['yMin', 'yMax'] as const);
      const toRange = (view: Bounds, axisLink: AxisLink | undefined) => {
        const each = axisLink ?? { scale: 1, offset: 0 };
        return {
          xMin: view[min] * each.scale + each.offset,
          xMax: view[max] * each.scale + each.offset,
          yMin: 0,
          yMax: 0,
        };
      };
      const range = interpolateBounds(
        toRange(from.viewport, from.axisLinks.get(id)),
        toRange(this.viewport, link),
        progress,
        animation.ease
      );
      const span = viewport[max] - viewport[min];
      const scale = span !== 0 ? (range.xMax - range.xMin) / span : link.scale;
      axisLinks.set(id, { scale, offset: range.xMin - viewport[min] * scale });
    });
    return { viewport, axisLinks };
  }

  /**
   * Runs `draw` with the view eased partway to the latest, if it is easing,
   * and hands the renderer whichever view it draws.
   */
  private withDrawnView(draw: () => void): void {
    const eased = this.getEasedView(performance.now());
    if (eased == null) {
      if (this.isEasedViewPushed) {
        this.isEasedViewPushed = false;
        this.pushViewport();
      }
      draw();
      return;
    }
    const { viewport, axisLinks } = this;
    this.viewport = eased.viewport;
    this.axisLinks = eased.axisLinks;
    try {
      this.pushViewport();
      this.isEasedViewPushed = true;
      draw();
    } finally {
      this.viewport = viewport;
      this.axisLinks = axisLinks;
    }
  }

  /**
   * Runs `follow`, which moves the view to follow the data, and eases the
   * view there from where it is drawn when animating, once data is shown.
   */
  private followData(follow: () => void): void {
    const now = performance.now();
    const eased = this.getEasedView(now);
    const from = eased ?? this.snapshotView();
    follow();
    if (
      this.animator.options != null &&
      this.seriesStates.size > 0 &&
      !this.isDestroyed &&
      (!boundsEqual(from.viewport, this.viewport) ||
        !axisLinksEqual(from.axisLinks, this.axisLinks))
    ) {
      this.viewAnimation = {
        from,
        // An easing interrupted carries on at speed
        ease: eased != null ? easeOutCubic : easeInOutCubic,
        start: now,
      };
      this.invalidate();
    }
  }

  private renderData(): void {
    this.fitTickLabels();
    const now = performance.now();
    // Before anything reads the data back, such as the legend
    const isAnimating =
      this.renderer != null &&
      this.animator.update(now, new Set(this.shape.series.map(({ id }) => id)));
    const overlay = this.updatePendingOverlay(now);
    this.axisPainter.paint(
      this.width,
      this.height,
      this.getPlotArea(),
      this.viewport,
      this.shape,
      this.theme,
      overlay == null
        ? undefined
        : {
            ranges: overlay.ranges,
            opacity: this.getPendingOpacity(overlay, now),
          },
      this.getPlacedAxes()
    );
    const { renderer } = this;
    this.legendPainter.paint(
      this.width,
      this.height,
      this.getPlotArea(),
      this.shape,
      this.theme,
      this.legendPosition,
      this.getColorBarWidth(),
      id => this.getTargetSeriesData(id)
    );
    const isFading = this.updateSeriesResolutions(now);
    renderer?.render();
    this.barLabelPainter.paint({
      width: this.width,
      height: this.height,
      area: this.getPlotArea(),
      viewport: this.viewport,
      seriesViewports: this.getSeriesViewports(),
      shape: this.shape,
      theme: this.theme,
      getSeriesData: id => renderer?.getSeriesData?.(id),
    });
    this.emit('frame', {});
    if (
      isFading ||
      isAnimating ||
      this.viewAnimation != null ||
      this.isPendingOverlayAnimating(now)
    ) {
      this.invalidate();
    }
  }

  /**
   * Hit tests the cursor and draws the hover overlay. Hit testing scans the
   * data the renderer holds, so it is skipped when nothing would show it.
   */
  private renderHover(): void {
    const { pointer, renderer } = this;
    const area = this.getPlotArea();
    const seriesViewports = this.getSeriesViewports();
    let hover: PlotHover | undefined;
    if (
      pointer != null &&
      renderer?.getSeriesData != null &&
      (isTooltipVisible(this.tooltip) || this.hasListeners('hover'))
    ) {
      hover = findHover({
        shape: this.shape,
        viewport: this.viewport,
        seriesViewports,
        area,
        cursor: { x: pointer.x - area.left, y: pointer.y - area.top },
        theme: this.theme,
        getSeriesData: id => renderer.getSeriesData?.(id),
      });
      hover = this.toPlotStackedValues(hover);
    }
    const previous = this.hover;
    this.hover = hover;
    this.hoverPainter.paint({
      width: this.width,
      height: this.height,
      area,
      viewport: this.viewport,
      seriesViewports,
      axes: this.getPlacedAxes(),
      shape: this.shape,
      theme: this.theme,
      hover,
      options: this.tooltip,
      zoomBox: this.getZoomBoxRect(),
      getSeriesData: id => renderer?.getSeriesData?.(id),
    });
    if (!hoverPointsEqual(previous, hover)) {
      this.emit('hover', { hover: hoverToData(hover, this.scales) });
    }
  }

  /**
   * A stacked area's own value is its top less its base in data units, which
   * on a scale that is not linear is not the difference of their positions.
   * The tooltip formats positions, so the value is given as the position of
   * that difference.
   */
  private toPlotStackedValues(
    hover: PlotHover | undefined
  ): PlotHover | undefined {
    if (hover == null || isAllLinear(this.scales)) {
      return hover;
    }
    return {
      ...hover,
      points: hover.points.map(point => {
        const { y } = getSeriesScales(point, this.scales);
        return point.value == null ||
          isLinearScale(y) ||
          point.type === 'choropleth'
          ? point
          : {
              ...point,
              value: y.toPlot(
                y.fromPlot(point.y) - y.fromPlot(point.y - point.value)
              ),
            };
      }),
    };
  }

  /**
   * X ranges in view where a downsampled series has data that its loaded
   * table does not cover yet, such as the edges uncovered by zooming out.
   */
  private getPendingRanges(): XRange[] {
    if (this.options.smoothZoom === false) {
      return [];
    }
    const { xMin, xMax } = this.viewport;
    const area = this.getPlotArea();
    const minWidth = area.width > 0 ? (xMax - xMin) / area.width : 0;
    const ranges: XRange[] = [];
    const add = (min: number, max: number): void => {
      // Slivers under a pixel are rounding, not missing data
      if (max - min > minWidth) {
        ranges.push([min, max]);
      }
    };
    for (let i = 0; i < this.shape.series.length; i += 1) {
      const descriptor = this.shape.series[i];
      const state = this.seriesStates.get(descriptor.id);
      const isPrimaryX =
        descriptor.xAxis == null || descriptor.xAxis === PRIMARY_X_AXIS;
      const bounds =
        descriptor.bounds ?? (isPrimaryX ? this.shape.bounds : undefined);
      if (state != null && !state.complete && bounds != null) {
        // Ranges on another x axis are hatched where they fall on the primary
        const link = isPrimaryX
          ? undefined
          : this.axisLinks.get(descriptor.xAxis as string);
        const toPrimary = (value: number): number =>
          link == null ? value : (value - link.offset) / link.scale;
        const low = Math.max(xMin, toPrimary(bounds.xMin));
        const high = Math.min(xMax, toPrimary(bounds.xMax));
        const min = toPrimary(state.xCoverage.min);
        const max = toPrimary(state.xCoverage.max);
        add(low, Math.min(high, min));
        add(Math.max(low, max), high);
      }
    }
    return mergeRanges(ranges);
  }

  private getPendingOpacity(overlay: PendingOverlay, now: number): number {
    if (overlay.clearedAt != null) {
      const progress = (now - overlay.clearedAt) / PENDING_FADE_OUT_MS;
      return (overlay.clearedOpacity ?? 0) * Math.max(0, 1 - progress);
    }
    const progress =
      (now - overlay.shownAt - PENDING_SHOW_DELAY_MS) / PENDING_FADE_IN_MS;
    return Math.min(1, Math.max(0, progress));
  }

  /** Brings the pending overlay up to date with the data held. */
  private updatePendingOverlay(now: number): PendingOverlay | undefined {
    const ranges = this.getPendingRanges();
    const overlay = this.pendingOverlay;
    if (ranges.length > 0) {
      if (overlay == null) {
        this.pendingOverlay = { ranges, shownAt: now };
      } else if (overlay.clearedAt != null) {
        // Pick the fade in back up from wherever the fade out had got to
        const opacity = this.getPendingOpacity(overlay, now);
        this.pendingOverlay = {
          ranges,
          shownAt: now - PENDING_SHOW_DELAY_MS - opacity * PENDING_FADE_IN_MS,
        };
      } else {
        overlay.ranges = ranges;
      }
    } else if (overlay != null && overlay.clearedAt == null) {
      overlay.clearedOpacity = this.getPendingOpacity(overlay, now);
      overlay.clearedAt = now;
    }
    if (
      this.pendingOverlay?.clearedAt != null &&
      this.getPendingOpacity(this.pendingOverlay, now) <= 0
    ) {
      this.pendingOverlay = undefined;
    }
    return this.pendingOverlay;
  }

  private isPendingOverlayAnimating(now: number): boolean {
    const overlay = this.pendingOverlay;
    if (overlay == null) {
      return false;
    }
    const opacity = this.getPendingOpacity(overlay, now);
    return overlay.clearedAt != null ? opacity > 0 : opacity < 1;
  }

  /** Plot units of a viewport per CSS pixel on screen, on each axis. */
  private getScreenPerPixel(viewport = this.viewport): {
    x: number;
    y: number;
  } {
    const { width, height } = this.getPlotArea();
    return {
      x: width > 0 ? (viewport.xMax - viewport.xMin) / width : 0,
      y: height > 0 ? (viewport.yMax - viewport.yMin) / height : 0,
    };
  }

  /**
   * How far a series' viewport is zoomed in past the resolution of its data.
   */
  private getStretch(state: SeriesState, viewport: Bounds): number {
    const { x } = this.getScreenPerPixel(viewport);
    return x > 0 ? state.xPerPixel / x : 1;
  }

  /** The pixel grid to tell the renderer a series' data was made for. */
  private getResolution(state: SeriesState): SeriesResolution | undefined {
    // Complete data is exact at any zoom, so only downsampled data goes stale
    if (
      this.options.smoothZoom === false ||
      state.complete ||
      state.isSharp === true
    ) {
      return undefined;
    }
    return {
      xOrigin: state.xCoverage.min,
      xPerPixel: state.xPerPixel,
      yOrigin: state.yOrigin,
      yPerPixel: state.yPerPixel,
    };
  }

  private static getRetainedOpacity(state: SeriesState, now: number): number {
    if (state.fadeStart == null) {
      return 0;
    }
    const progress = (now - state.fadeStart) / RETAINED_FADE_MS;
    return progress < 1 ? (1 - progress) ** 2 : 0;
  }

  /**
   * Milliseconds until all retained data and pending overlay have faded out,
   * and every series has finished moving.
   */
  private getRemainingFadeMs(now: number): number {
    let remaining = 0;
    const overlay = this.pendingOverlay;
    if (overlay?.clearedAt != null && (overlay.clearedOpacity ?? 0) > 0) {
      remaining = overlay.clearedAt + PENDING_FADE_OUT_MS - now;
    }
    this.seriesStates.forEach(state => {
      if (state.fadeStart != null) {
        remaining = Math.max(
          remaining,
          state.fadeStart + RETAINED_FADE_MS - now
        );
      }
    });
    remaining = Math.max(remaining, this.animator.getRemainingMs(now));
    if (this.viewAnimation != null) {
      remaining = Math.max(
        remaining,
        this.viewAnimation.start + (this.animator.options?.duration ?? 0) - now
      );
    }
    return remaining;
  }

  /**
   * Pushes each series' resolution and the opacity of any stale data fading
   * out under it to the renderer. Returns true while anything is still fading.
   */
  private updateSeriesResolutions(now: number): boolean {
    const { renderer } = this;
    let isFading = false;
    for (let i = 0; i < this.shape.series.length; i += 1) {
      const descriptor = this.shape.series[i];
      const { id } = descriptor;
      const state = this.seriesStates.get(id);
      if (state != null) {
        const viewport = this.getSeriesViewportInPlot(descriptor);
        if (this.getStretch(state, viewport) < STALE_STRETCH_THRESHOLD) {
          state.yOrigin = viewport.yMin;
          state.yPerPixel = this.getScreenPerPixel(viewport).y;
        }
        renderer?.setSeriesResolution?.(id, this.getResolution(state));
        if (state.fadeStart != null) {
          const opacity = PlotView.getRetainedOpacity(state, now);
          renderer?.setRetainedSeriesOpacity?.(id, opacity);
          if (opacity > 0) {
            isFading = true;
          } else {
            state.fadeStart = undefined;
          }
        }
      }
    }
    return isFading;
  }

  /**
   * Asks the source for the data needed to draw the current viewport at the
   * current size. In-flight requests are aborted so only the latest wins.
   */
  requestData(): void {
    if (this.renderer == null || this.width <= 0 || this.height <= 0) {
      return;
    }
    this.abortController?.abort();
    const abortController = new AbortController();
    this.abortController = abortController;
    this.requestRevision += 1;
    const revision = this.requestRevision;
    const area = this.getPlotArea();
    const pixelSize = { width: area.width, height: area.height };
    const { scales } = this;
    const dataChanges = this.dataChangeCount;
    // Data asked for again because it changed moves to its new positions
    const isDataChange = dataChanges > this.dataChangesShown;
    const { viewRevision } = this;

    this.container.setAttribute('data-dh-plot-status', 'loading');
    this.pendingRequests += 1;

    const requests = this.shape.series.map(async descriptor => {
      // Each series is asked for in the units of the axes it is drawn on
      const viewport = this.getSeriesViewportInPlot(descriptor);
      const seriesScales = getSeriesScales(descriptor, scales);
      const xPerPixel = (viewport.xMax - viewport.xMin) / area.width;
      const request: SeriesDataRequest = {
        seriesId: descriptor.id,
        viewport: fromPlotBounds(viewport, seriesScales),
        pixelSize,
        style: descriptor.style ?? {},
        signal: abortController.signal,
        ...(isLinearScale(seriesScales.x) ? {} : { xScale: seriesScales.x }),
        ...(isLinearScale(seriesScales.y) ? {} : { yScale: seriesScales.y }),
      };
      const result = await this.source.requestSeriesData(request);
      const { renderer } = this;
      if (
        revision === this.requestRevision &&
        !this.isDestroyed &&
        renderer != null &&
        // Data for scales since replaced would land in the wrong place
        scales === this.scales
      ) {
        const { id } = descriptor;
        const previous = this.seriesStates.get(id);
        const xResolution = result.xResolution ?? xPerPixel;
        const coverage = result.xCoverage;
        const coverageMin = coverage && seriesScales.x.toPlot(coverage.min);
        const coverageMax = coverage && seriesScales.x.toPlot(coverage.max);
        const state: SeriesState = {
          complete: result.complete,
          ...(descriptor.type === 'choropleth' ? { isSharp: true } : {}),
          xPerPixel: xResolution,
          xCoverage:
            coverageMin != null &&
            coverageMax != null &&
            Number.isFinite(coverageMin) &&
            Number.isFinite(coverageMax)
              ? { min: coverageMin, max: coverageMax }
              : { min: viewport.xMin, max: viewport.xMax },
          // Scale the y grid with the x resolution, so lines of data that is
          // still stale stay as thick relative to its blocks as before
          yOrigin: previous?.yOrigin ?? viewport.yMin,
          yPerPixel:
            previous != null
              ? previous.yPerPixel * (xResolution / previous.xPerPixel)
              : this.getScreenPerPixel(viewport).y,
          fadeStart: previous?.fadeStart,
          viewRevision,
        };
        // Finer data fills in over the stale data it replaces, which fades out
        const isSameView = previous?.viewRevision === viewRevision;
        const plotData = toPlotSeriesData(result.data, seriesScales);
        // An animating series moves to data the plot asked for while
        // following its own data, rather than fading it in where it lands
        const isMoving =
          isSameView &&
          this.canAnimate(descriptor) &&
          plotData.length <= (this.animator.options?.maxPoints ?? 0);
        let isRetained = false;
        if (
          !isMoving &&
          previous != null &&
          renderer.retainSeriesData != null &&
          this.getResolution(previous) != null &&
          xResolution < previous.xPerPixel &&
          this.getStretch(previous, this.getSeriesViewportInPlot(descriptor)) >=
            STALE_STRETCH_THRESHOLD
        ) {
          renderer.retainSeriesData(id);
          state.fadeStart = performance.now();
          isRetained = true;
        }
        this.seriesStates.set(id, state);
        this.showSeriesData(
          descriptor,
          plotData,
          isDataChange && isSameView && !isRetained,
          isSameView && !isRetained
        );
        renderer.setSeriesResolution?.(id, this.getResolution(state));
      }
    });

    Promise.all(requests)
      .then(() => {
        if (revision === this.requestRevision) {
          this.dataChangesShown = Math.max(this.dataChangesShown, dataChanges);
          this.fitHomeToData();
          this.invalidate();
        }
      })
      .catch(error => {
        if (!abortController.signal.aborted) {
          log.error('Failed to load plot data', error);
          this.emit('error', { error });
        }
      })
      .finally(() => {
        this.pendingRequests -= 1;
        this.reportIdleWhenSettled();
      });
  }

  /**
   * Moves home to the data loaded, when the shape's bounds have no position
   * on the scales, and follows it there until the user takes control.
   */
  private fitHomeToData(): void {
    if (!this.isHomeFromData && !this.isAxisHomeFromData) {
      return;
    }
    this.followData(() => {
      const previous = this.homeViewport;
      this.updateHomeViewport();
      if (!this.isViewportPinned) {
        const isLinked = this.syncAxisLinks(true);
        if (isLinked || !boundsEqual(previous, this.homeViewport)) {
          this.applyViewport(this.homeViewport, isLinked);
        }
      }
    });
  }

  /**
   * Reports the plot ready once no requests are outstanding and any stale data
   * has faded out, so a ready plot is showing its final, sharp data.
   */
  private reportIdleWhenSettled(): void {
    if (this.idleTimeout != null) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = undefined;
    }
    if (this.pendingRequests !== 0 || this.isDestroyed) {
      return;
    }
    const now = performance.now();
    // The overlay is otherwise only updated on the next frame
    this.updatePendingOverlay(now);
    const remaining = this.getRemainingFadeMs(now);
    if (remaining > 0) {
      this.idleTimeout = setTimeout(() => {
        this.idleTimeout = undefined;
        this.reportIdleWhenSettled();
      }, remaining);
      return;
    }
    this.container.setAttribute('data-dh-plot-status', 'ready');
    this.emit('idle', {});
  }

  private handleShapeChanged({ shape }: { shape: PlotShape }): void {
    const previousArea = this.getPlotArea();
    if (this.setDataShape(shape)) {
      this.applyInitialViewport();
      this.emit('shapechanged', { shape });
      this.handleRescale();
      return;
    }
    const isInitialViewport = this.applyInitialViewport();
    this.renderer?.setShape(this.shape);
    // Axis titles and a legend beside the plot change the space around the data
    this.layoutIfAreaChanged(previousArea);
    let isLinked = false;
    this.followData(() => {
      if (this.shape.bounds != null) {
        this.updateHomeViewport();
        isLinked = this.syncAxisLinks(!this.isViewportPinned);
        // Until the user takes control, keep newly appended data in view
        if (!this.isViewportPinned) {
          this.applyViewport(this.homeViewport, isLinked);
        }
      } else {
        if (shape.bounds != null) {
          this.isHomeFromData = true;
        }
        this.updateAxisHomes();
        isLinked = this.syncAxisLinks(!this.isViewportPinned);
      }
    });
    // Series may have moved to other axes, or their axes may have moved
    this.pushViewport();
    if (isLinked || isInitialViewport) {
      this.scheduleDataRequest();
    }
    if (isInitialViewport) {
      this.emit('viewportchanged', { viewport: this.getViewport() });
    }
    this.emit('shapechanged', { shape });
    this.invalidate();
  }

  private handleDataChanged({
    deltas,
    resampled = false,
  }: {
    deltas: SeriesDelta[];
    resampled?: boolean;
  }): void {
    const { renderer } = this;
    if (renderer == null) {
      return;
    }
    // Deltas index into the source's data, so they only line up when the
    // renderer is holding a complete copy of the series. New regions for a
    // choropleth may be too many to draw whole, so they are asked for again,
    // for the source to downsample.
    const choropleths = new Set(
      this.shape.series
        .filter(descriptor => descriptor.type === 'choropleth')
        .map(descriptor => descriptor.id)
    );
    const applicable = deltas.filter(
      delta =>
        this.seriesStates.get(delta.seriesId)?.complete === true &&
        !(delta.type === 'replace' && choropleths.has(delta.seriesId))
    );
    if (applicable.length > 0) {
      const { scales } = this;
      const descriptors = new Map(
        this.shape.series.map(descriptor => [descriptor.id, descriptor])
      );
      this.animator.applyDeltas(
        applicable.map((sourceDelta): SeriesDelta =>
          sourceDelta.type === 'clear' || sourceDelta.type === 'trimStart'
            ? sourceDelta
            : {
                ...sourceDelta,
                data: toPlotSeriesData(
                  sourceDelta.data,
                  getSeriesScales(
                    descriptors.get(sourceDelta.seriesId) ?? {},
                    scales
                  )
                ),
              }
        ),
        {
          getDisplayed: id => renderer.getSeriesData?.(id),
          canAnimate: id => {
            const descriptor = descriptors.get(id);
            return descriptor != null && this.canAnimate(descriptor);
          },
          applyDeltas: direct => renderer.applyDeltas(direct),
          resampled,
        }
      );
      this.fitHomeToData();
      this.invalidate();
    }
    if (applicable.length < deltas.length) {
      if (this.animator.options != null && !resampled) {
        this.dataChangeCount += 1;
      }
      this.scheduleDataRequest();
    }
  }

  private handleSourceError({ error }: { error: unknown }): void {
    log.error('Plot data source error', error);
    this.emit('error', { error });
  }

  /** A point in pixels from the container, from a pointer or wheel event. */
  private toContainerPoint(event: MouseEvent): { x: number; y: number } {
    const rect = this.container.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  /**
   * The dimension of the axis at a point in the container, if the point is
   * over an axis' tick labels or title, beside the plot area.
   */
  private getAxisDimensionAt(point: {
    x: number;
    y: number;
  }): 'x' | 'y' | undefined {
    const area = this.getPlotArea();
    const right = area.left + area.width;
    const bottom = area.top + area.height;
    const isAcross = point.x >= area.left && point.x <= right;
    const isAlong = point.y >= area.top && point.y <= bottom;
    const axis = this.getPlacedAxes().find(({ side, offset, size }) => {
      const reach = offset + size;
      switch (side) {
        case 'bottom':
          return isAcross && point.y > bottom && point.y <= bottom + reach;
        case 'top':
          return isAcross && point.y < area.top && point.y >= area.top - reach;
        case 'left':
          return isAlong && point.x < area.left && point.x >= area.left - reach;
        case 'right':
          return isAlong && point.x > right && point.x <= right + reach;
        default:
          return false;
      }
    });
    return axis?.dimension;
  }

  private handleWheel(event: WheelEvent): void {
    event.preventDefault();
    const area = this.getPlotArea();
    const point = this.toContainerPoint(event);
    // Over an axis, the wheel zooms that axis alone, whatever it otherwise
    // does, unless the axes keep an aspect ratio
    const axisDimension =
      this.getAspectRatio() == null
        ? this.getAxisDimensionAt(point)
        : undefined;
    if (
      axisDimension == null &&
      this.options.wheel === 'pan' &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      let scale = 1;
      if (event.deltaMode === 1) {
        scale = WHEEL_LINE_PIXELS;
      } else if (event.deltaMode === 2) {
        scale = area.height;
      }
      let deltaX = event.deltaX * scale;
      let deltaY = event.deltaY * scale;
      // A mouse wheel only scrolls down, so shift turns it sideways
      if (event.shiftKey && deltaX === 0) {
        deltaX = deltaY;
        deltaY = 0;
      }
      // Scrolling down shows what is below, as dragging up does
      this.setPlotViewport(
        panBounds(this.viewport, -deltaX, -deltaY, {
          width: area.width,
          height: area.height,
        })
      );
      return;
    }
    const anchorX = (point.x - area.left) / area.width;
    const anchorY = 1 - (point.y - area.top) / area.height;
    const factor = event.deltaY > 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
    this.setPlotViewport(
      zoomBounds(
        this.viewport,
        axisDimension === 'y' ? 1 : factor,
        Math.min(1, Math.max(0, anchorX)),
        Math.min(1, Math.max(0, anchorY)),
        axisDimension === 'x' ? 1 : factor
      )
    );
  }

  /** A point kept within the plot area. */
  private clampToPlotArea(point: { x: number; y: number }): {
    x: number;
    y: number;
  } {
    const area = this.getPlotArea();
    return {
      x: Math.min(area.left + area.width, Math.max(area.left, point.x)),
      y: Math.min(area.top + area.height, Math.max(area.top, point.y)),
    };
  }

  /** The zoom box being dragged out, in pixels, if any. */
  private getZoomBoxRect():
    { left: number; top: number; width: number; height: number } | undefined {
    const box = this.zoomBox;
    if (box == null) {
      return undefined;
    }
    const area = this.getPlotArea();
    const { start, end } = box;
    const width = Math.abs(end.x - start.x);
    const height = Math.abs(end.y - start.y);
    // A box too thin to zoom along a side spans the whole plot along it,
    // unless the axes keep an aspect ratio, which zooms both to fit it
    const isAspect = this.getAspectRatio() != null;
    const isXOnly = !isAspect && height <= ZOOM_BOX_MIN_PIXELS;
    const isYOnly = !isAspect && width <= ZOOM_BOX_MIN_PIXELS;
    return {
      left: isYOnly && !isXOnly ? area.left : Math.min(start.x, end.x),
      top: isXOnly && !isYOnly ? area.top : Math.min(start.y, end.y),
      width: isYOnly && !isXOnly ? area.width : width,
      height: isXOnly && !isYOnly ? area.height : height,
    };
  }

  /**
   * Zooms to the box dragged out. A box too thin along one side zooms the
   * other alone, and one too small on both sides does nothing.
   */
  private zoomToBox(): void {
    const rect = this.getZoomBoxRect();
    const box = this.zoomBox;
    this.zoomBox = undefined;
    this.invalidateHover();
    if (rect == null || box == null) {
      return;
    }
    const width = Math.abs(box.end.x - box.start.x);
    const height = Math.abs(box.end.y - box.start.y);
    if (width <= ZOOM_BOX_MIN_PIXELS && height <= ZOOM_BOX_MIN_PIXELS) {
      return;
    }
    const area = this.getPlotArea();
    const { viewport } = this;
    const xPerPixel = (viewport.xMax - viewport.xMin) / area.width;
    const yPerPixel = (viewport.yMax - viewport.yMin) / area.height;
    this.setPlotViewport({
      xMin: viewport.xMin + (rect.left - area.left) * xPerPixel,
      xMax: viewport.xMin + (rect.left + rect.width - area.left) * xPerPixel,
      yMin: viewport.yMax - (rect.top + rect.height - area.top) * yPerPixel,
      yMax: viewport.yMax - (rect.top - area.top) * yPerPixel,
    });
  }

  private handlePointerDown(event: PointerEvent): void {
    const point = this.toContainerPoint(event);
    // Legend entries are clicked, never dragged
    if (this.legendPainter.hitTest(point.x, point.y) != null) {
      return;
    }
    this.container.setPointerCapture(event.pointerId);
    // A tooltip would trail the cursor across the data while panning
    this.setPointer(undefined);
    if (event.shiftKey) {
      const start = this.clampToPlotArea(this.toContainerPoint(event));
      this.zoomBox = { start, end: start };
      return;
    }
    this.dragOrigin = { x: event.clientX, y: event.clientY };
  }

  private handleHoverMove(event: PointerEvent): void {
    if (this.dragOrigin != null || this.zoomBox != null) {
      return;
    }
    const point = this.toContainerPoint(event);
    const isOverLegend = this.legendPainter.hitTest(point.x, point.y) != null;
    this.container.style.cursor = isOverLegend ? 'pointer' : '';
    // The tooltip of data under a legend entry would hide the entry
    this.setPointer(isOverLegend ? undefined : point);
  }

  private handlePointerLeave(): void {
    this.container.style.cursor = '';
    this.setPointer(undefined);
  }

  private handlePress(event: PointerEvent): void {
    const point = this.toContainerPoint(event);
    this.press = {
      ...point,
      legendItem: this.legendPainter.hitTest(point.x, point.y),
    };
  }

  /**
   * A click on a legend entry shows or hides its series, and a second click
   * on it, as the browser counts a double click, isolates it. A click on the
   * plot area reports what is there. Presses that dragged are not clicks.
   */
  private handleClick(event: MouseEvent): void {
    const { press } = this;
    const point = this.toContainerPoint(event);
    if (
      press == null ||
      Math.hypot(point.x - press.x, point.y - press.y) > CLICK_SLOP_PIXELS
    ) {
      return;
    }
    const legendItem = this.legendPainter.hitTest(point.x, point.y);
    if (legendItem != null) {
      if (legendItem === press.legendItem) {
        this.clickLegendItem(
          legendItem,
          event.detail >= 2 && legendItem === this.lastLegendClick
        );
      }
      return;
    }
    this.lastLegendClick = undefined;
    if (this.hasListeners('click')) {
      const click = this.findClick(point);
      if (click != null) {
        this.emit('click', click);
      }
    }
  }

  private clickLegendItem(seriesId: string, isDouble: boolean): void {
    const descriptor = this.shape.series.find(({ id }) => id === seriesId);
    if (descriptor == null) {
      return;
    }
    this.lastLegendClick = isDouble ? undefined : seriesId;
    const event = createLegendClickEvent(
      seriesId,
      descriptor.name,
      new Set(this.getHiddenSeries())
    );
    this.emit(isDouble ? 'legenddoubleclick' : 'legendclick', event);
    if (event.defaultPrevented) {
      return;
    }
    if (isDouble) {
      this.isolateSeries(seriesId);
    } else {
      this.toggleSeries(seriesId);
    }
  }

  /** What is at a point in pixels from the container, if it is on the plot area. */
  private findClick(point: { x: number; y: number }): PlotClick | undefined {
    const area = this.getPlotArea();
    const cursor = { x: point.x - area.left, y: point.y - area.top };
    if (
      !(area.width > 0) ||
      !(area.height > 0) ||
      cursor.x < 0 ||
      cursor.y < 0 ||
      cursor.x > area.width ||
      cursor.y > area.height
    ) {
      return undefined;
    }
    const { renderer, viewport } = this;
    const hover =
      renderer?.getSeriesData != null
        ? this.toPlotStackedValues(
            findHover({
              shape: this.shape,
              viewport,
              seriesViewports: this.getSeriesViewports(),
              area,
              cursor,
              theme: this.theme,
              getSeriesData: id => renderer.getSeriesData?.(id),
            })
          )
        : undefined;
    const plotX =
      viewport.xMin + (cursor.x / area.width) * (viewport.xMax - viewport.xMin);
    const plotY =
      viewport.yMax -
      (cursor.y / area.height) * (viewport.yMax - viewport.yMin);
    const data = hoverToData(
      hover ?? { x: plotX, y: plotY, points: [] },
      this.scales
    ) as PlotHover;
    return { x: data.x, y: data.y, points: data.points };
  }

  private setPointer(pointer: { x: number; y: number } | undefined): void {
    if (pointer == null && this.pointer == null) {
      return;
    }
    this.pointer = pointer;
    this.invalidateHover();
  }

  private handlePointerMove(event: PointerEvent): void {
    if (this.zoomBox != null) {
      this.zoomBox.end = this.clampToPlotArea(this.toContainerPoint(event));
      this.invalidateHover();
      return;
    }
    const { dragOrigin } = this;
    if (dragOrigin == null) {
      return;
    }
    const area = this.getPlotArea();
    this.dragOrigin = { x: event.clientX, y: event.clientY };
    this.setPlotViewport(
      panBounds(
        this.viewport,
        event.clientX - dragOrigin.x,
        event.clientY - dragOrigin.y,
        { width: area.width, height: area.height }
      )
    );
  }

  private handlePointerUp(event: PointerEvent): void {
    this.dragOrigin = undefined;
    if (event.type === 'pointercancel') {
      this.zoomBox = undefined;
      this.invalidateHover();
    } else if (this.zoomBox != null) {
      this.zoomToBox();
    }
    if (this.container.hasPointerCapture(event.pointerId)) {
      this.container.releasePointerCapture(event.pointerId);
    }
    // A drag reports where it settled as it ends
    if (this.isRelayoutPending) {
      if (this.relayoutTimeout != null) {
        clearTimeout(this.relayoutTimeout);
        this.relayoutTimeout = undefined;
      }
      this.flushRelayout();
    }
  }

  private handleDoubleClick(event: MouseEvent): void {
    const point = this.toContainerPoint(event);
    if (this.legendPainter.hitTest(point.x, point.y) != null) {
      return;
    }
    this.resetViewport();
  }

  destroy(): void {
    this.isDestroyed = true;
    this.unobserveTheme?.();
    this.unobserveTheme = undefined;
    this.abortController?.abort();
    if (this.requestTimeout != null) {
      clearTimeout(this.requestTimeout);
      this.requestTimeout = undefined;
    }
    if (this.idleTimeout != null) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = undefined;
    }
    this.resizeObserver?.disconnect();
    this.removeInteractionListeners();
    this.container.removeEventListener('pointermove', this.handleHoverMove);
    this.container.removeEventListener('pointerleave', this.handlePointerLeave);
    this.container.removeEventListener('pointerdown', this.handlePress);
    this.container.removeEventListener('click', this.handleClick);
    if (this.relayoutTimeout != null) {
      clearTimeout(this.relayoutTimeout);
      this.relayoutTimeout = undefined;
    }
    this.source.removeEventListener('shapechanged', this.handleShapeChanged);
    this.source.removeEventListener('datachanged', this.handleDataChanged);
    this.source.removeEventListener('error', this.handleSourceError);
    if (this.frame != null) {
      cancelAnimationFrame(this.frame);
      this.frame = undefined;
    }
    this.animator.stopAll();
    this.viewAnimation = undefined;
    this.renderer?.destroy();
    this.renderer = null;
    this.axesCanvas.remove();
    this.dataCanvas.remove();
    this.labelsCanvas.remove();
    this.legendCanvas.remove();
    this.hoverCanvas.remove();
    this.removeAllListeners();
  }
}

export default PlotView;
