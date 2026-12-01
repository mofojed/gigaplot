import type { SeriesDataRequest } from '../model/PlotDataSource';
import {
  GANTT_ROW_HALF_HEIGHT,
  copySeriesPoint,
  createGanttSeriesData,
  createOhlcSeriesData,
  createSeriesDataLike,
  ensureSeriesCapacity,
  isGanttSeriesData,
  isOhlcSeriesData,
  type SeriesData,
} from '../model/PlotTypes';

/**
 * Reduces a fully materialized series to the points needed for one request.
 *
 * This is the in-memory counterpart to a server side downsample. Sources that
 * push work to a backend implement {@link SeriesDataRequest} handling directly
 * and never need a `Downsampler`.
 */
export type Downsampler = (
  input: SeriesData,
  request: SeriesDataRequest
) => SeriesData;

const identity = (value: number): number => value;

/**
 * Where x values sit on screen for a request: their positions on its x
 * scale, so pixel columns are even on screen, such as in business time on an
 * axis without nights and weekends. The data itself stays in data units.
 */
function getXPlacement(request: SeriesDataRequest): {
  toX: (value: number) => number;
  min: number;
  max: number;
} {
  const toX = request.xScale?.toPlot ?? identity;
  return {
    toX,
    min: toX(request.viewport.xMin),
    max: toX(request.viewport.xMax),
  };
}

/** Returns the input unchanged. Useful for small series and for tests. */
export const identityDownsampler: Downsampler = input => input;

/**
 * Finds the index of the last point with `x` less than `value`, or -1.
 * Assumes `data` is sorted ascending by `x`.
 */
