import type { SeriesData } from '../model/PlotTypes';
import { formatValue } from '../scale/ticks';

/** Which way slices follow each other around a pie. */
export type PieDirection = 'clockwise' | 'counterclockwise';

/** A part of the text drawn on each slice: its label, value, or percent. */
export type PieTextPart = 'label' | 'value' | 'percent';

export interface PieLayoutOptions {
  /** Orders slices from largest to smallest. Defaults to true. */
  sort?: boolean;
  /** Defaults to `clockwise`. */
  direction?: PieDirection;
  /**
   * Degrees clockwise from 12 o'clock that the first slice starts at.
   * Defaults to 0.
   */
  rotation?: number;
  /** Labels left out, as if they had no rows, such as those hidden in the legend. */
  hidden?: ReadonlySet<string>;
}

/** A slice of a pie, as laid out. */
export interface PieSliceLayout {
  label: string;
  /** The total of the rows with this label. */
  value: number;
  /** The slice's share of the pie, from 0 to 1. */
  fraction: number;
  /**
   * Where the slice starts and ends, in radians as a canvas measures them:
   * 0 at 3 o'clock and increasing clockwise. `startAngle` is always the
   * lesser, whichever way slices go.
   */
  startAngle: number;
  endAngle: number;
}

export interface PieLayout {
  slices: PieSliceLayout[];
  /** The sum of every slice's value. */
  total: number;
}

/** Where a pie is drawn, in pixels. */
export interface PieGeometry {
  centerX: number;
  centerY: number;
  radius: number;
  /** Radius of the hole in the middle, 0 for a full pie. */
  innerRadius: number;
}

const FULL_TURN = Math.PI * 2;

/** Angle of 12 o'clock, as a canvas measures angles. */
const TWELVE_O_CLOCK = -Math.PI / 2;

/**
 * Text on a pie without a hole sits this far out from the center, as a
 * fraction of the radius, where slices are wider than at the middle.
 */
const FULL_PIE_TEXT_RADIUS = 0.6;

/**
 * Lays out the slices of a `pie` series. Rows sharing a label are one slice
 * of their total. Only positive values are drawn, as in plotly: a pie of
 * negative shares has no meaning.
 */
export function layoutPie(
  data: SeriesData | undefined,
  {
    sort = true,
    direction = 'clockwise',
    rotation = 0,
    hidden,
  }: PieLayoutOptions = {}
): PieLayout {
  const totals = new Map<string, number>();
  const labels = data?.labels;
  if (data != null && labels != null) {
    for (let i = 0; i < data.length; i += 1) {
      const value = data.y[i];
      if (value > 0 && Number.isFinite(value)) {
        const label = labels[i] ?? '';
        if (hidden == null || !hidden.has(label)) {
          totals.set(label, (totals.get(label) ?? 0) + value);
        }
      }
    }
  }
  let total = 0;
  const entries = Array.from(totals, ([label, value]) => {
    total += value;
    return { label, value };
  });
  if (sort) {
    // Array.prototype.sort is stable, so equal slices keep their order
    entries.sort((a, b) => b.value - a.value);
  }
  const sign = direction === 'counterclockwise' ? -1 : 1;
  let angle =
    TWELVE_O_CLOCK +
    (Number.isFinite(rotation) ? rotation : 0) * (Math.PI / 180);
  const slices = entries.map(({ label, value }) => {
    const fraction = total > 0 ? value / total : 0;
    const next = angle + sign * fraction * FULL_TURN;
    const slice: PieSliceLayout = {
      label,
      value,
      fraction,
      startAngle: Math.min(angle, next),
      endAngle: Math.max(angle, next),
    };
    angle = next;
    return slice;
  });
  return { slices, total };
}

/**
 * The largest pie that fits a box, less `padding` on every side, with a
 * hole of `hole` times its radius.
 */
export function getPieGeometry(
  box: { left: number; top: number; width: number; height: number },
  padding: number,
  hole = 0
): PieGeometry {
  const radius = Math.max(0, Math.min(box.width, box.height) / 2 - padding);
  return {
    centerX: box.left + box.width / 2,
    centerY: box.top + box.height / 2,
    radius,
    innerRadius: radius * Math.min(Math.max(0, hole), 1),
  };
}

/** True if the angle `theta` falls in a slice, in whatever turn it is given. */
function isInSliceAngle(slice: PieSliceLayout, theta: number): boolean {
  const span = slice.endAngle - slice.startAngle;
  if (span >= FULL_TURN) {
    return true;
  }
  const offset =
    (((theta - slice.startAngle) % FULL_TURN) + FULL_TURN) % FULL_TURN;
  return offset <= span;
}

/** True if a point lies in a slice drawn at `geometry`. */
export function isInSlice(
  slice: PieSliceLayout,
  geometry: PieGeometry,
  x: number,
  y: number
): boolean {
  const dx = x - geometry.centerX;
  const dy = y - geometry.centerY;
  const distance = Math.hypot(dx, dy);
  if (distance > geometry.radius || distance < geometry.innerRadius) {
    return false;
  }
  return isInSliceAngle(slice, Math.atan2(dy, dx));
}

