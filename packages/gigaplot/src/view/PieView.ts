import Log from '@deephaven/log';
import { PlotEventEmitter } from '../model/PlotEventEmitter';
import type {
  PlotDataSource,
  SeriesDataRequest,
} from '../model/PlotDataSource';
import {
  copySeriesData,
  isPieSeriesType,
  type PlotShape,
  type SeriesData,
  type SeriesDelta,
  type SeriesDescriptor,
} from '../model/PlotTypes';
import { applyDeltaToSeriesData } from '../renderers/applyDeltaToSeriesData';
import {
  createPlotThemeFromElement,
  getSeriesColor,
  plotThemesEqual,
  type PlotTheme,
  type PlotThemeOverrides,
} from '../theme/PlotTheme';
import { observeThemeChanges } from '../theme/observeThemeChanges';
import type { PlotArea } from './AxisPainter';
import {
  getLegendRowHeight,
  LegendPainter,
  type PlotLegendPosition,
} from './LegendPainter';
import {
  PieHoverPainter,
  pieHoversEqual,
  type PieHover,
} from './PieHoverPainter';
import { PiePainter, type DrawnPie } from './PiePainter';
import {
  findPieSlice,
  formatPieValue,
  getPieGeometry,
  layoutPie,
  type PieDirection,
  type PieLayout,
  type PieTextPart,
} from './pieLayout';

const log = Log.module('PieView');

/**
 * The name a pie plot reports as its renderer. Pies are drawn with Canvas
 * 2D: a pie is at most a few hundred arcs, which a canvas draws exactly
 * antialiased in well under a millisecond.
 */
export const PIE_RENDERER_NAME = 'canvas';

/** A legend beside the plot never takes more than this share of its width. */
const MAX_LEGEND_WIDTH_FRACTION = 0.4;

/**
 * Labels remembered for their colors before starting over, so a pie whose
 * labels never repeat does not grow without bound.
 */
const MAX_REMEMBERED_LABELS = 10_000;

/** Holes are capped below the whole pie, which would leave nothing to draw. */
const MAX_HOLE = 0.95;

/** How pies are drawn. Every option applies to every pie in the plot. */
export interface PieOptions {
  /** Fraction of the radius cut out of the middle, for a donut. Defaults to 0. */
  hole?: number;
  /** Orders slices from largest to smallest. Defaults to true. */
  sort?: boolean;
  /** Which way slices follow each other. Defaults to `clockwise`. */
  direction?: PieDirection;
  /** Degrees clockwise from 12 o'clock the first slice starts at. Defaults to 0. */
  rotation?: number;
  /**
   * What to write on each slice with room for it, a line each. Defaults to
   * its percent. Empty writes nothing.
   */
  textInfo?: readonly PieTextPart[];
  /** Opacity of the slices, from 0 to 1. Defaults to 1. */
  opacity?: number;
}

export interface PieViewOptions extends PieOptions {
  /** Applied on top of the theme read from the Deephaven chart CSS variables. */
  theme?: PlotThemeOverrides;
  /** Follows page theme switches by re-reading CSS variables. Defaults to true. */
  followCssTheme?: boolean;
  /** Outlines the slice under the cursor and lists its values. Defaults to true. */
  tooltip?: boolean;
  /** Where to list the slices. Defaults to `right`, beside the pies. */
  legendPosition?: PlotLegendPosition;
}

export interface PieViewEventMap {
  rendererchanged: { name: string };
  shapechanged: { shape: PlotShape };
  themechanged: { theme: PlotTheme };
  /** Fired after a frame of the pies is drawn. */
  frame: Record<string, never>;
  /** Fired once the plot has drawn all outstanding data requests. */
  idle: Record<string, never>;
  /** Fired when the slice under the cursor changes, including to none. */
  hover: { hover: PieHover | undefined };
  error: { error: unknown };
}

