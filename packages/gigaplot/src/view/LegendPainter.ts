import type {
  PlotShape,
  SeriesData,
  SeriesDescriptor,
} from '../model/PlotTypes';
import { rgbaToCss } from '../renderers/areaFill';
import {
  getChoroplethValueRange,
  resolveColorScale,
} from '../renderers/colorScale';
import { linearTicks } from '../scale/ticks';
import { getSeriesSwatchColor, type PlotTheme } from '../theme/PlotTheme';
import type { PlotArea } from './AxisPainter';

/**
 * Where the legend is drawn. `overlay` lists the series in a row across the
 * top of the plot area, over the data. `right` lists them in a column beside
 * the plot area, which shrinks to make room.
 */
export type PlotLegendPosition = 'overlay' | 'right';

/** Space between a legend swatch and its label, in pixels. */
const SWATCH_LABEL_GAP = 4;

/** Inset of the overlay legend from the plot area's top left corner. */
const OVERLAY_INSET = 8;

/** Vertical space between rows of the legend beside the plot, in pixels. */
const ROW_GAP = 6;

/** Space for color bars grows in steps of this many pixels, so it rarely changes. */
const COLOR_BAR_WIDTH_STEP = 8;

/** Ticks on a color bar are about this many font sizes apart. */
const COLOR_BAR_TICK_SPACING = 3;

/**
 * Height of the row an overlay legend is drawn in, at the top of the plot
 * area, for plots that keep it clear, such as pies.
 */
export function getLegendRowHeight(theme: PlotTheme): number {
  return Math.max(10, theme.legendSwatchSize / 2 + 6) * 2;
}

/** Where a legend entry was drawn, in pixels from the canvas' top left. */
export interface LegendItemBounds {
  seriesId: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Reads the data a series draws, for color bars without a value range. */
export type LegendSeriesData = (seriesId: string) => SeriesData | undefined;

/** True for series listed in the legend. Choropleths show a color bar instead. */
export function isLegendListed(series: SeriesDescriptor): boolean {
  return series.type !== 'choropleth';
}

/** True for series whose color scale is shown in a bar beside the plot. */
export function hasColorBar(series: SeriesDescriptor): boolean {
  return series.type === 'choropleth' && series.style?.colorBar !== false;
}

/** The values a color bar labels, and how. */
function getColorBarTicks(
  series: SeriesDescriptor,
  data: SeriesData | undefined,
  theme: PlotTheme,
  length: number
): { min: number; max: number; ticks: { value: number; label: string }[] } {
  const { min, max } = getChoroplethValueRange(series, data);
  const count = Math.max(
    2,
    Math.floor(length / (theme.fontSize * COLOR_BAR_TICK_SPACING))
  );
  const ticks = linearTicks(min, max, count);
  const step = ticks.length > 1 ? ticks[1].value - ticks[0].value : max - min;
  const { valueFormatter } = series;
  return {
    min,
    max,
    ticks:
      valueFormatter != null
        ? ticks.map(({ value }) => ({
            value,
            label: valueFormatter(value, step),
          }))
        : ticks,
  };
}

/**
 * Draws the series legend on its own layer above the data, so series never
 * cover it.
 */
export class LegendPainter {
  private context: CanvasRenderingContext2D | null = null;

  /** The entries of the last legend painted, for hit testing clicks. */
  private items: LegendItemBounds[] = [];

  constructor(private canvas: HTMLCanvasElement) {
    this.context = canvas.getContext('2d');
  }

  resize(width: number, height: number, devicePixelRatio: number): void {
    const { context } = this;
    if (context == null) {
      return;
    }
    this.canvas.width = Math.max(1, Math.round(width * devicePixelRatio));
    this.canvas.height = Math.max(1, Math.round(height * devicePixelRatio));
    context.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  }

