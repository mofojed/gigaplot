import type { PlotTheme } from '../theme/PlotTheme';

/** Text rows in the tooltip box are this many times the font size apart. */
const TOOLTIP_LINE_HEIGHT = 1.5;
/** Space between a swatch and its name, in pixels. */
const SWATCH_GAP = 4;

export interface TooltipBoxInput {
  /** Size of the canvas, which the box is kept inside. */
  width: number;
  height: number;
  /** The point the box is drawn beside, in pixels from the canvas. */
  x: number;
  y: number;
  theme: PlotTheme;
  /** The bold first row, after a swatch of `color`. */
  title: string;
  color: string;
  /** Rows below the title, a name on the left and its value on the right. */
  rows: readonly (readonly [string, string])[];
}

/**
 * Draws a tooltip box beside a point, on its right unless that would leave
 * the canvas: a swatch and a bold title, then a name and a value per row.
 */
export function paintTooltipBox(
  context: CanvasRenderingContext2D,
  { width, height, x, y, theme, title, color, rows }: TooltipBoxInput
): void {
  const font = `${theme.fontSize}px ${theme.fontFamily}`;
  const headerFont = `bold ${font}`;
  const padding = theme.tooltipPadding;
  const lineHeight = Math.round(theme.fontSize * TOOLTIP_LINE_HEIGHT);
  const swatchSize = theme.legendSwatchSize;

  context.font = headerFont;
  const headerWidth =
    swatchSize + SWATCH_GAP + context.measureText(title).width;
  context.font = font;
  let nameWidth = 0;
  let valueWidth = 0;
  rows.forEach(([name, value]) => {
    nameWidth = Math.max(nameWidth, context.measureText(name).width);
    valueWidth = Math.max(valueWidth, context.measureText(value).width);
  });
  const rowWidth = nameWidth + theme.legendItemGap + valueWidth;
  const boxWidth = Math.ceil(Math.max(headerWidth, rowWidth) + padding * 2);
  const boxHeight = lineHeight * (rows.length + 1) + padding * 2;

  let left = x + theme.tooltipOffset;
  if (left + boxWidth > width) {
    left = x - theme.tooltipOffset - boxWidth;
  }
  left = Math.round(Math.max(0, left));
  const top = Math.round(
    Math.min(Math.max(0, y - boxHeight / 2), height - boxHeight)
  );

  context.fillStyle = theme.tooltipBackgroundColor;
  context.fillRect(left, top, boxWidth, boxHeight);
  context.strokeStyle = theme.tooltipBorderColor;
  context.lineWidth = 1;
  context.strokeRect(left + 0.5, top + 0.5, boxWidth - 1, boxHeight - 1);

  context.textBaseline = 'middle';
  context.textAlign = 'left';
  const headerY = top + padding + lineHeight / 2;
  context.fillStyle = color;
  context.fillRect(
    left + padding,
    headerY - swatchSize / 2,
    swatchSize,
    swatchSize
  );
  context.fillStyle = theme.tooltipTextColor;
  context.font = headerFont;
  context.fillText(title, left + padding + swatchSize + SWATCH_GAP, headerY);

  context.font = font;
  rows.forEach(([name, value], i) => {
    const rowY = top + padding + lineHeight * (i + 1.5);
    context.textAlign = 'left';
    context.fillText(name, left + padding, rowY);
    context.textAlign = 'right';
    context.fillText(value, left + boxWidth - padding, rowY);
  });
}
