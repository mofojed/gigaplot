import type { PlotDataSource } from '../model/PlotDataSource';
import {
  isPieSeriesType,
  type PlotSeriesType,
  type PlotShape,
  type SeriesDescriptor,
} from '../model/PlotTypes';
import {
  CANVAS_CHART_RENDERER_NAME,
  CanvasChartView,
  type CanvasChartLegendItem,
  type CanvasChartViewEventMap,
  type CanvasChartViewOptions,
} from './CanvasChartView';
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
import { easeInOutCubic, easeOutCubic, type Easing } from './seriesAnimation';
import {
  findPieSlice,
  formatPieValue,
  getPieGeometry,
  layoutPie,
  tweenPieLayout,
  type PieDirection,
  type PieLayout,
  type PieTextPart,
} from './pieLayout';

/** The name a pie plot reports as its renderer. */
export const PIE_RENDERER_NAME = CANVAS_CHART_RENDERER_NAME;

/** A legend beside the plot never takes more than this share of its width. */
const MAX_LEGEND_WIDTH_FRACTION = 0.4;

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

export interface PieViewOptions extends PieOptions, CanvasChartViewOptions {
  /** Where to list the slices. Defaults to `right`, beside the pies. */
  legendPosition?: PlotLegendPosition;
}

export type PieViewEventMap = CanvasChartViewEventMap<PieHover>;

/** A pie laid out, before it is placed. */
interface LaidOutPie {
  descriptor: SeriesDescriptor;
  layout: PieLayout;
  colors: string[];
  /** Every label the pie has, hidden or not, in the order they are drawn. */
  legendLabels: string[];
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
export class PieView extends CanvasChartView<PieHover> {
  protected readonly chartName = 'pie';

  private pieOptions: PieOptions;

  private piePainter: PiePainter;

  private legendPainter: LegendPainter;

  private hoverPainter: PieHoverPainter;

  private legendPosition: PlotLegendPosition;

  /** The pies of the last frame drawn, which hover tests against. */
  private pies: DrawnPie[] = [];

  /** The entries of the legend last drawn, which clicks test against. */
  private legendItems: CanvasChartLegendItem[] = [];

  /** Each pie as last drawn, which an animation starts from. */
  private drawnLayouts = new Map<string, PieLayout>();

  /** Pies moving to new data: where each started, and when. */
  private tweens = new Map<
    string,
    { from: PieLayout; start: number; ease: Easing }
  >();

  constructor(
    container: HTMLElement,
    source: PlotDataSource,
    options: PieViewOptions = {}
  ) {
    const {
      theme,
      followCssTheme,
      tooltip,
      animation,
      legendPosition,
      ...pieOptions
    } = options;
    super(container, source, { theme, followCssTheme, tooltip, animation });
    this.pieOptions = pieOptions;
    this.legendPosition = legendPosition ?? 'right';
    this.piePainter = new PiePainter(this.createLayer('data'));
    this.legendPainter = new LegendPainter(this.createLayer('legend'));
    this.hoverPainter = new PieHoverPainter(this.createLayer('hover'));
  }

  // eslint-disable-next-line class-methods-use-this
  protected isChartSeriesType(type: PlotSeriesType): boolean {
    return isPieSeriesType(type);
  }

  protected resizeLayers(width: number, height: number, ratio: number): void {
    this.piePainter.resize(width, height, ratio);
    this.legendPainter.resize(width, height, ratio);
    this.hoverPainter.resize(width, height, ratio);
  }