function findLastIndexBefore(data: SeriesData, value: number): number {
  let low = 0;
  let high = data.length - 1;
  let result = -1;
  while (low <= high) {
    const mid = (low + high) >> 1; // eslint-disable-line no-bitwise
    if (data.x[mid] < value) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

function copyPoints(
  input: SeriesData,
  indexes: number[],
  count: number
): SeriesData {
  const output = createSeriesDataLike(input, count);
  for (let i = 0; i < count; i += 1) {
    copySeriesPoint(input, indexes[i], output, i);
  }
  output.length = count;
  return output;
}

/**
 * Keeps the first, last, minimum, and maximum point of every pixel column.
 * Areas with a `base` also keep the points where it is lowest and highest, so
 * the bottom of the fill is as exact as the top.
 *
 * The rasterized result is pixel identical to drawing every point at the
 * requested resolution, so no visual fidelity is lost. Requires `input` to be
 * sorted ascending by `x`. Columns are even in the request's x scale, and
 * points with no position on it are dropped.
 */
export const minMaxDownsampler: Downsampler = (input, request) => {
  const { viewport, pixelSize } = request;
  const { base } = input;
  const columns = Math.max(1, Math.floor(pixelSize.width));
  const { toX, min: xMin, max: xMax } = getXPlacement(request);
  const xSpan = xMax - xMin;
  if (
    input.length <= columns * (base != null ? 6 : 4) ||
    !(xSpan > 0) ||
    !Number.isFinite(xSpan)
  ) {
    return input;
  }

  // Include one point outside each edge so lines still enter and exit the plot
  const startIndex = Math.max(0, findLastIndexBefore(input, viewport.xMin));
  const indexes: number[] = [];
  let count = 0;

  let bucket = -1;
  let bucketFirst = -1;
  let bucketLast = -1;
  let bucketMin = -1;
  let bucketMax = -1;
  let bucketBaseMin = -1;
  let bucketBaseMax = -1;

  const flush = (): void => {
    if (bucketFirst < 0) {
      return;
    }
    const ordered = (
      base != null
        ? [
            bucketFirst,
            bucketMin,
            bucketMax,
            bucketBaseMin,
            bucketBaseMax,
            bucketLast,
          ]
        : [bucketFirst, bucketMin, bucketMax, bucketLast]
    ).sort((a, b) => a - b);
    for (let i = 0; i < ordered.length; i += 1) {
      if (i === 0 || ordered[i] !== ordered[i - 1]) {
        indexes[count] = ordered[i];
        count += 1;
      }
    }
    bucketFirst = -1;
  };

  for (let i = startIndex; i < input.length; i += 1) {
    const x = input.x[i];
    const y = input.y[i];
    const position = toX(x);
    const column = Math.floor(((position - xMin) / xSpan) * columns);
    if (!Number.isFinite(column)) {
      // Nothing to place, such as zero on a log axis
    } else if (column !== bucket) {
      flush();
      bucket = column;
      bucketFirst = i;
      bucketMin = i;
      bucketMax = i;
      bucketBaseMin = i;
      bucketBaseMax = i;
    } else {
      if (y < input.y[bucketMin]) {
        bucketMin = i;
      }
      if (y > input.y[bucketMax]) {
        bucketMax = i;
      }
      if (base != null) {
        if (base[i] < base[bucketBaseMin]) {
          bucketBaseMin = i;
        }
        if (base[i] > base[bucketBaseMax]) {
          bucketBaseMax = i;
        }
      }
    }
    if (Number.isFinite(column)) {
      bucketLast = i;
    }
    if (x > viewport.xMax && column > columns) {
      break;
    }
  }
  flush();

  return copyPoints(input, indexes, count);
};

/**
 * Largest Triangle Three Buckets.
 *
 * Produces a fixed point budget that preserves the perceived shape of a line.
 * Unlike {@link minMaxDownsampler} it can clip narrow spikes, so prefer it only
 * when a hard point budget matters more than exactness. Areas are measured in
 * the request's x scale, so the shape kept is the one on screen.
 */
export const lttbDownsampler: Downsampler = (input, request) => {
  const threshold = Math.max(3, Math.floor(request.pixelSize.width));
  if (input.length <= threshold) {
    return input;
  }
  const { toX } = getXPlacement(request);
  const xAt = (index: number): number => toX(input.x[index]);

  const indexes: number[] = [0];
  let count = 1;
  const every = (input.length - 2) / (threshold - 2);
  let a = 0;

  for (let i = 0; i < threshold - 2; i += 1) {
    const avgRangeStart = Math.floor((i + 1) * every) + 1;
    const avgRangeEnd = Math.min(Math.floor((i + 2) * every) + 1, input.length);
    const avgRangeLength = avgRangeEnd - avgRangeStart;

    let avgX = 0;
    let avgY = 0;
    for (let j = avgRangeStart; j < avgRangeEnd; j += 1) {
      avgX += xAt(j);
      avgY += input.y[j];
    }
    avgX /= avgRangeLength;
    avgY /= avgRangeLength;

    const rangeStart = Math.floor(i * every) + 1;
    const rangeEnd = Math.floor((i + 1) * every) + 1;
    const pointAX = xAt(a);
    const pointAY = input.y[a];

    let maxArea = -1;
    let maxAreaIndex = rangeStart;
    for (let j = rangeStart; j < rangeEnd; j += 1) {
      const area = Math.abs(
        (pointAX - avgX) * (input.y[j] - pointAY) -
          (pointAX - xAt(j)) * (avgY - pointAY)
      );
      if (area > maxArea) {
        maxArea = area;
        maxAreaIndex = j;
      }
    }

    indexes[count] = maxAreaIndex;
    count += 1;
    a = maxAreaIndex;
  }

  indexes[count] = input.length - 1;
  count += 1;

  return copyPoints(input, indexes, count);
};

/**
 * Bars are aggregated until neighbours are between half this and this many
 * pixels apart, which leaves room to see each bar's open and close.
 */
export const OHLC_BAR_PIXELS = 8;

function floorPowerOfTwo(value: number): number {
  return 2 ** Math.floor(Math.log2(value));
}

/** The larger of two values, ignoring one that is not finite. */
function maxFinite(a: number, b: number): number {
  if (!Number.isFinite(a)) {
    return b;
  }
  return Number.isFinite(b) && b > a ? b : a;
}

function minFinite(a: number, b: number): number {
  if (!Number.isFinite(a)) {
    return b;
  }
  return Number.isFinite(b) && b < a ? b : a;
}

/**
 * Resamples `ohlc` and `candlestick` series into wider bars once there are
 * more than fit: each bin keeps its first open, highest high, lowest low, and
 * last close, at the x of its first bar. This is how prices are resampled to a
 * longer period, so nothing is lost but the detail inside a bar.
 *
 * Bins are anchored at zero and their width is a power of two, so panning
 * never moves a bar and zooming only regroups them at each doubling. Bins are
 * measured in the request's x scale, so on an axis without nights and
 * weekends a bar covers a span of business time. Requires `input` to be
 * sorted ascending by `x`. Series without open, high, and low are returned
 * unchanged.
 */
export const ohlcDownsampler: Downsampler = (input, request) => {
  const { viewport, pixelSize } = request;
  const { toX, min: xMin, max: xMax } = getXPlacement(request);
  const xSpan = xMax - xMin;
  if (
    !isOhlcSeriesData(input) ||
    !(xSpan > 0) ||
    !Number.isFinite(xSpan) ||
    !(pixelSize.width > 0)
  ) {
    return input;
  }
  const bin = floorPowerOfTwo((xSpan / pixelSize.width) * OHLC_BAR_PIXELS);
  // One bin past each edge, so bars cut by the edge are still drawn
  const firstBin = Math.floor(xMin / bin) - 1;
  const lastBin = Math.floor(xMax / bin) + 1;
  // Bins are in positions, so search for the value of the first one's start
  const firstValue =
    request.xScale == null
      ? firstBin * bin
      : request.xScale.fromPlot(firstBin * bin);
  const startIndex = Number.isFinite(firstValue)
    ? findLastIndexBefore(input, firstValue) + 1
    : 0;

  const output = createOhlcSeriesData(
    Math.min(input.length - startIndex, lastBin - firstBin + 1)
  );
  let bucket = Number.NaN;
  let count = 0;
  for (let i = startIndex; i < input.length; i += 1) {
    const x = input.x[i];
    const column = Math.floor(toX(x) / bin);
    if (column > lastBin) {
      break;
    }
    if (Number.isFinite(column)) {
      if (column !== bucket) {
        ensureSeriesCapacity(output, count + 1);
        bucket = column;
        output.x[count] = x;
        output.open[count] = input.open[i];
        output.high[count] = input.high[i];
        output.low[count] = input.low[i];
        output.y[count] = input.y[i];
        count += 1;
      } else {
        const last = count - 1;
        output.high[last] = maxFinite(output.high[last], input.high[i]);
        output.low[last] = minFinite(output.low[last], input.low[i]);
        // A bin closes with its last close, skipping any missing at the end
        if (Number.isFinite(input.y[i])) {
          output.y[last] = input.y[i];
        }
      }
    }
  }
  output.length = count;
  // Nothing merged or cut, so the caller can tell the data is complete
  return count === input.length ? input : output;
};

/**
 * A `gantt` series with no more than one bar per this many pixels of the plot
 * area, and no more than {@link GANTT_MAX_WHOLE_BARS}, is returned whole, so
 * panning and zooming it needs no new request and a ticking source can apply
 * its deltas directly.
 */
export const GANTT_PIXELS_PER_BAR = 16;

/**
 * The most bars a `gantt` series can have to be returned whole, whatever the
 * size of the plot. Drawing, labelling, and hovering scan every bar the plot
 * holds each frame, so this bounds that cost; a series covering far more than
 * is in view is cheaper downsampled to the bars in view on each request.
 */
export const GANTT_MAX_WHOLE_BARS = 10_000;

/**
 * Bars in a row whose gap is less than this many pixels are drawn as one,
 * since the gap would barely show.
 */
const GANTT_MERGE_GAP_PIXELS = 0.5;

/**
 * Reduces `gantt` series to what can be seen: bars outside the viewport are
 * dropped, and in each pixel row, bars that overlap, touch, or start in the
 * same pixel column are merged into one bar over their union. Every pixel a
 * bar covers stays covered and no gap wider than half a pixel closes, so the
 * result draws like every bar would.
 *
 * Bars are grouped by the pixel row their row falls in, so when rows are
 * less than a pixel apart, neighbouring rows merge too, and each merged bar
 * keeps the row of its first bar. Rows are expected a whole number apart, as
 * a renderer draws them. The input need not be sorted. Bars are binned in the
 * request's scales. Series without `xEnd`, or with few enough bars, see
 * {@link GANTT_PIXELS_PER_BAR} and {@link GANTT_MAX_WHOLE_BARS}, are returned
 * unchanged.
 */
export const ganttDownsampler: Downsampler = (input, request) => {
  const { viewport, pixelSize } = request;
  const columns = Math.max(1, Math.floor(pixelSize.width));
  const rows = Math.max(1, Math.floor(pixelSize.height));
  if (
    !isGanttSeriesData(input) ||
    (input.length <= GANTT_MAX_WHOLE_BARS &&
      input.length * GANTT_PIXELS_PER_BAR <= columns * rows)
  ) {
    return input;
  }
  const { toX, min: xMin, max: xMax } = getXPlacement(request);
  const isXLinear = request.xScale == null;
  const toY = request.yScale?.toPlot ?? identity;
  const yMin = toY(viewport.yMin);
  const yMax = toY(viewport.yMax);
  const xPerPixel = (xMax - xMin) / columns;
  const yPerPixel = (yMax - yMin) / rows;
  if (
    !(xPerPixel > 0) ||
    !(yPerPixel > 0) ||
    !Number.isFinite(xPerPixel) ||
    !Number.isFinite(yPerPixel)
  ) {
    return input;
  }

  // Bars half a row past the top or bottom still reach into view, so each
  // edge has a bucket of its own for them. Rows are a whole number apart, so
  // at most one row is in each.
  const bucketCount = rows + 2;
  const { x: starts, xEnd: ends, y: rowValues, length } = input;
  const scratch = getGanttScratch(length);
  const { buckets, cells } = scratch;
  const counts = new Int32Array(bucketCount + 1);
  const yLow = yMin - GANTT_ROW_HALF_HEIGHT;
  const yHigh = yMax + GANTT_ROW_HALF_HEIGHT;
  // Each bar's pixel row, and the pixel column it starts in, read in order.
  // Rows are tested first: zoomed in on a long schedule, nearly every bar is
  // in a row out of view, and needs nothing more.
  for (let i = 0; i < length; i += 1) {
    buckets[i] = -1;
    const row = toY(rowValues[i]);
    if (row >= yLow && row <= yHigh) {
      const start = starts[i];
      const end = Number.isFinite(ends[i]) ? ends[i] : start;
      const low = isXLinear ? Math.min(start, end) : toX(Math.min(start, end));
      const high = isXLinear ? Math.max(start, end) : toX(Math.max(start, end));
      if (high >= xMin && low <= xMax) {
        const bucket =
          Math.min(rows, Math.max(-1, Math.floor((row - yMin) / yPerPixel))) +
          1;
        buckets[i] = bucket;
        counts[bucket + 1] += 1;
        // Bars starting left of the view all reach into it, so they share
        // the first column and merge
        cells[i] = Math.min(
          columns,
          Math.max(0, Math.floor((low - xMin) / xPerPixel))
        );
      }
    }
  }
  for (let b = 0; b < bucketCount; b += 1) {
    counts[b + 1] += counts[b];
  }
  // Counting sort by pixel row, copying what the merge needs, so it reads
  // each row's bars in order rather than jumping around the input
  const { sortedCells, sortedLows, sortedHighs, sortedRows } = scratch;
  const cursor = counts.slice(0, bucketCount);
  for (let i = 0; i < length; i += 1) {
    const bucket = buckets[i];
    if (bucket >= 0) {
      const k = cursor[bucket];
      cursor[bucket] = k + 1;
      const start = starts[i];
      const end = Number.isFinite(ends[i]) ? ends[i] : start;
      sortedCells[k] = cells[i];
      sortedLows[k] = Math.min(start, end);
      sortedHighs[k] = Math.max(start, end);
      sortedRows[k] = rowValues[i];
    }
  }

  // Per pixel column of the row: the earliest start, latest end, and the
  // first bar's row, in data units
  const cellStart = new Float64Array(columns + 1);
  const cellEnd = new Float64Array(columns + 1);
  const cellRow = new Float64Array(columns + 1);
  const cellUsed = new Uint8Array(columns + 1);
  const touched = new Int32Array(columns + 1);
  const output = createGanttSeriesData(Math.min(counts[bucketCount], 1024));
  let count = 0;
  const emit = (start: number, end: number, row: number): void => {
    ensureSeriesCapacity(output, count + 1);
    output.x[count] = start;
    output.xEnd[count] = end;
    output.y[count] = row;
    count += 1;
  };
  const mergeGap = GANTT_MERGE_GAP_PIXELS * xPerPixel;

  for (let b = 0; b < bucketCount; b += 1) {
    let touchedCount = 0;
    for (let k = counts[b]; k < counts[b + 1]; k += 1) {
      const cell = sortedCells[k];
      const low = sortedLows[k];
      const high = sortedHighs[k];
      if (cellUsed[cell] === 0) {
        cellUsed[cell] = 1;
        cellStart[cell] = low;
        cellEnd[cell] = high;
        cellRow[cell] = sortedRows[k];
        touched[touchedCount] = cell;
        touchedCount += 1;
      } else {
        if (low < cellStart[cell]) {
          cellStart[cell] = low;
        }
        if (high > cellEnd[cell]) {
          cellEnd[cell] = high;
        }
      }
    }
    if (touchedCount > 0) {
      const used = touched.subarray(0, touchedCount).sort();
      let runStart = cellStart[used[0]];
      let runEnd = cellEnd[used[0]];
      let runRow = cellRow[used[0]];
      cellUsed[used[0]] = 0;
      for (let c = 1; c < touchedCount; c += 1) {
        const cell = used[c];
        cellUsed[cell] = 0;
        if (toX(cellStart[cell]) - toX(runEnd) < mergeGap) {
          if (cellEnd[cell] > runEnd) {
            runEnd = cellEnd[cell];
          }
        } else {
          emit(runStart, runEnd, runRow);
          runStart = cellStart[cell];
          runEnd = cellEnd[cell];
          runRow = cellRow[cell];
        }
      }
      emit(runStart, runEnd, runRow);
    }
  }
  output.length = count;
  // Nothing dropped or merged, so the caller can tell the data is complete
  return count === length ? input : output;
};

/** Working arrays of {@link ganttDownsampler}, kept between calls. */
interface GanttScratch {
  buckets: Int32Array;
  cells: Int32Array;
  sortedCells: Int32Array;
  sortedLows: Float64Array;
  sortedHighs: Float64Array;
  sortedRows: Float64Array;
}

let ganttScratch: GanttScratch | undefined;

/**
 * Scratch arrays for at least `length` bars. Reused, since a ticking plot
 * downsamples a series of millions of bars every frame, and allocating these
 * each time would churn the garbage collector. Downsampling is synchronous,
 * so no two calls share them at once.
 */
function getGanttScratch(length: number): GanttScratch {
  if (ganttScratch == null || ganttScratch.buckets.length < length) {
    const capacity = Math.max(length, (ganttScratch?.buckets.length ?? 0) * 2);
    ganttScratch = {
      buckets: new Int32Array(capacity),
      cells: new Int32Array(capacity),
      sortedCells: new Int32Array(capacity),
      sortedLows: new Float64Array(capacity),
      sortedHighs: new Float64Array(capacity),
      sortedRows: new Float64Array(capacity),
    };
  }
  return ganttScratch;
}
