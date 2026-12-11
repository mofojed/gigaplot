import {
  isChoroplethSeriesData,
  isGanttSeriesData,
  isOhlcSeriesData,
  type GanttSeriesData,
  type Bounds,
  type PixelSize,
  type PlotSeriesType,
  type PlotShape,
  type SeriesData,
  type SeriesStyle,
} from '../model/PlotTypes';
import {
  GANTT_MIN_BAR_HEIGHT,
  getGanttBarRect,
  getGanttHalfBarHeight,
} from '../renderers/ganttBars';
import { isOhlcBarIncreasing } from '../renderers/ohlcBars';
import { rgbaToCss } from '../renderers/areaFill';
import { resolveColorScale, sampleColorScale } from '../renderers/colorScale';
import { findRegionAt } from '../model/regionGeometry';
import { getSeriesColor, type PlotTheme } from '../theme/PlotTheme';

/** Which parts of the hover overlay to draw. */
export interface PlotTooltipOptions {
  /** A box beside the cursor listing each hovered value. */
  box?: boolean;
  /** A marker on each hovered point. */
  markers?: boolean;
  /** Dashed lines from each hovered point to the x and y axes. */
  guides?: boolean;
  /** The hovered x value, labelled on the x axis. */
  xAxisLabel?: boolean;
  /** Each hovered y value, labelled on the y axis in its series' color. */
  yAxisLabels?: boolean;
}

export type ResolvedTooltipOptions = Required<PlotTooltipOptions>;

export const DEFAULT_TOOLTIP_OPTIONS: Readonly<ResolvedTooltipOptions> =
  Object.freeze({
    box: true,
    markers: true,
    guides: false,
    xAxisLabel: false,
    yAxisLabels: false,
  });

/**
 * `true` or `undefined` uses the defaults, `false` draws nothing, and an object
 * changes only the parts it sets.
 */
export function resolveTooltipOptions(
  tooltip: boolean | PlotTooltipOptions | undefined
): ResolvedTooltipOptions {
  if (tooltip === false) {
    return {
      box: false,
      markers: false,
      guides: false,
      xAxisLabel: false,
      yAxisLabels: false,
    };
  }
  if (tooltip == null || tooltip === true) {
    return { ...DEFAULT_TOOLTIP_OPTIONS };
  }
  const resolved = { ...DEFAULT_TOOLTIP_OPTIONS };
  const keys = Object.keys(resolved) as (keyof ResolvedTooltipOptions)[];
  for (let i = 0; i < keys.length; i += 1) {
    const value = tooltip[keys[i]];
    if (value != null) {
      resolved[keys[i]] = value;
    }
  }
  return resolved;
}

export function isTooltipVisible(options: ResolvedTooltipOptions): boolean {
  return Object.values(options).some(Boolean);
}

/** A data point under the cursor. */
export interface PlotHoverPoint {
  seriesId: string;
  /** Index of the series in the shape, which picks its colorway color. */
  seriesIndex: number;
  name: string;
  type: PlotSeriesType;
  /**
   * The color the point is drawn with. For a bar, its increasing or
   * decreasing color.
   */
  color: string;
  /** The point's x, or where a gantt bar starts. */
  x: number;
  /** Where a `gantt` bar ends. Its row is `y`. */
  xEnd?: number;
  /**
   * Where the point is drawn: the value, a bar's close, the top of a stacked
   * area, or a gantt bar's row.
   */
  y: number;
  /**
   * The series' own value, when it is not `y`. A stacked area is drawn at
   * the running total, so this is that less the total below. For a
   * `choropleth`, the value of the region under the cursor, which picks its
   * color.
   */
  value?: number;
  /** The name of a hovered `choropleth` region, if it has one. */
  label?: string;
  /**
   * How many regions a hovered `choropleth` region stands for, when it is a
   * cell of regions too small to see, merged by downsampling. Its value is
   * their mean.
   */
  count?: number;
  /**
   * The index of a hovered `choropleth` region among those drawn, which for
   * downsampled data is not its index in the source.
   */
  region?: number;
  /** Present for `ohlc` and `candlestick` series. */
  open?: number;
  high?: number;
  low?: number;
  /** The x axis the series is drawn against, when it is not the primary one. */
  xAxis?: string;
  /** The y axis the series is drawn against, when it is not the primary one. */
  yAxis?: string;
}

/** True for series that snap to the cursor's x rather than needing a hit. */
export function isSnappingSeriesType(type: PlotSeriesType): boolean {
  return type !== 'scatter' && type !== 'gantt' && type !== 'choropleth';
}

/** What the cursor is over. */
export interface PlotHover {
  /** The cursor position in data space. */
  x: number;
  y: number;
  /** One point per hovered series, in series order. */
  points: PlotHoverPoint[];
}

export interface HoverHitTestInput {
  shape: PlotShape;
  viewport: Bounds;
  /**
   * The viewports of series drawn against axes besides the primary ones, by
   * id, in the units of their axes. Other series use `viewport`.
   */
  seriesViewports?: ReadonlyMap<string, Bounds>;
  /** Size of the plot area. */
  area: PixelSize;
  /** Cursor position in pixels from the top left of the plot area. */
  cursor: { x: number; y: number };
  theme: PlotTheme;
  getSeriesData: (seriesId: string) => SeriesData | undefined;
}

