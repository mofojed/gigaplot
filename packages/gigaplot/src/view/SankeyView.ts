import type { PlotDataSource } from '../model/PlotDataSource';
import { isSankeySeriesType, type PlotSeriesType } from '../model/PlotTypes';
import {
  CANVAS_CHART_RENDERER_NAME,
  CanvasChartView,
  type CanvasChartViewEventMap,
  type CanvasChartViewOptions,
} from './CanvasChartView';
import {
  SankeyHoverPainter,
  sankeyHoversEqual,
  type SankeyHover,
} from './SankeyHoverPainter';
import { SankeyPainter, type DrawnSankey } from './SankeyPainter';
import { formatPieValue } from './pieLayout';
import { easeInOutCubic, easeOutCubic, type Easing } from './seriesAnimation';
import {
  findSankeyLink,
  findSankeyNode,
  layoutSankey,
  tweenSankeyLayout,
  type SankeyLayout,
  type SankeyNodeAlign,
} from './sankeyLayout';

/** The name a Sankey plot reports as its renderer. */
export const SANKEY_RENDERER_NAME = CANVAS_CHART_RENDERER_NAME;

/** How Sankey diagrams are drawn. Every option applies to every diagram in the plot. */
export interface SankeyOptions {
  /** Which column each node goes in. Defaults to `justify`. */
  nodeAlign?: SankeyNodeAlign;
}

export type SankeyViewOptions = SankeyOptions & CanvasChartViewOptions;

export type SankeyViewEventMap = CanvasChartViewEventMap<SankeyHover>;

/**
 * Owns the DOM and the data of a plot of `sankey` series, a Sankey diagram
 * each, side by side.
 *
 * Reads any {@link PlotDataSource}, whose `sankey` series carry both ends of
 * a link per row. Sankey diagrams are never downsampled, so it asks for each
 * series once and then applies the source's deltas, which is how a live
 * table updates it. The diagram is laid out again on every change, starting
 * from the last layout, so nodes keep their order while only values change.
 *
 * Each node keeps the color it was first drawn in, so nodes of a live
 * diagram keep their colors as they move, and links take the color of the
 * node they flow from.
 *
 * Framework free on purpose. `SankeyPlot` is a thin React wrapper around this.
 */
export class SankeyView extends CanvasChartView<SankeyHover> {
  protected readonly chartName = 'sankey';

  private sankeyOptions: SankeyOptions;

  private sankeyPainter: SankeyPainter;

  private hoverPainter: SankeyHoverPainter;

  /** The diagrams of the last frame drawn, which hover tests against. */
  private diagrams: DrawnSankey[] = [];

  /** The last layout of each series, which the next starts from. */
  private layouts = new Map<string, SankeyLayout>();

  /** Each diagram as last drawn, which an animation starts from. */
  private drawnLayouts = new Map<string, SankeyLayout>();

  /** Diagrams moving to new data: where each started, and when. */
  private tweens = new Map<
    string,
    { from: SankeyLayout; start: number; ease: Easing }
  >();

  constructor(
    container: HTMLElement,
    source: PlotDataSource,
    options: SankeyViewOptions = {}
  ) {
    const { theme, followCssTheme, tooltip, animation, ...sankeyOptions } =
      options;
    super(container, source, { theme, followCssTheme, tooltip, animation });
    this.sankeyOptions = sankeyOptions;
    this.sankeyPainter = new SankeyPainter(this.createLayer('data'));
    this.hoverPainter = new SankeyHoverPainter(this.createLayer('hover'));
  }

  // eslint-disable-next-line class-methods-use-this
  protected isChartSeriesType(type: PlotSeriesType): boolean {
    return isSankeySeriesType(type);
  }

  protected resizeLayers(width: number, height: number, ratio: number): void {
    this.sankeyPainter.resize(width, height, ratio);
    this.hoverPainter.resize(width, height, ratio);
  }

  /** The diagrams of the last frame drawn: their nodes, links, colors, and places. */
  getDiagrams(): readonly DrawnSankey[] {
    return this.diagrams;
  }

  /** Replaces how diagrams are drawn. Unset options take their defaults. */
  setSankeyOptions(options: SankeyOptions): void {
    if (options.nodeAlign === this.sankeyOptions.nodeAlign) {
      return;
    }
    this.sankeyOptions = { ...options };
    this.invalidate();
  }