  /**
   * Width a legend beside the plot needs, including the gap separating it from
   * the plot area. Returns 0 with no series or if text cannot be measured.
   */
  measureWidth(shape: PlotShape, theme: PlotTheme): number {
    const { context } = this;
    if (context == null || shape.series.length === 0) {
      return 0;
    }
    context.font = `${theme.fontSize}px ${theme.fontFamily}`;
    let widest = 0;
    for (let i = 0; i < shape.series.length; i += 1) {
      if (isLegendListed(shape.series[i])) {
        widest = Math.max(
          widest,
          context.measureText(shape.series[i].name).width
        );
      }
    }
    if (!shape.series.some(isLegendListed)) {
      return 0;
    }
    return Math.ceil(
      theme.legendItemGap + theme.legendSwatchSize + SWATCH_LABEL_GAP + widest
    );
  }

  /**
   * Width the color bars of a shape's `choropleth` series need beside the
   * plot, one for each, or 0 with none.
   */
  measureColorBarWidth(
    shape: PlotShape,
    theme: PlotTheme,
    height: number,
    getSeriesData?: LegendSeriesData
  ): number {
    const { context } = this;
    if (context == null) {
      return 0;
    }
    context.font = `${theme.fontSize}px ${theme.fontFamily}`;
    let total = 0;
    shape.series.forEach(series => {
      if (hasColorBar(series)) {
        const { ticks } = getColorBarTicks(
          series,
          getSeriesData?.(series.id),
          theme,
          height
        );
        const labelWidth = Math.max(
          0,
          ...ticks.map(tick => context.measureText(tick.label).width)
        );
        total +=
          theme.legendItemGap +
          theme.colorBarWidth +
          theme.tickLabelPadding +
          labelWidth;
      }
    });
    return total > 0
      ? Math.ceil((total + theme.margin.right) / COLOR_BAR_WIDTH_STEP) *
          COLOR_BAR_WIDTH_STEP
      : 0;
  }

  /** Where the entries of the last legend painted are. */
  getItems(): readonly LegendItemBounds[] {
    return this.items;
  }

  /** The id of the series whose legend entry is at a point, if any. */
  hitTest(x: number, y: number): string | undefined {
    return this.items.find(
      item =>
        x >= item.left &&
        x <= item.left + item.width &&
        y >= item.top &&
        y <= item.top + item.height
    )?.seriesId;
  }

  paint(
    width: number,
    height: number,
    area: PlotArea,
    shape: PlotShape,
    theme: PlotTheme,
    position: PlotLegendPosition,
    colorBarWidth = 0,
    getSeriesData?: LegendSeriesData
  ): void {
    const { context } = this;
    if (context == null) {
      return;
    }
    context.clearRect(0, 0, width, height);
    this.items = [];
    if (shape.series.length === 0) {
      return;
    }
    context.font = `${theme.fontSize}px ${theme.fontFamily}`;
    context.textBaseline = 'middle';
    context.textAlign = 'left';
    if (shape.series.some(isLegendListed)) {
      if (position === 'right') {
        this.paintColumn(width - colorBarWidth, area, shape, theme);
      } else {
        this.paintRow(area, shape, theme);
      }
    }
    if (colorBarWidth > 0) {
      this.paintColorBars(
        width - colorBarWidth,
        area,
        shape,
        theme,
        getSeriesData
      );
    }
  }

  /**
   * Draws a color bar for each `choropleth` series, from `left`: its color
   * scale from its lowest value at the bottom to its highest at the top,
   * with ticks beside it, under its name.
   */
  private paintColorBars(
    left: number,
    area: PlotArea,
    shape: PlotShape,
    theme: PlotTheme,
    getSeriesData?: LegendSeriesData
  ): void {
    const context = this.context as CanvasRenderingContext2D;
    const titleHeight = theme.fontSize + ROW_GAP;
    const top = area.top + titleHeight;
    const length = Math.max(1, area.height - titleHeight);
    let x = left;
    shape.series.forEach(series => {
      if (!hasColorBar(series)) {
        return;
      }
      const data = getSeriesData?.(series.id);
      const scale = resolveColorScale(series, data, theme);
      const { min, max, ticks } = getColorBarTicks(series, data, theme, length);
      const barLeft = x + theme.legendItemGap;
      const gradient = context.createLinearGradient(0, top + length, 0, top);
      scale.stops.forEach(stop =>
        gradient.addColorStop(
          Math.min(1, Math.max(0, stop.offset)),
          rgbaToCss(stop.color)
        )
      );
      context.fillStyle = gradient;
      context.fillRect(barLeft, top, theme.colorBarWidth, length);
      context.strokeStyle = theme.axisColor;
      context.lineWidth = theme.axisLineWidth;
      context.strokeRect(
        Math.round(barLeft) + 0.5,
        Math.round(top) + 0.5,
        Math.round(theme.colorBarWidth) - 1,
        Math.round(length) - 1
      );
      const labelX = barLeft + theme.colorBarWidth + theme.tickLabelPadding;
      context.fillStyle = theme.tickLabelColor;
      context.textAlign = 'left';
      context.textBaseline = 'middle';
      let labelWidth = 0;
      ticks.forEach(({ value, label }) => {
        const y = top + length - ((value - min) / (max - min)) * length;
        context.fillText(label, labelX, y);
        labelWidth = Math.max(labelWidth, context.measureText(label).width);
      });
      const barWidth =
        theme.legendItemGap +
        theme.colorBarWidth +
        theme.tickLabelPadding +
        labelWidth;
      context.fillStyle = theme.legendTextColor;
      context.textBaseline = 'middle';
      context.fillText(
        series.name,
        barLeft,
        area.top + theme.fontSize / 2,
        Math.max(1, barWidth - theme.legendItemGap)
      );
      x += barWidth;
    });
  }