  /** The pies of the last frame drawn: their slices, colors, and places. */
  getPies(): readonly DrawnPie[] {
    return this.pies;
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

  protected beforeSeriesDataChange(seriesId: string): void {
    const drawn = this.drawnLayouts.get(seriesId);
    if (this.animation != null && drawn != null && drawn.slices.length > 0) {
      this.tweens.set(seriesId, {
        from: drawn,
        start: performance.now(),
        // A pie interrupted while moving carries on at speed
        ease: this.tweens.has(seriesId) ? easeOutCubic : easeInOutCubic,
      });
    }
  }

  protected getRemainingAnimationMs(now: number): number {
    let remaining = 0;
    const duration = this.animation?.duration ?? 0;
    this.tweens.forEach(({ start }) => {
      remaining = Math.max(remaining, start + duration - now);
    });
    return remaining;
  }

  /** A pie's layout as it is drawn now, partway to its data if moving. */
  private getDrawnLayout(
    id: string,
    layout: PieLayout,
    now: number
  ): PieLayout {
    const tween = this.tweens.get(id);
    if (tween == null) {
      return layout;
    }
    const progress =
      this.animation != null
        ? (now - tween.start) / this.animation.duration
        : 1;
    if (progress >= 1) {
      this.tweens.delete(id);
      return layout;
    }
    const { direction, rotation } = this.pieOptions;
    return tweenPieLayout(tween.from, layout, tween.ease(progress), {
      direction,
      rotation,
    });
  }

  /** Lays out the slices of every pie and picks their colors. */
  private layOutPies(): LaidOutPie[] {
    const { hole, ...layoutOptions } = this.pieOptions;
    const now = performance.now();
    const series = this.getChartSeries();
    const ids = new Set(series.map(({ id }) => id));
    this.drawnLayouts.forEach((_layout, id) => {
      if (!ids.has(id)) {
        this.drawnLayouts.delete(id);
        this.tweens.delete(id);
      }
    });
    const { hidden } = this;
    return series.map(descriptor => {
      const data = this.data.get(descriptor.id);
      const full = layoutPie(data, layoutOptions);
      const layout = this.getDrawnLayout(
        descriptor.id,
        hidden.size > 0 ? layoutPie(data, { ...layoutOptions, hidden }) : full,
        now
      );
      this.drawnLayouts.set(descriptor.id, layout);
      const sliceColors = descriptor.style?.sliceColors;
      // Colors are picked in the order of every label, so hiding a slice
      // never recolors the others
      full.slices.forEach(({ label }) =>
        this.getNamedColor(label, sliceColors)
      );
      const colors = layout.slices.map(({ label }) =>
        this.getNamedColor(label, sliceColors)
      );
      return {
        descriptor,
        layout,
        colors,
        legendLabels: full.slices.map(({ label }) => label),
      };
    });
  }

  /**
   * The slices listed in the legend: each label once, in the order drawn,
   * those hidden included, dimmed.
   */
  private getLegendShape(pies: readonly LaidOutPie[]): PlotShape {
    const series: SeriesDescriptor[] = [];
    const listed = new Set<string>();
    pies.forEach(({ descriptor, legendLabels }) => {
      const sliceColors = descriptor.style?.sliceColors;
      legendLabels.forEach(label => {
        if (!listed.has(label)) {
          listed.add(label);
          series.push({
            id: label,
            name: label,
            type: 'pie',
            style: { color: this.getNamedColor(label, sliceColors) },
            hidden: this.hidden.has(label),
          });
        }
      });
    });
    return { series };
  }

  protected findLegendItemAt(x: number, y: number): string | undefined {
    return this.legendPainter.hitTest(x, y);
  }

  protected getLegendItems(): readonly CanvasChartLegendItem[] {
    return this.legendItems;
  }

  /** Slices hidden or shown shrink away or grow, as data changes do. */
  protected beforeHiddenChange(): void {
    this.getChartSeries().forEach(({ id }) => this.beforeSeriesDataChange(id));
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

  protected paintData(): void {
    const { width, height, theme } = this;
    const laidOut = this.layOutPies();
    const legendShape = this.getLegendShape(laidOut);
    this.legendItems = legendShape.series.map(({ id, name }) => ({ id, name }));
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

  protected findHoverAt(x: number, y: number): PieHover | undefined {
    return this.findSlice(x, y);
  }

  protected paintHover(
    hover: PieHover | undefined,
    pointer: { x: number; y: number } | undefined,
    isVisible: boolean
  ): void {
    this.hoverPainter.paint({
      width: this.width,
      height: this.height,
      pies: this.pies,
      theme: this.theme,
      hover,
      pointer,
      isVisible,
    });
  }

  // eslint-disable-next-line class-methods-use-this
  protected hoversEqual(
    a: PieHover | undefined,
    b: PieHover | undefined
  ): boolean {
    return pieHoversEqual(a, b);
  }
}

export default PieView;