  protected beforeSeriesDataChange(seriesId: string): void {
    const drawn = this.drawnLayouts.get(seriesId);
    if (this.animation != null && drawn != null && drawn.nodes.length > 0) {
      this.tweens.set(seriesId, {
        from: drawn,
        start: performance.now(),
        // A diagram interrupted while moving carries on at speed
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

  /** A diagram as it is drawn now, partway to its data if moving. */
  private getDrawnLayout(
    id: string,
    layout: SankeyLayout,
    now: number
  ): SankeyLayout {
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
    return tweenSankeyLayout(tween.from, layout, tween.ease(progress));
  }

  /** Lays out a diagram per series side by side, with their names above when there are several. */
  private layOutDiagrams(): DrawnSankey[] {
    const now = performance.now();
    const { theme, width, height } = this;
    const series = this.getChartSeries();
    const isTitled = series.length > 1;
    const padding = theme.sankeyPadding;
    const titleHeight = isTitled ? theme.axisTitleFontSize + padding : 0;
    const cellWidth = width / Math.max(1, series.length);
    return series.map((descriptor, i) => {
      const left = cellWidth * i;
      const area = {
        left: left + padding,
        top: titleHeight + padding,
        width: Math.max(0, cellWidth - padding * 2),
        height: Math.max(0, height - titleHeight - padding * 2),
      };
      const target = layoutSankey(this.data.get(descriptor.id), area, {
        nodeAlign: this.sankeyOptions.nodeAlign,
        nodeWidth: theme.sankeyNodeWidth,
        nodePadding: theme.sankeyNodePadding,
        previous: this.layouts.get(descriptor.id),
      });
      this.layouts.set(descriptor.id, target);
      const layout = this.getDrawnLayout(descriptor.id, target, now);
      this.drawnLayouts.set(descriptor.id, layout);
      const nodeColors = descriptor.style?.nodeColors;
      const colors = layout.nodes.map(({ label }) =>
        this.getNamedColor(label, nodeColors)
      );
      const largest = Math.max(0, ...layout.nodes.map(node => node.value));
      const { valueFormatter } = descriptor;
      const resolution =
        largest > 0 ? 10 ** (Math.floor(Math.log10(largest)) - 3) : Number.NaN;
      return {
        seriesId: descriptor.id,
        name: descriptor.name,
        layout,
        colors,
        area,
        formatValue:
          valueFormatter != null
            ? value => valueFormatter(value, resolution)
            : value => formatPieValue(value, largest),
        title: isTitled
          ? {
              x: left + cellWidth / 2,
              y: padding / 2 + theme.axisTitleFontSize / 2,
            }
          : undefined,
      };
    });
  }

  protected paintData(): void {
    this.diagrams = this.layOutDiagrams();
    const ids = new Set(this.diagrams.map(diagram => diagram.seriesId));
    this.layouts.forEach((_layout, id) => {
      if (!ids.has(id)) {
        this.layouts.delete(id);
        this.drawnLayouts.delete(id);
        this.tweens.delete(id);
      }
    });
    this.sankeyPainter.paint({
      width: this.width,
      height: this.height,
      diagrams: this.diagrams,
      theme: this.theme,
    });
  }

  /** The node or link under a point, in pixels from the container, if any. Nodes come first. */
  findNodeOrLink(x: number, y: number): SankeyHover | undefined {
    for (let d = 0; d < this.diagrams.length; d += 1) {
      const { seriesId, name, layout, colors } = this.diagrams[d];
      const nodeIndex = findSankeyNode(layout, x, y);
      if (nodeIndex >= 0) {
        const node = layout.nodes[nodeIndex];
        return {
          kind: 'node',
          seriesId,
          seriesName: name,
          label: node.label,
          valueIn: node.valueIn,
          valueOut: node.valueOut,
          color: colors[nodeIndex],
          index: nodeIndex,
        };
      }
      const linkIndex = findSankeyLink(layout, x, y);
      if (linkIndex >= 0) {
        const link = layout.links[linkIndex];
        return {
          kind: 'link',
          seriesId,
          seriesName: name,
          source: layout.nodes[link.source].label,
          target: layout.nodes[link.target].label,
          value: link.value,
          color: colors[link.source],
          index: linkIndex,
        };
      }
    }
    return undefined;
  }

  protected findHoverAt(x: number, y: number): SankeyHover | undefined {
    return this.findNodeOrLink(x, y);
  }

  protected paintHover(
    hover: SankeyHover | undefined,
    pointer: { x: number; y: number } | undefined,
    isVisible: boolean
  ): void {
    this.hoverPainter.paint({
      width: this.width,
      height: this.height,
      diagrams: this.diagrams,
      theme: this.theme,
      hover,
      pointer,
      isVisible,
    });
  }

  // eslint-disable-next-line class-methods-use-this
  protected hoversEqual(
    a: SankeyHover | undefined,
    b: SankeyHover | undefined
  ): boolean {
    return sankeyHoversEqual(a, b);
  }
}

export default SankeyView;
