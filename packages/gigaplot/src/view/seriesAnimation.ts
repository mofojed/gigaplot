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

/**
 * Series types whose points move to their new positions when animating.
 * Pies and Sankey diagrams move too, but by name, in their own views.
 */
export function isAnimatedSeriesType(type: PlotSeriesType): boolean {
  return type !== 'pie' && type !== 'sankey';
}

/** The numeric columns a point's position, size, or color comes from. */
const MOVING_COLUMNS = [
  'x',
  'y',
  'z',
  'xEnd',
  'open',
  'high',
  'low',
  'base',
  'value',
] as const;

/**
 * True if points of `from` can move to those of `to`: they have the same
 * columns, and the same regions, if any, since a choropleth's regions only
 * change color.
 */
export function isTransitionable(from: SeriesData, to: SeriesData): boolean {
  return (
    from.geometry === to.geometry &&
    from.labels == null &&
    to.labels == null &&
    MOVING_COLUMNS.every(
      column => (from[column] == null) === (to[column] == null)
    )
  );
}

/** Slow at both ends, so points ease out of the old positions and into the new. */
export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/**
 * Fast at the start and slow at the end, for an animation that interrupts
 * another: what is moving carries on at speed rather than stopping to start
 * again, which under data that changes faster than it moves would leave it
 * ever further behind.
 */
export function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

/** Maps how far an animation is through its time to how far it has moved. */
export type Easing = (t: number) => number;

/**
 * A series moving from where it was drawn to its new data. Points are paired
 * by index, the same way deltas address them.
 */
export interface SeriesTransition {
  /** Where each point starts. Always as long as `to`. */
  from: SeriesData;
  /** The data the series ends on. Owned by the transition. */
  to: SeriesData;
  /** Defaults to {@link easeInOutCubic}. */
  ease?: Easing;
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
  { from, to, ease = easeInOutCubic }: SeriesTransition,
  progress: number,
  target: SeriesData
): SeriesData {
  const t = ease(Math.min(Math.max(progress, 0), 1));
  const { length } = to;
  MOVING_COLUMNS.forEach(column => {
    const start = from[column];
    const end = to[column];
    const out = target[column];
    if (end == null || out == null) {
      return;
    }
    for (let i = 0; i < length; i += 1) {
      const a = start?.[i] ?? Number.NaN;
      const b = end[i];
      // A point that starts in a gap jumps whole, so it does not slide
      // along one axis
      out[i] =
        Number.isFinite(from.x[i]) &&
        Number.isFinite(from.y[i]) &&
        Number.isFinite(a) &&
        Number.isFinite(b)
          ? a + (b - a) * t
          : b;
    }
  });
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
  const { ease = easeInOutCubic } = transition;
  const eased = ease(clamped);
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
    MOVING_COLUMNS.forEach(column => {
      const now = drawn[column];
      const end = next[column];
      const start = from[column];
      if (now == null || end == null || start == null) {
        return;
      }
      for (let i = 0; i < count; i += 1) {
        // Points in a gap stay at their end, as interpolateTransition jumps
        // them
        if (
          Number.isFinite(drawn.x[i]) &&
          Number.isFinite(drawn.y[i]) &&
          Number.isFinite(now[i]) &&
          Number.isFinite(end[i])
        ) {
          start[i] = (now[i] - eased * end[i]) / remaining;
        }
      }
    });
  }
  return { from, to: next, ease };
}

/** Bounds `progress` of the way from `from` to `to`, eased like points. */
export function interpolateBounds(
  from: Bounds,
  to: Bounds,
  progress: number,
  ease: Easing = easeInOutCubic
): Bounds {
  const t = ease(Math.min(Math.max(progress, 0), 1));
  const lerp = (a: number, b: number): number =>
    Number.isFinite(a) && Number.isFinite(b) ? a + (b - a) * t : b;
  return {
    xMin: lerp(from.xMin, to.xMin),
    xMax: lerp(from.xMax, to.xMax),
    yMin: lerp(from.yMin, to.yMin),
    yMax: lerp(from.yMax, to.yMax),
  };
}

/** A series moving to new data, frame by frame. */
interface SeriesAnimation extends SeriesTransition {
  /** `performance.now()` when the points left `from`. */
  start: number;
  /** Reused for every frame, since renderers copy what they are given. */
  frame: SeriesData;
}

/**
 * Moves series to new data, handing each frame's positions to
 * `setSeriesData`, such as a renderer's. Views own one, tell it when data
 * changes, and call `update` on every frame they draw.
 */
export class SeriesAnimator {
  /** `undefined` while animation is off. */
  options: ResolvedAnimationOptions | undefined;

  private animations = new Map<string, SeriesAnimation>();

  private setSeriesData: (id: string, data: SeriesData) => void;

  constructor(
    setSeriesData: (id: string, data: SeriesData) => void,
    options?: ResolvedAnimationOptions
  ) {
    this.setSeriesData = setSeriesData;
    this.options = options;
  }

  /** True while any series is moving. */
  get isAnimating(): boolean {
    return this.animations.size > 0;
  }

  isMoving(id: string): boolean {
    return this.animations.has(id);
  }

  /** The data a moving series is going to, or `undefined` if it is still. */
  getTarget(id: string): SeriesData | undefined {
    return this.animations.get(id)?.to;
  }

  /** True if a series moves from `displayed` to `to` rather than jumping. */
  canMove(displayed: SeriesData | undefined, to: SeriesData): boolean {
    return (
      this.options != null &&
      displayed != null &&
      displayed.length > 0 &&
      to.length <= this.options.maxPoints &&
      isTransitionable(displayed, to)
    );
  }