  private paintRow(area: PlotArea, shape: PlotShape, theme: PlotTheme): void {
    const context = this.context as CanvasRenderingContext2D;
    const { legendSwatchSize: swatchSize } = theme;
    let x = area.left + OVERLAY_INSET;
    const rowHeight = getLegendRowHeight(theme);
    const y = area.top + rowHeight / 2;
    for (let i = 0; i < shape.series.length; i += 1) {
      const series = shape.series[i];
      if (!isLegendListed(series)) {
        // eslint-disable-next-line no-continue
        continue;
      }
      context.globalAlpha =
        series.hidden === true ? theme.legendHiddenOpacity : 1;
      context.fillStyle = getSeriesSwatchColor(theme, i, series);
      context.fillRect(x, y - swatchSize / 2, swatchSize, swatchSize);
      context.fillStyle = theme.legendTextColor;
      const labelX = x + swatchSize + SWATCH_LABEL_GAP;
      context.fillText(series.name, labelX, y);
      const labelEnd = labelX + context.measureText(series.name).width;
      // Entries reach halfway across the gaps, so nothing between them is dead
      this.items.push({
        seriesId: series.id,
        left: x - theme.legendItemGap / 2,
        top: y - rowHeight / 2,
        width: labelEnd - x + theme.legendItemGap,
        height: rowHeight,
      });
      x = labelEnd + theme.legendItemGap;
    }
    context.globalAlpha = 1;
  }

  private paintColumn(
    width: number,
    area: PlotArea,
    shape: PlotShape,
    theme: PlotTheme
  ): void {
    const context = this.context as CanvasRenderingContext2D;
    const { legendSwatchSize: swatchSize } = theme;
    const rowHeight = Math.max(theme.fontSize, swatchSize) + ROW_GAP;
    const x = area.left + area.width + theme.legendItemGap;
    const labelX = x + swatchSize + SWATCH_LABEL_GAP;
    // Long names are squeezed to fit, like axis titles
    const labelWidth = Math.max(1, width - labelX);
    const listed = shape.series.filter(isLegendListed);
    for (let i = 0; i < listed.length; i += 1) {
      const series = listed[i];
      const y = area.top + rowHeight * i + rowHeight / 2;
      context.globalAlpha =
        series.hidden === true ? theme.legendHiddenOpacity : 1;
      // Colors follow each series' place in the shape, as they are drawn
      context.fillStyle = getSeriesSwatchColor(
        theme,
        shape.series.indexOf(series),
        series
      );
      context.fillRect(x, y - swatchSize / 2, swatchSize, swatchSize);
      context.fillStyle = theme.legendTextColor;
      context.fillText(series.name, labelX, y, labelWidth);
      this.items.push({
        seriesId: series.id,
        left: x,
        top: y - rowHeight / 2,
        width:
          labelX -
          x +
          Math.min(labelWidth, context.measureText(series.name).width),
        height: rowHeight,
      });
    }
    context.globalAlpha = 1;
  }
}

export default LegendPainter;
