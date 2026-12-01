import type { Bounds, SeriesStyle } from '../model/PlotTypes';
import type { PlotTheme } from '../theme/PlotTheme';

/** Bars are never drawn shorter than this many pixels, however small their rows. */
export const GANTT_MIN_BAR_HEIGHT = 1;

/**
 * Half the height of a `gantt` bar, in y units: its series' `barHeight`, or
 * else the theme's, of a row.
 */
export function getGanttHalfBarHeight(
  theme: PlotTheme,
  style?: SeriesStyle
): number {
  return Math.max(0, style?.barHeight ?? theme.ganttBarHeight) / 2;
}

/**
 * The rectangle a `gantt` bar covers, in data units: from its start to its
 * end, either way round, and its row plus or minus half the bar height. A bar
 * narrower than `ganttMinBarWidth` pixels, or shorter than a pixel, grows
 * about its center to that size, so every bar shows. Undefined for a bar
 * missing its start or row. A missing end draws a milestone at the start.
 *
 * @param xPerPixel Data units along x per CSS pixel
 * @param yPerPixel Data units along y per CSS pixel
 * @param style The series' style, which may set its bar height
 */
export function getGanttBarRect(
  start: number,
  end: number,
  row: number,
  theme: PlotTheme,
  xPerPixel: number,
  yPerPixel: number,
  style?: SeriesStyle
): Bounds | undefined {
  if (!Number.isFinite(start) || !Number.isFinite(row)) {
    return undefined;
  }
  const finishedAt = Number.isFinite(end) ? end : start;
  let xMin = Math.min(start, finishedAt);
  let xMax = Math.max(start, finishedAt);
  const minWidth = Math.max(0, theme.ganttMinBarWidth) * xPerPixel;
  if (xMax - xMin < minWidth) {
    const center = (xMin + xMax) / 2;
    xMin = center - minWidth / 2;
    xMax = center + minWidth / 2;
  }
  const halfHeight = Math.max(
    getGanttHalfBarHeight(theme, style),
    (GANTT_MIN_BAR_HEIGHT * yPerPixel) / 2
  );
  return { xMin, xMax, yMin: row - halfHeight, yMax: row + halfHeight };
}