  private getProgress(animation: SeriesAnimation, now: number): number {
    return (now - animation.start) / (this.options?.duration ?? 1);
  }

  /**
   * Starts moving a series along `transition`, handing over its first frame.
   * A series already moving carries on at speed, unless the transition says
   * how to ease.
   */
  start(id: string, transition: SeriesTransition, start: number): void {
    const animation: SeriesAnimation = {
      ...transition,
      ease:
        transition.ease ??
        (this.animations.has(id) ? easeOutCubic : easeInOutCubic),
      start,
      frame: copySeriesData(transition.to),
    };
    this.animations.set(id, animation);
    this.setSeriesData(
      id,
      interpolateTransition(
        animation,
        this.getProgress(animation, performance.now()),
        animation.frame
      )
    );
  }

  /** Moves a series from `displayed`, where it is drawn now, to `to`. */
  move(id: string, displayed: SeriesData, to: SeriesData): void {
    this.start(id, createTransition(displayed, to), performance.now());
  }

  /**
   * Sends a moving series on to `to` instead, from where it is drawn now, to
   * arrive when it was going to. Returns false if it is not moving.
   */
  retarget(id: string, to: SeriesData): boolean {
    const running = this.animations.get(id);
    if (running == null || !isTransitionable(running.to, to)) {
      return false;
    }
    this.start(
      id,
      retargetTransition(
        running,
        this.getProgress(running, performance.now()),
        to
      ),
      running.start
    );
    return true;
  }

  /**
   * Hands over each moving series' positions for `now`, and its final data
   * once it arrives. Series not in `ids` are dropped. Returns true while any
   * is still moving.
   */
  update(now: number, ids?: ReadonlySet<string>): boolean {
    this.animations.forEach((animation, id) => {
      const progress = this.getProgress(animation, now);
      if (ids != null && !ids.has(id)) {
        this.animations.delete(id);
      } else if (progress >= 1) {
        this.animations.delete(id);
        this.setSeriesData(id, animation.to);
      } else {
        this.setSeriesData(
          id,
          interpolateTransition(animation, progress, animation.frame)
        );
      }
    });
    return this.isAnimating;
  }

  /**
   * Jumps a moving series to its final data, such as before applying deltas
   * that index into it. Returns true if it was moving.
   */
  settle(id: string): boolean {
    const running = this.animations.get(id);
    if (running == null) {
      return false;
    }
    this.animations.delete(id);
    this.setSeriesData(id, running.to);
    return true;
  }

  /** Jumps every moving series to its final data. Returns true if any moved. */
  settleAll(): boolean {
    const ids = Array.from(this.animations.keys());
    ids.forEach(id => this.settle(id));
    return ids.length > 0;
  }

  /** Forgets a series' animation without handing over any more data. */
  stop(id: string): void {
    this.animations.delete(id);
  }

  stopAll(): void {
    this.animations.clear();
  }

  /**
   * Applies deltas to series a view holds in full. A series moves when its
   * points change, or keeps moving when it already is, from where it is
   * drawn; deltas for the rest, such as appends alone, go to `applyDeltas`.
   * `resampled` deltas only redirect series already moving.
   */
  applyDeltas(
    deltas: readonly SeriesDelta[],
    {
      getDisplayed,
      canAnimate,
      applyDeltas,
      resampled = false,
    }: {
      /** The data a series is drawn with now. */
      getDisplayed: (id: string) => SeriesData | undefined;
      /** True if a series may move rather than jump. */
      canAnimate: (id: string) => boolean;
      /** Applies deltas for series that do not move, such as a renderer's. */
      applyDeltas: (deltas: SeriesDelta[]) => void;
      resampled?: boolean;
    }
  ): void {
    // Appending and trimming move nothing, so a series only animates when
    // points change, or when it is already on its way somewhere
    const changed = new Set(
      deltas
        .filter(({ type }) => type === 'update' || type === 'replace')
        .map(({ seriesId }) => seriesId)
    );
    const direct: SeriesDelta[] = [];
    // Every delta for a series in this batch moves it, or none do
    const transitions = new Map<string, SeriesTransition | null>();
    deltas.forEach(delta => {
      const id = delta.seriesId;
      let transition = transitions.get(id);
      if (transition === undefined) {
        const isEligible =
          this.options != null &&
          (resampled
            ? this.isMoving(id)
            : changed.has(id) || this.isMoving(id)) &&
          canAnimate(id);
        const displayed = isEligible ? getDisplayed(id) : undefined;
        transition =
          displayed != null && displayed.length > 0
            ? createTransition(displayed, this.getTarget(id) ?? displayed)
            : null;
        transitions.set(id, transition);
      }
      if (transition != null) {
        applyDeltaToTransition(transition, delta);
      } else {
        direct.push(delta);
      }
    });
    if (direct.length > 0) {
      // A moving series is drawn partway there, which deltas index past
      direct.forEach(({ seriesId }) => this.settle(seriesId));
      applyDeltas(direct);
    }
    const now = performance.now();
    transitions.forEach((transition, id) => {
      if (transition == null) {
        return;
      }
      if (!this.canMove(transition.from, transition.to)) {
        this.stop(id);
        this.setSeriesData(id, transition.to);
      } else if (!resampled || !this.retarget(id, transition.to)) {
        this.start(id, transition, now);
      }
    });
  }

  /** Milliseconds until every series has arrived. */
  getRemainingMs(now: number): number {
    const duration = this.options?.duration ?? 0;
    let remaining = 0;
    this.animations.forEach(({ start }) => {
      remaining = Math.max(remaining, start + duration - now);
    });
    return remaining;
  }
}