/** A pie laid out, before it is placed. */
interface LaidOutPie {
  descriptor: SeriesDescriptor;
  layout: PieLayout;
  colors: string[];
}

const DEFAULT_TEXT_INFO: readonly PieTextPart[] = Object.freeze(['percent']);

function textInfoEqual(
  a: readonly PieTextPart[] | undefined,
  b: readonly PieTextPart[] | undefined
): boolean {
  return a === b || (a?.join() ?? '') === (b?.join() ?? '');
}

/**
 * Owns the DOM and the data of a plot of `pie` series, a pie each, side by
 * side, sharing a legend of their slices.
 *
 * Reads any {@link PlotDataSource}, whose `pie` series carry a label per
 * row. Pies are never downsampled, so it asks for each series once and then
 * applies the source's deltas, as `PlotView` treats a complete series, which
 * is how a live table updates it.
 *
 * Each label keeps the color it was first drawn in, so slices of a live pie
 * keep their colors as they grow, shrink, and change places.
 *
 * Framework free on purpose. `PiePlot` is a thin React wrapper around this.
 */
export class PieView extends PlotEventEmitter<PieViewEventMap> {
  private container: HTMLElement;

  private source: PlotDataSource;

  private pieOptions: PieOptions;

  private dataCanvas: HTMLCanvasElement;

  private legendCanvas: HTMLCanvasElement;

  private hoverCanvas: HTMLCanvasElement;

  private piePainter: PiePainter;

  private legendPainter: LegendPainter;

  private hoverPainter: PieHoverPainter;

  private legendPosition: PlotLegendPosition;

  private theme: PlotTheme;

  private themeOverrides: PlotThemeOverrides | undefined;

  private unobserveTheme: (() => void) | undefined;

  private shape: PlotShape = { series: [] };

  private data = new Map<string, SeriesData>();

  /** Whether the view holds every row of each series it has data for. */
  private complete = new Map<string, boolean>();

  /** The colorway index each label was first given. */
  private colorIndexes = new Map<string, number>();

  /** The pies of the last frame drawn, which hover tests against. */
  private pies: DrawnPie[] = [];

  private width = 0;

  private height = 0;

  private tooltip: boolean;

  private pointer: { x: number; y: number } | undefined;

  private hover: PieHover | undefined;

  private frame: number | undefined;

  private dirty = false;

  private hoverDirty = false;

  private requestTimeout: ReturnType<typeof setTimeout> | undefined;

  private abortController: AbortController | undefined;

  private requestRevision = 0;

  private pendingRequests = 0;

  private resizeObserver: ResizeObserver | undefined;

  private isInitialized = false;

  private isDestroyed = false;

  constructor(
    container: HTMLElement,
    source: PlotDataSource,
    options: PieViewOptions = {}
  ) {
    super();
    const { theme, followCssTheme, tooltip, legendPosition, ...pieOptions } =
      options;
    this.container = container;
    this.source = source;
    this.pieOptions = pieOptions;
    this.themeOverrides = theme;
    this.theme = createPlotThemeFromElement(container, theme);
    this.tooltip = tooltip !== false;
    this.legendPosition = legendPosition ?? 'right';

    this.container.style.position = 'relative';
    this.container.setAttribute('data-dh-plot-status', 'loading');

    const createLayer = (name: string): HTMLCanvasElement => {
      const canvas = document.createElement('canvas');
      canvas.setAttribute('data-dh-plot-layer', name);
      canvas.style.position = 'absolute';
      canvas.style.inset = '0';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      return canvas;
    };
    this.dataCanvas = createLayer('data');
    this.legendCanvas = createLayer('legend');
    this.legendCanvas.style.pointerEvents = 'none';
    this.hoverCanvas = createLayer('hover');
    this.hoverCanvas.style.pointerEvents = 'none';
    this.container.appendChild(this.dataCanvas);
    this.container.appendChild(this.legendCanvas);
    this.container.appendChild(this.hoverCanvas);

    this.piePainter = new PiePainter(this.dataCanvas);
    this.legendPainter = new LegendPainter(this.legendCanvas);
    this.hoverPainter = new PieHoverPainter(this.hoverCanvas);

    this.handleShapeChanged = this.handleShapeChanged.bind(this);
    this.handleDataChanged = this.handleDataChanged.bind(this);
    this.handleSourceError = this.handleSourceError.bind(this);
    this.handlePointerMove = this.handlePointerMove.bind(this);
    this.handlePointerLeave = this.handlePointerLeave.bind(this);
    this.renderFrame = this.renderFrame.bind(this);
    this.refreshTheme = this.refreshTheme.bind(this);

    if (followCssTheme !== false) {
      this.unobserveTheme = observeThemeChanges(this.refreshTheme);
    }
  }