/**
 * The point of a line series nearest the cursor along x. Points sharing that
 * x, such as the min and max a downsampler keeps for one pixel column, are
 * told apart by the one nearest the cursor along y.
 *
 * A linear scan rather than a binary search: lines are not guaranteed to be
 * sorted, and the renderer only holds about as many points as there are
 * pixels unless the data is complete.
 */
function findLinePoint(
  data: SeriesData,
  cursorX: number,
  cursorY: number,
  maxXDistance: number
): number {
  let best = -1;
  let bestDx = Infinity;
  let bestDy = Infinity;
  let xMin = Infinity;
  let xMax = -Infinity;
  for (let i = 0; i < data.length; i += 1) {
    const x = data.x[i];
    const y = data.y[i];
    if (Number.isFinite(x) && Number.isFinite(y)) {
      xMin = Math.min(xMin, x);
      xMax = Math.max(xMax, x);
      const dx = Math.abs(x - cursorX);
      if (dx < bestDx) {
        best = i;
        bestDx = dx;
        bestDy = Math.abs(y - cursorY);
      } else if (dx === bestDx) {
        const dy = Math.abs(y - cursorY);
        if (dy < bestDy) {
          best = i;
          bestDy = dy;
        }
      }
    }
  }
  // Past the ends of a line there is nothing to snap to
  if (cursorX < xMin - maxXDistance || cursorX > xMax + maxXDistance) {
    return -1;
  }
  return best;
}

/** The scatter point nearest the cursor, if any is within `radius` pixels. */
function findScatterPoint(
  data: SeriesData,
  cursorX: number,
  cursorY: number,
  xPerPixel: number,
  yPerPixel: number,
  radius: number
): number {
  let best = -1;
  let bestDistance = radius * radius;
  for (let i = 0; i < data.length; i += 1) {
    const dx = (data.x[i] - cursorX) / xPerPixel;
    if (Math.abs(dx) <= radius) {
      const dy = (data.y[i] - cursorY) / yPerPixel;
      const distance = dx * dx + dy * dy;
      if (distance <= bestDistance) {
        best = i;
        bestDistance = distance;
      }
    }
  }
  return best;
}

/**
 * The gantt bar under the cursor, or else the nearest within `radius`
 * pixels, as drawn: grown to its least size. Of bars equally near, the last,
 * which is drawn on top, wins. Its distance, squared in pixels, is written
 * to `distanceOut`.
 */
function findGanttBar(
  data: GanttSeriesData,
  cursorX: number,
  cursorY: number,
  xPerPixel: number,
  yPerPixel: number,
  radius: number,
  theme: PlotTheme,
  style: SeriesStyle | undefined,
  distanceOut: { value: number }
): number {
  let best = -1;
  let bestDistance = Infinity;
  // How far from its row a bar can be hovered, to skip the rest cheaply,
  // since this runs over every bar on every move of the cursor
  const rowReach =
    Math.max(
      getGanttHalfBarHeight(theme, style),
      (GANTT_MIN_BAR_HEIGHT * yPerPixel) / 2
    ) +
    radius * yPerPixel;
  for (let i = 0; i < data.length; i += 1) {
    // Written so a missing row, NaN, is skipped too
    if (Math.abs(data.y[i] - cursorY) <= rowReach) {
      const rect = getGanttBarRect(
        data.x[i],
        data.xEnd[i],
        data.y[i],
        theme,
        xPerPixel,
        yPerPixel,
        style
      );
      if (rect != null) {
        const dx =
          Math.max(rect.xMin - cursorX, 0, cursorX - rect.xMax) / xPerPixel;
        const dy =
          Math.max(rect.yMin - cursorY, 0, cursorY - rect.yMax) / yPerPixel;
        if (dx <= radius && dy <= radius) {
          const distance = dx * dx + dy * dy;
          if (distance <= bestDistance) {
            best = i;
            bestDistance = distance;
          }
        }
      }
    }
  }
  // eslint-disable-next-line no-param-reassign
  distanceOut.value = bestDistance;
  return best;
}

function getPointColor(
  theme: PlotTheme,
  data: SeriesData,
  index: number,
  seriesIndex: number,
  color: string | undefined
): string {
  if (isOhlcSeriesData(data)) {
    return isOhlcBarIncreasing(data.open[index], data.y[index])
      ? theme.ohlcIncreasingColor
      : theme.ohlcDecreasingColor;
  }
  return getSeriesColor(theme, seriesIndex, color);
}

/**
 * Finds what the cursor is over. Line and bar series snap to the cursor's x,
 * so every one is reported wherever the cursor is along it. Scatter series
 * are only reported when the cursor is over one of their points, gantt
 * series when it is over, or within `hoverDistance` of, one of their bars,
 * and choropleth series when it is inside one of their regions.
 */
