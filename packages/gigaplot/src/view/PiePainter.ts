import { pickContrastingColor } from '../theme/parseColor';
import type { PlotTheme } from '../theme/PlotTheme';
import {
  fitsInSlice,
  formatPiePercent,
  getSliceTextPosition,
  type PieGeometry,
  type PieLayout,
  type PieSliceLayout,
  type PieTextPart,
} from './pieLayout';

/** Lines of slice text are this many times the font size apart. */
const TEXT_LINE_HEIGHT = 1.2;

/** A pie as drawn: its slices, their colors, and where it is. */
export interface DrawnPie {
  seriesId: string;
  name: string;
  layout: PieLayout;
  /** The color of each slice, in the order of `layout.slices`. */
  colors: string[];
  geometry: PieGeometry;
  /** Formats a slice's value, on the slice and in its tooltip. */
  formatValue: (value: number) => string;
  /** Where the pie's name is centered, when a plot has several. */
  title?: { x: number; y: number };
}

export interface PiePaintInput {
  width: number;
  height: number;
  pies: readonly DrawnPie[];
  theme: PlotTheme;
  /** What to write on each slice that has room for it. */
  textInfo: readonly PieTextPart[];
  /** Opacity of the slices' fills, from 0 to 1. */
  opacity: number;
}

/** Traces the outline of a slice, as a wedge or, with a hole, a ring segment. */
export function traceSlice(
  context: CanvasRenderingContext2D | Path2D,
  slice: PieSliceLayout,
  { centerX, centerY, radius, innerRadius }: PieGeometry
): void {
  if (innerRadius > 0) {
    context.moveTo(
      centerX + Math.cos(slice.startAngle) * radius,
      centerY + Math.sin(slice.startAngle) * radius
    );
    context.arc(centerX, centerY, radius, slice.startAngle, slice.endAngle);
    context.arc(
      centerX,
      centerY,
      innerRadius,
      slice.endAngle,
      slice.startAngle,
      true
    );
  } else if (slice.fraction >= 1) {
    context.moveTo(centerX + radius, centerY);
    context.arc(centerX, centerY, radius, 0, Math.PI * 2);
  } else {
    context.moveTo(centerX, centerY);
    context.arc(centerX, centerY, radius, slice.startAngle, slice.endAngle);
  }
  context.closePath();
}

/** The lines of text written on a slice. */
export function getSliceText(
  slice: PieSliceLayout,
  textInfo: readonly PieTextPart[],
  formatValue: (value: number) => string
): string[] {
  return textInfo.map(part => {
    if (part === 'label') {
      return slice.label;
    }
    if (part === 'value') {
      return formatValue(slice.value);
    }
    return formatPiePercent(slice.fraction);
  });
}

/**
 * Draws pies on the data layer: each slice filled in its color and cut apart
 * from its neighbours by an outline, with text on the slices that have room
 * for it, and each pie's name above it when there are several.
 */
export class PiePainter {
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
    textInfo,
    opacity,
  }: PiePaintInput): void {
    const { context } = this;
    if (context == null) {
      return;
    }
    context.clearRect(0, 0, width, height);
    context.fillStyle = theme.backgroundColor;
    context.fillRect(0, 0, width, height);
    pies.forEach(pie => {
      this.paintSlices(pie, theme, opacity);
      if (textInfo.length > 0) {
        this.paintText(pie, theme, textInfo);
      }
      if (pie.title != null) {
        context.fillStyle = theme.axisTitleColor;
        context.font = `${theme.axisTitleFontSize}px ${theme.fontFamily}`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(pie.name, pie.title.x, pie.title.y);
      }
    });
  }

  private paintSlices(pie: DrawnPie, theme: PlotTheme, opacity: number): void {
    const context = this.context as CanvasRenderingContext2D;
    const { slices } = pie.layout;
    if (pie.geometry.radius <= 0) {
      return;
    }
    context.globalAlpha = Math.min(1, Math.max(0, opacity));
    slices.forEach((slice, i) => {
      context.beginPath();
      traceSlice(context, slice, pie.geometry);
      context.fillStyle = pie.colors[i];
      context.fill();
    });
    context.globalAlpha = 1;
    // A lone slice has no neighbours to be cut apart from
    if (theme.pieBorderWidth > 0 && slices.length > 1) {
      context.strokeStyle = theme.pieBorderColor;
      context.lineWidth = theme.pieBorderWidth;
      context.lineJoin = 'round';
      slices.forEach(slice => {
        context.beginPath();
        traceSlice(context, slice, pie.geometry);
        context.stroke();
      });
    }
  }

  private paintText(
    pie: DrawnPie,
    theme: PlotTheme,
    textInfo: readonly PieTextPart[]
  ): void {
    const context = this.context as CanvasRenderingContext2D;
    const textColors = [theme.backgroundColor, theme.tooltipTextColor];
    const lineHeight = theme.fontSize * TEXT_LINE_HEIGHT;
    context.font = `${theme.fontSize}px ${theme.fontFamily}`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    pie.layout.slices.forEach((slice, i) => {
      const lines = getSliceText(slice, textInfo, pie.formatValue);
      const textWidth = Math.max(
        ...lines.map(line => context.measureText(line).width)
      );
      const textHeight = lines.length * lineHeight;
      const { x, y } = getSliceTextPosition(slice, pie.geometry);
      // Text that would spill onto a neighbour is left off, as in plotly
      if (
        !fitsInSlice(
          slice,
          pie.geometry,
          x,
          y,
          textWidth + theme.tooltipPadding,
          textHeight
        )
      ) {
        return;
      }
      context.fillStyle = pickContrastingColor(pie.colors[i], textColors);
      lines.forEach((line, row) => {
        context.fillText(
          line,
          x,
          y - textHeight / 2 + lineHeight * (row + 0.5)
        );
      });
    });
  }
}

export default PiePainter;
