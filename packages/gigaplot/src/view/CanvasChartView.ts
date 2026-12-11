import Log from '@deephaven/log';
import { PlotEventEmitter } from '../model/PlotEventEmitter';
import type {
  PlotDataSource,
  SeriesDataRequest,
} from '../model/PlotDataSource';
import {
  copySeriesData,
  type PlotSeriesType,
  type PlotShape,
  type SeriesData,
  type SeriesDelta,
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
import {
  createLegendClickEvent,
  isolateHidden,
  setsEqual,
  toggleHidden,
  type PlotLegendClickEvent,
} from './legendInteraction';
import {
  resolveAnimationOptions,
  type PlotAnimationOptions,
  type ResolvedAnimationOptions,
} from './seriesAnimation';

const log = Log.module('CanvasChartView');

/**
 * The name a chart drawn by a {@link CanvasChartView} reports as its
 * renderer. They are drawn with Canvas 2D: a pie or a Sankey diagram is at
 * most a few hundred shapes, which a canvas draws exactly antialiased in
 * well under a millisecond.
 */
export const CANVAS_CHART_RENDERER_NAME = 'canvas';

/**
 * Names remembered for their colors before starting over, so a chart whose
 * names never repeat does not grow without bound.
 */
const MAX_REMEMBERED_COLORS = 10_000;

/** A press that moves farther than this many pixels is not a click. */
const CLICK_SLOP_PIXELS = 4;

export interface CanvasChartViewOptions {
  /** Applied on top of the theme read from the Deephaven chart CSS variables. */
  theme?: PlotThemeOverrides;
  /** Follows page theme switches by re-reading CSS variables. Defaults to true. */
  followCssTheme?: boolean;
  /** Highlights what is under the cursor and lists its values. Defaults to true. */
  tooltip?: boolean;
  /**
   * Moves shapes to their new sizes and places when the data changes, by
   * name: what is new grows from nothing, and what is gone shrinks away.
   * `true` animates with the defaults. Defaults to false.
   */
  animation?: boolean | PlotAnimationOptions;
}

export interface CanvasChartViewEventMap<THover> {
  rendererchanged: { name: string };
  shapechanged: { shape: PlotShape };
  themechanged: { theme: PlotTheme };
  /** Fired after a frame of the chart is drawn. */
  frame: Record<string, never>;
  /** Fired once the chart has drawn all outstanding data requests. */
  idle: Record<string, never>;
  /** Fired when what is under the cursor changes, including to nothing. */
  hover: { hover: THover | undefined };
  /** A click on something drawn, such as a slice, with what it is. */
  click: THover;
  /**
   * A click on a legend entry, which shows or hides what it lists unless
   * prevented. Fires for the first click of a double click.
   */
  legendclick: PlotLegendClickEvent;
  /** A double click on a legend entry, which shows it alone unless prevented. */
  legenddoubleclick: PlotLegendClickEvent;
  /** The legend entries hidden changed, with the ids of those hidden now. */
  visibilitychanged: { hiddenSeries: string[] };
  error: { error: unknown };
}

/** An entry of a chart's legend. */
export interface CanvasChartLegendItem {
  id: string;
  name: string;
}

/**
 * Owns the DOM and the data of a chart without axes, such as a pie or a
 * Sankey diagram, drawn on canvases of its own with Canvas 2D.
 *
 * Reads any {@link PlotDataSource}. These charts are never downsampled, so
 * it asks for each series once and then applies the source's deltas, as
 * `PlotView` treats a complete series, which is how a live table updates
 * it. Subclasses lay out and paint the data, and find what is under the
 * cursor.
 *
 * Framework free on purpose. React components are thin wrappers around a
 * subclass.
 */
export abstract class CanvasChartView<THover> extends PlotEventEmitter<
  CanvasChartViewEventMap<THover>
> {
  protected container: HTMLElement;

  protected source: PlotDataSource;

  protected theme: PlotTheme;

  private themeOverrides: PlotThemeOverrides | undefined;

  private unobserveTheme: (() => void) | undefined;

  protected shape: PlotShape = { series: [] };

  protected data = new Map<string, SeriesData>();

  /** Whether the view holds every row of each series it has data for. */
  private complete = new Map<string, boolean>();

  /** The colorway index each name was first given. */
  private colorIndexes = new Map<string, number>();

  private layers: HTMLCanvasElement[] = [];

  protected width = 0;

  protected height = 0;

  protected tooltip: boolean;

  /** `undefined` while animation is off. */
  protected animation: ResolvedAnimationOptions | undefined;

  private idleTimeout: ReturnType<typeof setTimeout> | undefined;

  private pointer: { x: number; y: number } | undefined;

  private hover: THover | undefined;

  /** Ids of the legend entries hidden, which are not drawn. */
  protected hidden: ReadonlySet<string> = new Set();

  /** Where the last press started, and the legend entry under it. */
  private press: { x: number; y: number; legendItem?: string } | undefined;

  /** The legend entry last clicked, which a second click double clicks. */
  private lastLegendClick: string | undefined;

  private frame: number | undefined;

  private dirty = false;

  private hoverDirty = false;

  private requestTimeout: ReturnType<typeof setTimeout> | undefined;

  private abortController: AbortController | undefined;

  private requestRevision = 0;

  private pendingRequests = 0;

  private resizeObserver: ResizeObserver | undefined;

  protected isInitialized = false;

  private isDestroyed = false;

  /**
   * Called just before a series' data changes, so a subclass can keep what
   * it draws now to animate from.
   */
  // eslint-disable-next-line class-methods-use-this, @typescript-eslint/no-unused-vars
  protected beforeSeriesDataChange(seriesId: string): void {}

  /** Milliseconds until whatever is animating has arrived. */
  // eslint-disable-next-line class-methods-use-this, @typescript-eslint/no-unused-vars
  protected getRemainingAnimationMs(now: number): number {
    return 0;
  }

  /** The legend entry at a point, in pixels from the container, if any. */
  // eslint-disable-next-line class-methods-use-this, @typescript-eslint/no-unused-vars
  protected findLegendItemAt(x: number, y: number): string | undefined {
    return undefined;
  }

  /** The entries of the legend last drawn, in order. Empty with no legend. */
  // eslint-disable-next-line class-methods-use-this
  protected getLegendItems(): readonly CanvasChartLegendItem[] {
    return [];
  }

  /** Called just before the entries hidden change, to animate from. */
  // eslint-disable-next-line class-methods-use-this
  protected beforeHiddenChange(): void {}

  /** Names the chart in errors, such as "pie". */
  protected abstract readonly chartName: string;

  constructor(
    container: HTMLElement,
    source: PlotDataSource,
    { theme, followCssTheme, tooltip, animation }: CanvasChartViewOptions = {}
  ) {
    super();
    this.container = container;
    this.source = source;
    this.themeOverrides = theme;
    this.theme = createPlotThemeFromElement(container, theme);
    this.tooltip = tooltip !== false;
    this.animation = resolveAnimationOptions(animation);

    this.container.style.position = 'relative';
    this.container.setAttribute('data-dh-plot-status', 'loading');

    this.handleShapeChanged = this.handleShapeChanged.bind(this);
    this.handleDataChanged = this.handleDataChanged.bind(this);
    this.handleSourceError = this.handleSourceError.bind(this);
    this.handlePointerMove = this.handlePointerMove.bind(this);
    this.handlePointerLeave = this.handlePointerLeave.bind(this);
    this.handlePress = this.handlePress.bind(this);
    this.handleClick = this.handleClick.bind(this);
    this.renderFrame = this.renderFrame.bind(this);
    this.refreshTheme = this.refreshTheme.bind(this);

    if (followCssTheme !== false) {
      this.unobserveTheme = observeThemeChanges(this.refreshTheme);
    }
  }

  /** True for the series types this chart draws. */
  protected abstract isChartSeriesType(type: PlotSeriesType): boolean;

  /** Sizes every layer's backing store to the container. */
  protected abstract resizeLayers(
    width: number,
    height: number,
    devicePixelRatio: number
  ): void;

  /** Lays out and paints the data, once initialized and sized. */
  protected abstract paintData(): void;

  /** What is under a point, in pixels from the container, if anything. */
  protected abstract findHoverAt(x: number, y: number): THover | undefined;

  /** Paints the hover layer for what is under the cursor. */
  protected abstract paintHover(
    hover: THover | undefined,
    pointer: { x: number; y: number } | undefined,
    isVisible: boolean
  ): void;

  /** True if two hovers are of the same thing with the same values. */
  protected abstract hoversEqual(
    a: THover | undefined,
    b: THover | undefined
  ): boolean;

  /**
   * Adds a canvas over the container, above those added before it. Only
   * the first layer takes pointer events.
   */
  protected createLayer(name: string): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.setAttribute('data-dh-plot-layer', name);
    canvas.style.position = 'absolute';
    canvas.style.inset = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    if (this.layers.length > 0) {
      canvas.style.pointerEvents = 'none';
    }
    this.container.appendChild(canvas);
    this.layers.push(canvas);
    return canvas;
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
          .filter(series => !this.isChartSeriesType(series.type))
          .map(series => series.type)
      )
    );
    if (others.length > 0) {
      throw new Error(
        `A ${this.chartName} plot cannot draw ${others.join(', ')} series, only ${this.chartName}`
      );
    }

    this.isInitialized = true;
    this.container.setAttribute(
      'data-dh-plot-renderer',
      CANVAS_CHART_RENDERER_NAME
    );
    this.emit('rendererchanged', { name: CANVAS_CHART_RENDERER_NAME });
    this.emit('shapechanged', { shape: this.shape });

    this.observeSize();
    this.container.addEventListener('pointermove', this.handlePointerMove);
    this.container.addEventListener('pointerleave', this.handlePointerLeave);
    this.container.addEventListener('pointerdown', this.handlePress);
    this.container.addEventListener('click', this.handleClick);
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
    return this.isInitialized ? CANVAS_CHART_RENDERER_NAME : undefined;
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

  getHover(): THover | undefined {
    return this.hover;
  }

  /** Ids of the legend entries hidden, such as a pie's slice labels. */
  getHiddenSeries(): string[] {
    return Array.from(this.hidden);
  }

  /** Hides the legend entries with these ids, and shows every other. */
  setHiddenSeries(ids: Iterable<string>): void {
    const hidden = new Set(ids);
    if (setsEqual(hidden, this.hidden)) {
      return;
    }
    this.beforeHiddenChange();
    this.hidden = hidden;
    this.invalidate();
    this.emit('visibilitychanged', { hiddenSeries: this.getHiddenSeries() });
  }

  /** Hides a legend entry if shown, or shows it if hidden. */
  toggleSeries(id: string): void {
    this.setHiddenSeries(toggleHidden(this.hidden, id));
  }

  /**
   * Shows a legend entry alone, or every entry if the others are all hidden
   * already.
   */
  isolateSeries(id: string): void {
    this.setHiddenSeries(
      isolateHidden(
        this.hidden,
        id,
        this.getLegendItems().map(item => item.id)
      )
    );
  }

  /** The series of the shape this chart draws, in order. */
  protected getChartSeries(): PlotShape['series'] {
    return this.shape.series.filter(series =>
      this.isChartSeriesType(series.type)
    );
  }

  /**
   * The color of a name: its color in `colors` if it has one, or else the
   * next unused colorway color the first time it is seen, kept from then on,
   * so a live chart's colors never follow the order things are drawn in.
   */
  protected getNamedColor(
    name: string,
    colors: Readonly<Record<string, string>> | undefined
  ): string {
    const color = colors?.[name];
    if (color != null) {
      return color;
    }
    let index = this.colorIndexes.get(name);
    if (index == null) {
      if (this.colorIndexes.size >= MAX_REMEMBERED_COLORS) {
        this.colorIndexes.clear();
      }
      index = this.colorIndexes.size;
      this.colorIndexes.set(name, index);
    }
    return getSeriesColor(this.theme, index);
  }

  /**
   * Changes how shapes move when the data changes. See
   * {@link CanvasChartViewOptions.animation}.
   */
  setAnimation(animation: boolean | PlotAnimationOptions | undefined): void {
    this.animation = resolveAnimationOptions(animation);
    this.invalidate();
  }

  setTooltip(tooltip: boolean | undefined): void {
    this.tooltip = tooltip !== false;
    this.invalidateHover();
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
    this.resizeLayers(width, height, ratio);
    this.invalidate();
  }

  /** Queues a redraw on the next animation frame. */
  invalidate(): void {
    this.dirty = true;
    this.scheduleFrame();
  }

  protected invalidateHover(): void {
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
    // A frame that redraws the data also hit tests again, so a tooltip
    // follows a live chart changing under a cursor that is not moving
    const isHoverDirty = this.hoverDirty || this.dirty;
    this.hoverDirty = false;
    if (this.dirty) {
      this.dirty = false;
      if (this.isInitialized && this.width > 0 && this.height > 0) {
        this.paintData();
        this.emit('frame', {});
        if (this.getRemainingAnimationMs(performance.now()) > 0) {
          this.invalidate();
        }
      }
    }
    if (isHoverDirty) {
      this.renderHover();
    }
  }

  private renderHover(): void {
    const { pointer } = this;
    const hover =
      pointer != null && (this.tooltip || this.hasListeners('hover'))
        ? this.findHoverAt(pointer.x, pointer.y)
        : undefined;
    const previous = this.hover;
    this.hover = hover;
    this.paintHover(hover, pointer, this.tooltip);
    if (!this.hoversEqual(previous, hover)) {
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

  /** Asks the source for every row of every series. */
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
    const requests = this.getChartSeries().map(async descriptor => {
      // Never downsampled, so the viewport only says what is wanted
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
        this.beforeSeriesDataChange(descriptor.id);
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
          log.error(`Failed to load ${this.chartName} data`, error);
          this.emit('error', { error });
        }
      })
      .finally(() => {
        this.pendingRequests -= 1;
        this.reportIdleWhenSettled();
      });
  }

  /**
   * Reports the chart ready once no requests are outstanding and nothing is
   * still animating, so a ready chart shows its final data.
   */
  private reportIdleWhenSettled(): void {
    if (this.idleTimeout != null) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = undefined;
    }
    if (this.pendingRequests !== 0 || this.isDestroyed) {
      return;
    }
    const remaining = this.getRemainingAnimationMs(performance.now());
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
          this.isChartSeriesType(series.type) &&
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
      this.beforeSeriesDataChange(delta.seriesId);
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
    log.error(`${this.chartName} data source error`, error);
    this.emit('error', { error });
  }

  /** A point in pixels from the container, from a pointer event. */
  private toContainerPoint(event: MouseEvent): { x: number; y: number } {
    const rect = this.container.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private handlePointerMove(event: PointerEvent): void {
    const point = this.toContainerPoint(event);
    const isOverLegend = this.findLegendItemAt(point.x, point.y) != null;
    this.container.style.cursor = isOverLegend ? 'pointer' : '';
    this.pointer = isOverLegend ? undefined : point;
    this.invalidateHover();
  }

  private handlePointerLeave(): void {
    this.container.style.cursor = '';
    if (this.pointer == null) {
      return;
    }
    this.pointer = undefined;
    this.invalidateHover();
  }

  private handlePress(event: PointerEvent): void {
    const point = this.toContainerPoint(event);
    this.press = {
      ...point,
      legendItem: this.findLegendItemAt(point.x, point.y),
    };
  }

  /**
   * A click on a legend entry shows or hides it, and a second click on it,
   * as the browser counts a double click, isolates it. A click on something
   * drawn reports it.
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
    const legendItem = this.findLegendItemAt(point.x, point.y);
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
      const hit = this.findHoverAt(point.x, point.y);
      if (hit != null) {
        this.emit('click', hit);
      }
    }
  }

  private clickLegendItem(id: string, isDouble: boolean): void {
    const item = this.getLegendItems().find(entry => entry.id === id);
    if (item == null) {
      return;
    }
    this.lastLegendClick = isDouble ? undefined : id;
    const event = createLegendClickEvent(id, item.name, this.hidden);
    this.emit(isDouble ? 'legenddoubleclick' : 'legendclick', event);
    if (event.defaultPrevented) {
      return;
    }
    if (isDouble) {
      this.isolateSeries(id);
    } else {
      this.toggleSeries(id);
    }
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
    this.container.removeEventListener('pointermove', this.handlePointerMove);
    this.container.removeEventListener('pointerleave', this.handlePointerLeave);
    this.container.removeEventListener('pointerdown', this.handlePress);
    this.container.removeEventListener('click', this.handleClick);
    this.source.removeEventListener('shapechanged', this.handleShapeChanged);
    this.source.removeEventListener('datachanged', this.handleDataChanged);
    this.source.removeEventListener('error', this.handleSourceError);
    if (this.frame != null) {
      cancelAnimationFrame(this.frame);
      this.frame = undefined;
    }
    this.layers.forEach(layer => layer.remove());
    this.layers = [];
    this.removeAllListeners();
  }
}

export default CanvasChartView;
