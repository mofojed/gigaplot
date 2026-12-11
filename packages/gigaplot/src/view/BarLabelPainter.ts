import {
  PRIMARY_Y_AXIS,
  isGanttSeriesData,
  type AxisValueFormatter,
  type Bounds,
  type PlotShape,
  type SeriesData,
} from '../model/PlotTypes';
import { formatValue } from '../scale/ticks';
import type { PlotTheme } from '../theme/PlotTheme';
import type { PlotArea } from './AxisPainter';

/**
 * Rows at least this many times the font size tall have room for a label,
 * like tick labels on a y axis.
 */
const LABEL_ROW_HEIGHT = 1.2;

/**
 * The most labels drawn in a frame. More would not fit on screen legibly,
 * and this bounds the cost of a frame whatever the data.
 */
export const MAX_BAR_LABELS = 2000;

export interface BarLabelPaintInput {
  width: number;
  height: number;
  area: PlotArea;
  viewport: Bounds;
  /** The viewports of series on axes besides the primary ones, by id. */
  seriesViewports?: ReadonlyMap<string, Bounds>;
  shape: PlotShape;
  theme: PlotTheme;
  getSeriesData: (seriesId: string) => SeriesData | undefined;
}

/**
 * Labels the bars of `gantt` series that ask for it, with `barLabels`, with
 * the name of each bar's row beside its end, as a schedule does. Drawn on its
 * own layer above the data, in the tick labels' color and font, and only
 * while rows are tall enough for text.
 */
export class BarLabelPainter {
  private context: CanvasRenderingContext2D | null = null;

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

  /** The formatter of the y axis a series is drawn against. */
  private static getFormatter(
    shape: PlotShape,
    yAxis: string | undefined
  ): AxisValueFormatter {
    if (yAxis == null || yAxis === PRIMARY_Y_AXIS) {
      return shape.yAxisFormatter ?? formatValue;
    }
    return (
      shape.axes?.find(axis => axis.id === yAxis)?.formatter ?? formatValue
    );
  }

  paint(input: BarLabelPaintInput): void {
    const { context } = this;
    if (context == null) {
      return;
    }
    const { width, height, area, shape, theme } = input;
    context.clearRect(0, 0, width, height);
    const labelled = shape.series.filter(
      series =>
        series.type === 'gantt' &&
        series.style?.barLabels === true &&
        series.hidden !== true
    );
    if (labelled.length === 0 || !(area.width > 0) || !(area.height > 0)) {
      return;
    }
    context.save();
    context.beginPath();
    context.rect(area.left, area.top, area.width, area.height);
    context.clip();
    context.font = `${theme.fontSize}px ${theme.fontFamily}`;
    context.fillStyle = theme.tickLabelColor;
    context.textAlign = 'left';
    context.textBaseline = 'middle';
    let count = 0;
    for (let s = 0; s < labelled.length && count < MAX_BAR_LABELS; s += 1) {
      const descriptor = labelled[s];
      const viewport =
        input.seriesViewports?.get(descriptor.id) ?? input.viewport;
      const data = input.getSeriesData(descriptor.id);
      const xSpan = viewport.xMax - viewport.xMin;
      const ySpan = viewport.yMax - viewport.yMin;
      const yPerPixel = ySpan / area.height;
      // Rows are 1 apart, so this is how tall each one is on screen
      const rowPixels = 1 / yPerPixel;
      if (
        data != null &&
        isGanttSeriesData(data) &&
        xSpan > 0 &&
        ySpan > 0 &&
        rowPixels >= theme.fontSize * LABEL_ROW_HEIGHT
      ) {
        const format = BarLabelPainter.getFormatter(shape, descriptor.yAxis);
        const right = area.left + area.width;
        for (let i = 0; i < data.length && count < MAX_BAR_LABELS; i += 1) {
          const start = data.x[i];
          const row = data.y[i];
          const end = Number.isFinite(data.xEnd[i]) ? data.xEnd[i] : start;
          if (
            row >= viewport.yMin - 0.5 &&
            row <= viewport.yMax + 0.5 &&
            Number.isFinite(start)
          ) {
            const x =
              area.left +
              ((Math.max(start, end) - viewport.xMin) / xSpan) * area.width +
              theme.tickLabelPadding;
            // Labels begin past the end of their bar, so one ending past the
            // right edge has nothing to show. One ending far left may still
            // reach into view, which the clip trims.
            if (x < right && x > area.left - area.width) {
              const y =
                area.top + ((viewport.yMax - row) / ySpan) * area.height;
              context.fillText(format(row, yPerPixel), x, y);
              count += 1;
            }
          }
        }
      }
    }
    context.restore();
  }
}

export default BarLabelPainter;
