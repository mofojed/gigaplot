import type { PlotTheme } from '../theme/PlotTheme';
import { traceSlice, type DrawnPie } from './PiePainter';
import { formatPiePercent } from './pieLayout';
import { paintTooltipBox } from './tooltipBox';

/** The slice under the cursor of a pie. */
export interface PieHover {
  seriesId: string;
  /** The name of the series the slice is part of. */
  seriesName: string;
  label: string;
  value: number;
  /** The slice's share of its pie, from 0 to 1. */
  fraction: number;
  color: string;
  /** Index of the slice in its pie, as laid out. */
  index: number;
}

export interface PieHoverPaintInput {
  width: number;
  height: number;
  pies: readonly DrawnPie[];
  theme: PlotTheme;
  hover: PieHover | undefined;
  /** The cursor, in pixels from the container, which the box is drawn beside. */
  pointer: { x: number; y: number } | undefined;
  /** Outlines the slice and lists its values. */
  isVisible: boolean;
}

/** True if two hovers name the same slice with the same value. */
export function pieHoversEqual(
  a: PieHover | undefined,
  b: PieHover | undefined
): boolean {
  return (
    a === b ||
    (a != null &&
      b != null &&
      a.seriesId === b.seriesId &&
      a.label === b.label &&
      a.value === b.value &&
      a.fraction === b.fraction &&
      a.color === b.color)
  );
}

/**
 * Draws the hovered slice of a pie: an outline around it and a box beside
 * the cursor with its label, value, and share. Drawn on its own canvas above
 * the data, so moving the cursor never redraws the pie.
 */
export class PieHoverPainter {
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

  paint({
    width,
    height,
    pies,
    theme,
    hover,
    pointer,
    isVisible,
  }: PieHoverPaintInput): void {
    const { context } = this;
    if (context == null) {
      return;
    }
    context.clearRect(0, 0, width, height);
    if (hover == null || pointer == null || !isVisible) {
      return;
    }
    const pie = pies.find(each => each.seriesId === hover.seriesId);
    const slice = pie?.layout.slices[hover.index];
    if (pie == null || slice == null) {
      return;
    }
    context.beginPath();
    traceSlice(context, slice, pie.geometry);
    context.strokeStyle = theme.tooltipTextColor;
    context.lineWidth = theme.pieHoverBorderWidth;
    context.lineJoin = 'round';
    context.setLineDash([]);
    context.stroke();

    paintTooltipBox(context, {
      width,
      height,
      x: pointer.x,
      y: pointer.y,
      theme,
      title: hover.label,
      color: hover.color,
      rows: [
        [hover.seriesName || 'value', pie.formatValue(hover.value)],
        ['percent', formatPiePercent(hover.fraction)],
      ],
    });
  }
}

export default PieHoverPainter;
