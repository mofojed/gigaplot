import {
  appendSeriesData,
  copySeriesData,
  createSeriesDataLike,
  trimSeriesData,
  type Bounds,
  type PlotSeriesType,
  type SeriesData,
  type SeriesDelta,
} from '../model/PlotTypes';
import { applyDeltaToSeriesData } from '../renderers/applyDeltaToSeriesData';

/** How series move to their new positions when their data changes. */
export interface PlotAnimationOptions {
  /** Milliseconds a point takes to reach its new position. Defaults to 300. */
  duration?: number;
  /**
   * Series with more points than this jump straight to their new data, since
   * every frame of an animation uploads the whole series. Defaults to 100,000.
   */
  maxPoints?: number;
}

export type ResolvedAnimationOptions = Required<PlotAnimationOptions>;

export const DEFAULT_ANIMATION_DURATION_MS = 300;

export const DEFAULT_ANIMATION_MAX_POINTS = 100_000;

/** `undefined` when animation is off, the default. */
export function resolveAnimationOptions(
  animation: boolean | PlotAnimationOptions | undefined
): ResolvedAnimationOptions | undefined {
  if (animation == null || animation === false) {
    return undefined;
  }
  const options = animation === true ? {} : animation;
  const duration = options.duration ?? DEFAULT_ANIMATION_DURATION_MS;
  if (!(duration > 0)) {
    return undefined;
  }
  return {
    duration,
    maxPoints: options.maxPoints ?? DEFAULT_ANIMATION_MAX_POINTS,
  };
}

/** Series types whose points move to their new positions when animating. */
export function isAnimatedSeriesType(type: PlotSeriesType): boolean {
  return type === 'scatter' || type === 'line';
}

/** Slow at both ends, so points ease out of the old positions and into the new. */
export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/**
 * A series moving from where it was drawn to its new data. Points are paired
 * by index, the same way deltas address them.
 */
export interface SeriesTransition {
  /** Where each point starts. Always as long as `to`. */
  from: SeriesData;
  /** The data the series ends on. Owned by the transition. */
  to: SeriesData;
}

/**
 * Makes `from` as long as `to`: points past the end of `to` are dropped, and
 * points `from` lacks start where they end, so they appear without moving.
 */
export function alignTransition({ from, to }: SeriesTransition): SeriesData {
  if (from.length > to.length) {
    // eslint-disable-next-line no-param-reassign -- from is the transition's own
    from.length = to.length;
    return from;
  }
  if (from.length < to.length) {
    const tail = copySeriesData(to);
    trimSeriesData(tail, from.length);
    return appendSeriesData(from, tail);
  }
  return from;
}

/**
 * Starts a transition from `displayed`, the data drawn now, to `to`. Neither
 * is kept: the transition holds copies of its own.
 */
export function createTransition(
  displayed: SeriesData,
  to: SeriesData
): SeriesTransition {
  const transition = {
    from: copySeriesData(displayed),
    to: copySeriesData(to),
  };
  transition.from = alignTransition(transition);
  return transition;
}

/**
 * Applies a delta to the data a transition ends on, and keeps its start in
 * step: updated points start where they were, trimmed points go from both,
 * and appended points start where they end.
 */
export function applyDeltaToTransition(
  transition: SeriesTransition,
  delta: SeriesDelta
): void {
  if (delta.type === 'clear') {
    /* eslint-disable no-param-reassign -- the transition is updated in place */
    transition.to = createSeriesDataLike(transition.to);
    transition.from = createSeriesDataLike(transition.from);
    return;
  }
  if (delta.type === 'trimStart') {
    trimSeriesData(transition.from, delta.count);
  }
  // A replace hands over the source's own arrays, which later deltas would
  // otherwise write into
  transition.to =
    delta.type === 'replace'
      ? copySeriesData(delta.data)
      : applyDeltaToSeriesData(transition.to, delta);
  transition.from = alignTransition(transition);
  /* eslint-enable no-param-reassign */
}

/**
 * Writes the positions `progress` of the way through a transition into
 * `target`, which must have every column of `to` and room for its points. A
 * point missing either end jumps to its end.
 */
export function interpolateTransition(
  { from, to }: SeriesTransition,
  progress: number,
  target: SeriesData
): SeriesData {
  const t = easeInOutCubic(Math.min(Math.max(progress, 0), 1));
  const lerp = (a: number, b: number): number =>
    Number.isFinite(a) && Number.isFinite(b) ? a + (b - a) * t : b;
  const { length } = to;
  for (let i = 0; i < length; i += 1) {
    const isFromValid =
      Number.isFinite(from.x[i]) && Number.isFinite(from.y[i]);
    // Both coordinates together, so a gap does not slide along one axis
    target.x[i] = isFromValid ? lerp(from.x[i], to.x[i]) : to.x[i];
    target.y[i] = isFromValid ? lerp(from.y[i], to.y[i]) : to.y[i];
  }
  // eslint-disable-next-line no-param-reassign -- writes into the frame buffer
  target.length = length;
  return target;
}

/**
 * Points this close to the end of a transition are put on their new end,
 * since the start that keeps them in place grows without bound.
 */
const RETARGET_MIN_REMAINING = 1e-6;

/**
 * Sends a transition `progress` of the way through to new data, `to`, on the
 * same schedule. Each point's start is moved so the point is still where it
 * is drawn now, so nothing jumps, and it curves to its new end by the time
 * the transition was to end. Data the same as the transition's end leaves it
 * as it was.
 */
export function retargetTransition(
  transition: SeriesTransition,
  progress: number,
  to: SeriesData
): SeriesTransition {
  const clamped = Math.min(Math.max(progress, 0), 1);
  const eased = easeInOutCubic(clamped);
  const remaining = 1 - eased;
  const drawn = interpolateTransition(
    transition,
    clamped,
    copySeriesData(transition.to)
  );
  const next = copySeriesData(to);
  const from = copySeriesData(next);
  const count = Math.min(drawn.length, next.length);
  if (remaining > RETARGET_MIN_REMAINING) {
    for (let i = 0; i < count; i += 1) {
      const x = drawn.x[i];
      const y = drawn.y[i];
      if (
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Number.isFinite(next.x[i]) &&
        Number.isFinite(next.y[i])
      ) {
        from.x[i] = (x - eased * next.x[i]) / remaining;
        from.y[i] = (y - eased * next.y[i]) / remaining;
      }
    }
  }
  return { from, to: next };
}

/** Bounds `progress` of the way from `from` to `to`, eased like points. */
export function interpolateBounds(
  from: Bounds,
  to: Bounds,
  progress: number
): Bounds {
  const t = easeInOutCubic(Math.min(Math.max(progress, 0), 1));
  const lerp = (a: number, b: number): number =>
    Number.isFinite(a) && Number.isFinite(b) ? a + (b - a) * t : b;
  return {
    xMin: lerp(from.xMin, to.xMin),
    xMax: lerp(from.xMax, to.xMax),
    yMin: lerp(from.yMin, to.yMin),
    yMax: lerp(from.yMax, to.yMax),
  };
}