/** The index of the slice under a point, or -1 if there is none. */
export function findPieSlice(
  slices: readonly PieSliceLayout[],
  geometry: PieGeometry,
  x: number,
  y: number
): number {
  for (let i = 0; i < slices.length; i += 1) {
    if (slices[i].fraction > 0 && isInSlice(slices[i], geometry, x, y)) {
      return i;
    }
  }
  return -1;
}

/** Where the text of a slice is centered. */
export function getSliceTextPosition(
  slice: PieSliceLayout,
  geometry: PieGeometry
): { x: number; y: number } {
  const middle = (slice.startAngle + slice.endAngle) / 2;
  const distance =
    slice.fraction >= 1 && geometry.innerRadius === 0
      ? 0
      : geometry.innerRadius > 0
        ? (geometry.innerRadius + geometry.radius) / 2
        : geometry.radius * FULL_PIE_TEXT_RADIUS;
  return {
    x: geometry.centerX + Math.cos(middle) * distance,
    y: geometry.centerY + Math.sin(middle) * distance,
  };
}

/**
 * True if a box `width` by `height`, centered at `x` and `y`, lies inside a
 * slice, so text in it does not spill onto its neighbours. Tests the box's
 * corners and the middles of its edges, which is close enough for text.
 */
export function fitsInSlice(
  slice: PieSliceLayout,
  geometry: PieGeometry,
  x: number,
  y: number,
  width: number,
  height: number
): boolean {
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  for (let i = -1; i <= 1; i += 1) {
    for (let j = -1; j <= 1; j += 1) {
      if (
        (i !== 0 || j !== 0) &&
        !isInSlice(slice, geometry, x + i * halfWidth, y + j * halfHeight)
      ) {
        return false;
      }
    }
  }
  return true;
}

/** A slice's share as a percent, to three significant figures, as plotly shows it. */
export function formatPiePercent(fraction: number): string {
  return `${Number((fraction * 100).toPrecision(3))}%`;
}

/**
 * A slice's value, whole numbers as they are and others to about four
 * significant figures of the pie's total, which is as much as a slice
 * shows.
 */
export function formatPieValue(value: number, total: number): string {
  if (Number.isInteger(value)) {
    return `${value}`;
  }
  const resolution =
    total > 0 ? 10 ** (Math.floor(Math.log10(total)) - 3) : Number.NaN;
  return formatValue(value, resolution);
}

/**
 * A pie `t` of the way from `from` to `to`, from 0 to 1, matching slices by
 * label. Each slice's share and place move between the two, and slices are
 * laid end to end in the order of their places, so the pie stays whole as
 * slices change order. A slice that is new grows from nothing where it ends
 * up, and one that is gone shrinks to nothing where it was, staying until
 * `t` reaches 1. Pass the options both were laid out with.
 */
export function tweenPieLayout(
  from: PieLayout,
  to: PieLayout,
  t: number,
  {
    direction = 'clockwise',
    rotation = 0,
  }: Pick<PieLayoutOptions, 'direction' | 'rotation'> = {}
): PieLayout {
  const lerp = (a: number, b: number): number => a + (b - a) * t;
  const sign = direction === 'counterclockwise' ? -1 : 1;
  const start =
    TWELVE_O_CLOCK +
    (Number.isFinite(rotation) ? rotation : 0) * (Math.PI / 180);
  // How far round from the start a slice's middle is, from 0 to 1
  const placeOf = (slice: PieSliceLayout): number => {
    const turns =
      ((((slice.startAngle + slice.endAngle) / 2 - start) * sign) % FULL_TURN) /
      FULL_TURN;
    return turns < 0 ? turns + 1 : turns;
  };
  const before = new Map(from.slices.map(slice => [slice.label, slice]));
  const after = new Map(to.slices.map(slice => [slice.label, slice]));
  const labels = [
    ...to.slices.map(slice => slice.label),
    ...from.slices.map(slice => slice.label).filter(label => !after.has(label)),
  ];
  const tweened = labels.map(label => {
    const a = before.get(label);
    const b = after.get(label);
    return {
      label,
      value: lerp(a?.value ?? 0, b?.value ?? 0),
      fraction: lerp(a?.fraction ?? 0, b?.fraction ?? 0),
      place:
        a != null && b != null
          ? lerp(placeOf(a), placeOf(b))
          : placeOf((a ?? b) as PieSliceLayout),
    };
  });
  // Array.prototype.sort is stable, so slices in one place keep their order
  tweened.sort((a, b) => a.place - b.place);
  let angle = start;
  const slices = tweened.map(({ label, value, fraction }) => {
    const next = angle + sign * fraction * FULL_TURN;
    const slice: PieSliceLayout = {
      label,
      value,
      fraction,
      startAngle: Math.min(angle, next),
      endAngle: Math.max(angle, next),
    };
    angle = next;
    return slice;
  });
  return { slices, total: lerp(from.total, to.total) };
}