  /** Loads the shape and draws the first frame. */
  async initialize(): Promise<void> {
    // Listen before awaiting anything, so a shape or data change while the
    // shape loads is not lost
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
      this.shape = initialShape;
    }
    const others = Array.from(
      new Set(
        this.shape.series
          .filter(series => !isPieSeriesType(series.type))
          .map(series => series.type)
      )
    );
    if (others.length > 0) {
      throw new Error(
        `A pie plot cannot draw ${others.join(', ')} series, only pie`
      );
    }

    this.isInitialized = true;
    this.container.setAttribute('data-dh-plot-renderer', PIE_RENDERER_NAME);
    this.emit('rendererchanged', { name: PIE_RENDERER_NAME });
    this.emit('shapechanged', { shape: this.shape });

    this.observeSize();
    this.container.addEventListener('pointermove', this.handlePointerMove);
    this.container.addEventListener('pointerleave', this.handlePointerLeave);
    this.scheduleDataRequest();
  }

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

  getRendererName(): string | undefined {
    return this.isInitialized ? PIE_RENDERER_NAME : undefined;
  }

  getShape(): PlotShape {
    return this.shape;
  }

  getTheme(): PlotTheme {
    return this.theme;
  }

  /** The data of a series, as the view holds it. Read only. */
  getSeriesData(seriesId: string): SeriesData | undefined {
    return this.data.get(seriesId);
  }

  /** The pies of the last frame drawn: their slices, colors, and places. */
  getPies(): readonly DrawnPie[] {
    return this.pies;
  }

  getHover(): PieHover | undefined {
    return this.hover;
  }

  setTooltip(tooltip: boolean | undefined): void {
    this.tooltip = tooltip !== false;
    this.invalidateHover();
  }

  setLegendPosition(position: PlotLegendPosition | undefined): void {
    const next = position ?? 'right';
    if (next === this.legendPosition) {
      return;
    }
    this.legendPosition = next;
    this.invalidate();
  }

  /** Replaces how pies are drawn. Unset options take their defaults. */
  setPieOptions(options: PieOptions): void {
    const next = { ...options };
    const previous = this.pieOptions;
    if (
      next.hole === previous.hole &&
      next.sort === previous.sort &&
      next.direction === previous.direction &&
      next.rotation === previous.rotation &&
      next.opacity === previous.opacity &&
      textInfoEqual(next.textInfo, previous.textInfo)
    ) {
      return;
    }
    this.pieOptions = next;
    this.invalidate();
  }

  setTheme(overrides: PlotThemeOverrides | undefined): void {
    this.themeOverrides = overrides;
    this.refreshTheme();
  }

  /** Re-reads the CSS theme and applies it if anything changed. */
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
    this.theme = theme;
    this.emit('themechanged', { theme });
    this.invalidate();
  }

  setSize(width: number, height: number): void {
    if (width === this.width && height === this.height) {
      return;
    }
    this.width = width;
    this.height = height;
    if (width <= 0 || height <= 0) {
      return;
    }
    const ratio = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    this.piePainter.resize(width, height, ratio);
    this.legendPainter.resize(width, height, ratio);
    this.hoverPainter.resize(width, height, ratio);
    this.invalidate();
  }

  /** Queues a redraw on the next animation frame. */
  invalidate(): void {
    this.dirty = true;
    this.scheduleFrame();
  }

  private invalidateHover(): void {
    this.hoverDirty = true;
    this.scheduleFrame();
  }

  private scheduleFrame(): void {
    if (this.frame == null && !this.isDestroyed) {
      this.frame = requestAnimationFrame(this.renderFrame);
    }
  }

  private renderFrame(): void {
    this.frame = undefined;
    if (this.isDestroyed) {
      return;
    }
    // A frame that redraws the pies also hit tests again, so a tooltip
    // follows a live pie changing under a cursor that is not moving
    const isHoverDirty = this.hoverDirty || this.dirty;
    this.hoverDirty = false;
    if (this.dirty) {
      this.dirty = false;
      this.renderData();
    }
    if (isHoverDirty) {
      this.renderHover();
    }
  }

  /** The color index of a label, the next unused one the first time it is seen. */
  private getColorIndex(label: string): number {
    let index = this.colorIndexes.get(label);
    if (index == null) {
      if (this.colorIndexes.size >= MAX_REMEMBERED_LABELS) {
        this.colorIndexes.clear();
      }
      index = this.colorIndexes.size;
      this.colorIndexes.set(label, index);
    }
    return index;
  }

  /** Lays out the slices of every pie and picks their colors. */
  private layOutPies(): LaidOutPie[] {
    const { hole, ...layoutOptions } = this.pieOptions;
    return this.shape.series
      .filter(series => isPieSeriesType(series.type))
      .map(descriptor => {
        const layout = layoutPie(this.data.get(descriptor.id), layoutOptions);
        const sliceColors = descriptor.style?.sliceColors;
        const colors = layout.slices.map(
          ({ label }) =>
            sliceColors?.[label] ??
            getSeriesColor(this.theme, this.getColorIndex(label))
        );
        return { descriptor, layout, colors };
      });
  }

  /** The slices listed in the legend: each label once, in the order drawn. */
  private static getLegendShape(pies: readonly LaidOutPie[]): PlotShape {
    const series: SeriesDescriptor[] = [];
    const listed = new Set<string>();
    pies.forEach(({ layout, colors }) => {
      layout.slices.forEach(({ label }, i) => {
        if (!listed.has(label)) {
          listed.add(label);
          series.push({
            id: label,
            name: label,
            type: 'pie',
            style: { color: colors[i] },
          });
        }
      });
    });
    return { series };
  }

  /** The area the pies are drawn in: the container, less a legend beside it. */
  private getPlotArea(legendShape: PlotShape): PlotArea {
    let legendWidth = 0;
    if (this.legendPosition === 'right' && legendShape.series.length > 0) {
      legendWidth = Math.min(
        this.legendPainter.measureWidth(legendShape, this.theme) +
          this.theme.piePadding,
        Math.floor(this.width * MAX_LEGEND_WIDTH_FRACTION)
      );
    }
    return {
      left: 0,
      top: 0,
      width: Math.max(1, this.width - legendWidth),
      height: Math.max(1, this.height),
    };
  }

  /** Places pies side by side in the plot area, with their names above when there are several. */
  private placePies(pies: readonly LaidOutPie[], area: PlotArea): DrawnPie[] {
    const { theme } = this;
    const hole = Math.min(MAX_HOLE, Math.max(0, this.pieOptions.hole ?? 0));
    const isTitled = pies.length > 1;
    const titleHeight = isTitled
      ? theme.axisTitleFontSize + theme.piePadding
      : 0;
    const cellWidth = area.width / Math.max(1, pies.length);
    return pies.map(({ descriptor, layout, colors }, i) => {
      const left = area.left + cellWidth * i;
      const { valueFormatter } = descriptor;
      const resolution =
        layout.total > 0
          ? 10 ** (Math.floor(Math.log10(layout.total)) - 3)
          : Number.NaN;
      return {
        seriesId: descriptor.id,
        name: descriptor.name,
        layout,
        colors,
        geometry: getPieGeometry(
          {
            left,
            top: area.top + titleHeight,
            width: cellWidth,
            height: Math.max(0, area.height - titleHeight),
          },
          theme.piePadding,
          hole
        ),
        formatValue:
          valueFormatter != null
            ? value => valueFormatter(value, resolution)
            : value => formatPieValue(value, layout.total),
        title: isTitled
          ? {
              x: left + cellWidth / 2,
              y: area.top + theme.piePadding / 2 + theme.axisTitleFontSize / 2,
            }
          : undefined,
      };
    });
  }

  private renderData(): void {
    const { width, height, theme } = this;
    if (!this.isInitialized || width <= 0 || height <= 0) {
      return;
    }
    const laidOut = this.layOutPies();
    const legendShape = PieView.getLegendShape(laidOut);
    const area = this.getPlotArea(legendShape);
    // An overlay legend gets a row of its own, rather than covering pies
    const legendRow =
      this.legendPosition === 'overlay' && legendShape.series.length > 0
        ? getLegendRowHeight(theme)
        : 0;
    this.pies = this.placePies(laidOut, {
      ...area,
      top: area.top + legendRow,
      height: Math.max(1, area.height - legendRow),
    });
    this.piePainter.paint({
      width,
      height,
      pies: this.pies,
      theme,
      textInfo: this.pieOptions.textInfo ?? DEFAULT_TEXT_INFO,
      opacity: this.pieOptions.opacity ?? 1,
    });
    // A legend beside the pies starts level with their padding, and the
    // padding counted in its width keeps it off the right edge
    this.legendPainter.paint(
      width,
      height,
      this.legendPosition === 'right'
        ? { ...area, top: area.top + theme.piePadding }
        : area,
      legendShape,
      theme,
      this.legendPosition
    );
    this.emit('frame', {});
  }

  /** The slice under a point, in pixels from the container, if any. */
  findSlice(x: number, y: number): PieHover | undefined {
    for (let p = 0; p < this.pies.length; p += 1) {
      const pie = this.pies[p];
      const index = findPieSlice(pie.layout.slices, pie.geometry, x, y);
      if (index >= 0) {
        const slice = pie.layout.slices[index];
        return {
          seriesId: pie.seriesId,
          seriesName: pie.name,
          label: slice.label,
          value: slice.value,
          fraction: slice.fraction,
          color: pie.colors[index],
          index,
        };
      }
    }
    return undefined;
  }

  private renderHover(): void {
    const { pointer } = this;
    const hover =
      pointer != null && (this.tooltip || this.hasListeners('hover'))
        ? this.findSlice(pointer.x, pointer.y)
        : undefined;
    const previous = this.hover;
    this.hover = hover;
    this.hoverPainter.paint({
      width: this.width,
      height: this.height,
      pies: this.pies,
      theme: this.theme,
      hover,
      pointer,
      isVisible: this.tooltip,
    });
    if (!pieHoversEqual(previous, hover)) {
      this.emit('hover', { hover });
    }
  }

  /**
   * Queues a data request. Ticking sources can fire several times in a turn,
   * so they collapse into one.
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

  /** Asks the source for every row of every pie. */
  requestData(): void {
    if (!this.isInitialized || this.isDestroyed) {
      return;
    }
    this.abortController?.abort();
    const abortController = new AbortController();
    this.abortController = abortController;
    this.requestRevision += 1;
    const revision = this.requestRevision;

    this.container.setAttribute('data-dh-plot-status', 'loading');
    this.pendingRequests += 1;
    const requests = this.shape.series
      .filter(series => isPieSeriesType(series.type))
      .map(async descriptor => {
        // Pies are never downsampled, so the viewport only says what is wanted
        const request: SeriesDataRequest = {
          seriesId: descriptor.id,
          viewport: { xMin: 0, xMax: 1, yMin: 0, yMax: 1 },
          pixelSize: {
            width: Math.max(1, this.width),
            height: Math.max(1, this.height),
          },
          style: descriptor.style ?? {},
          signal: abortController.signal,
        };
        const result = await this.source.requestSeriesData(request);
        if (revision === this.requestRevision && !this.isDestroyed) {
          this.complete.set(descriptor.id, result.complete);
          // Sources may return their own arrays, which deltas must not touch
          this.data.set(descriptor.id, copySeriesData(result.data));
        }
      });

    Promise.all(requests)
      .then(() => {
        if (revision === this.requestRevision) {
          this.invalidate();
        }
      })
      .catch(error => {
        if (!abortController.signal.aborted) {
          log.error('Failed to load pie data', error);
          this.emit('error', { error });
        }
      })
      .finally(() => {
        this.pendingRequests -= 1;
        if (this.pendingRequests === 0 && !this.isDestroyed) {
          this.container.setAttribute('data-dh-plot-status', 'ready');
          this.emit('idle', {});
        }
      });
  }

  private handleShapeChanged({ shape }: { shape: PlotShape }): void {
    const previousIds = new Set(this.shape.series.map(series => series.id));
    this.shape = shape;
    if (!this.isInitialized) {
      return;
    }
    const ids = new Set(shape.series.map(series => series.id));
    this.data.forEach((_data, id) => {
      if (!ids.has(id)) {
        this.data.delete(id);
        this.complete.delete(id);
      }
    });
    if (
      shape.series.some(
        series =>
          isPieSeriesType(series.type) &&
          (!previousIds.has(series.id) || this.complete.get(series.id) !== true)
      )
    ) {
      this.scheduleDataRequest();
    }
    this.emit('shapechanged', { shape });
    this.invalidate();
  }

  private handleDataChanged({ deltas }: { deltas: SeriesDelta[] }): void {
    if (!this.isInitialized) {
      return;
    }
    let isChanged = false;
    let isStale = false;
    deltas.forEach(delta => {
      // Deltas index into the source's data, so they only line up when the
      // view holds all of it
      if (this.complete.get(delta.seriesId) !== true) {
        isStale = true;
        return;
      }
      this.data.set(
        delta.seriesId,
        delta.type === 'replace'
          ? copySeriesData(delta.data)
          : applyDeltaToSeriesData(this.data.get(delta.seriesId), delta)
      );
      isChanged = true;
    });
    if (isChanged) {
      this.invalidate();
    }
    if (isStale) {
      this.scheduleDataRequest();
    }
  }

  private handleSourceError({ error }: { error: unknown }): void {
    log.error('Pie data source error', error);
    this.emit('error', { error });
  }

  private handlePointerMove(event: PointerEvent): void {
    const rect = this.container.getBoundingClientRect();
    this.pointer = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
    this.invalidateHover();
  }

  private handlePointerLeave(): void {
    if (this.pointer == null) {
      return;
    }
    this.pointer = undefined;
    this.invalidateHover();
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
    this.resizeObserver?.disconnect();
    this.container.removeEventListener('pointermove', this.handlePointerMove);
    this.container.removeEventListener('pointerleave', this.handlePointerLeave);
    this.source.removeEventListener('shapechanged', this.handleShapeChanged);
    this.source.removeEventListener('datachanged', this.handleDataChanged);
    this.source.removeEventListener('error', this.handleSourceError);
    if (this.frame != null) {
      cancelAnimationFrame(this.frame);
      this.frame = undefined;
    }
    this.dataCanvas.remove();
    this.legendCanvas.remove();
    this.hoverCanvas.remove();
    this.removeAllListeners();
  }
}

export default PieView;