export function findHover({
  shape,
  viewport,
  seriesViewports,
  area,
  cursor,
  theme,
  getSeriesData,
}: HoverHitTestInput): PlotHover | undefined {
  const xSpan = viewport.xMax - viewport.xMin;
  const ySpan = viewport.yMax - viewport.yMin;
  if (
    !(xSpan > 0) ||
    !(ySpan > 0) ||
    !(area.width > 0) ||
    !(area.height > 0) ||
    cursor.x < 0 ||
    cursor.y < 0 ||
    cursor.x > area.width ||
    cursor.y > area.height
  ) {
    return undefined;
  }
  // The cursor in the units of a viewport
  const locate = (bounds: Bounds) => {
    const xPerPixel = (bounds.xMax - bounds.xMin) / area.width;
    const yPerPixel = (bounds.yMax - bounds.yMin) / area.height;
    return {
      x: bounds.xMin + cursor.x * xPerPixel,
      y: bounds.yMax - cursor.y * yPerPixel,
      xPerPixel,
      yPerPixel,
    };
  };
  const primary = locate(viewport);
  const { x, y } = primary;

  const points: PlotHoverPoint[] = [];
  // Gantt bars of every series compete, so a bar in the next row of another
  // series is not listed with the one under the cursor
  const ganttDistance = { value: Infinity };
  const ganttDistances = new Map<PlotHoverPoint, number>();
  let nearestGantt = Infinity;
  for (let i = 0; i < shape.series.length; i += 1) {
    const descriptor = shape.series[i];
    const data =
      descriptor.hidden === true ? undefined : getSeriesData(descriptor.id);
    if (data != null && data.length > 0) {
      const seriesViewport = seriesViewports?.get(descriptor.id);
      const at = seriesViewport != null ? locate(seriesViewport) : primary;
      const { xPerPixel, yPerPixel } = at;
      let index: number;
      if (descriptor.type === 'choropleth') {
        index = isChoroplethSeriesData(data)
          ? findRegionAt(data.geometry, at.x, at.y, data.length)
          : -1;
      } else if (descriptor.type === 'gantt') {
        index = isGanttSeriesData(data)
          ? findGanttBar(
              data,
              at.x,
              at.y,
              xPerPixel,
              yPerPixel,
              theme.hoverDistance,
              theme,
              descriptor.style,
              ganttDistance
            )
          : -1;
      } else if (isSnappingSeriesType(descriptor.type)) {
        index = findLinePoint(
          data,
          at.x,
          at.y,
          theme.hoverDistance * xPerPixel
        );
      } else {
        index = findScatterPoint(
          data,
          at.x,
          at.y,
          xPerPixel,
          yPerPixel,
          (descriptor.style?.pointSize ?? theme.pointSize) / 2 +
            theme.hoverDistance
        );
      }
      if (index >= 0) {
        const point: PlotHoverPoint = {
          seriesId: descriptor.id,
          seriesIndex: i,
          name: descriptor.name,
          type: descriptor.type,
          color: getPointColor(theme, data, index, i, descriptor.style?.color),
          x: data.x[index],
          y: data.y[index],
        };
        if (descriptor.xAxis != null) {
          point.xAxis = descriptor.xAxis;
        }
        if (descriptor.yAxis != null) {
          point.yAxis = descriptor.yAxis;
        }
        if (descriptor.stacked === true && data.base != null) {
          point.value = data.y[index] - data.base[index];
        }
        if (isOhlcSeriesData(data)) {
          point.open = data.open[index];
          point.high = data.high[index];
          point.low = data.low[index];
        }
        if (isChoroplethSeriesData(data) && descriptor.type === 'choropleth') {
          const value = data.value[index];
          point.value = value;
          point.region = index;
          point.color = rgbaToCss(
            sampleColorScale(resolveColorScale(descriptor, data, theme), value)
          );
          const label = data.geometry.names?.[index];
          if (label != null) {
            point.label = label;
          }
          const count = data.geometry.counts?.[index] ?? 1;
          if (count > 1) {
            point.count = count;
          }
        }
        if (isGanttSeriesData(data) && descriptor.type === 'gantt') {
          const end = data.xEnd[index];
          point.xEnd = Number.isFinite(end) ? end : point.x;
          ganttDistances.set(point, ganttDistance.value);
          nearestGantt = Math.min(nearestGantt, ganttDistance.value);
        }
        points.push(point);
      }
    }
  }
  const nearest = points.filter(
    point => (ganttDistances.get(point) ?? nearestGantt) <= nearestGantt
  );
  return nearest.length > 0 ? { x, y, points: nearest } : undefined;
}

/** True if both hovers are over the same points, wherever the cursor is. */
export function hoverPointsEqual(
  a: PlotHover | undefined,
  b: PlotHover | undefined
): boolean {
  if (a == null || b == null) {
    return a === b;
  }
  return (
    a.points.length === b.points.length &&
    a.points.every((point, i) => {
      const other = b.points[i];
      return (
        point.seriesId === other.seriesId &&
        point.x === other.x &&
        point.xEnd === other.xEnd &&
        point.y === other.y &&
        point.color === other.color
      );
    })
  );
}
