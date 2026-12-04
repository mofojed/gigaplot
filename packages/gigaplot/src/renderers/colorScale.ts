import type {
  PlotColorScale,
  PlotRange,
  SeriesData,
  SeriesDescriptor,
} from '../model/PlotTypes';
import { getValueRange } from '../model/PlotTypes';
import type { PlotTheme } from '../theme/PlotTheme';
import { parseColor, type Rgba } from '../theme/parseColor';
import { formatValue } from '../scale/ticks';
import { sampleFillStops, type ResolvedFillStop } from './areaFill';

/** A color scale in the terms renderers draw it in. */
export interface ResolvedColorScale {
  /** At least one, sorted by offset from 0, at `min`, to 1, at `max`. */
  stops: ResolvedFillStop[];
  min: number;
  max: number;
  /** Drawn for regions with no value. */
  missing: Rgba;
}

/** Color scales are resolved every frame, so parsed stops are kept. */
const resolvedStops = new WeakMap<PlotColorScale, ResolvedFillStop[]>();

function resolveStops(scale: PlotColorScale): ResolvedFillStop[] {
  let stops = resolvedStops.get(scale);
  if (stops == null) {
    const count = scale.length;
    stops = scale
      .map((stop, i) => {
        const evenly = count > 1 ? i / (count - 1) : 0;
        if (typeof stop === 'string') {
          return { offset: evenly, color: parseColor(stop) };
        }
        const [red, green, blue, alpha] = parseColor(stop.color ?? '#000');
        return {
          offset: stop.offset ?? evenly,
          color: [red, green, blue, alpha * (stop.opacity ?? 1)] as Rgba,
        };
      })
      .filter(stop => Number.isFinite(stop.offset))
      .sort((a, b) => a.offset - b.offset);
    if (stops.length === 0) {
      stops = [{ offset: 0, color: [0, 0, 0, 1] }];
    }
    resolvedStops.set(scale, stops);
  }
  return stops;
}

/**
 * The values a choropleth's color scale spans: its style's `valueRange`, or
 * else its descriptor's, or else the range of `data`'s values. A range with
 * no span is widened, so every value still gets a color.
 */
export function getChoroplethValueRange(
  descriptor: Pick<SeriesDescriptor, 'style' | 'valueRange'>,
  data: SeriesData | undefined
): PlotRange {
  const range = descriptor.style?.valueRange ??
    descriptor.valueRange ??
    getValueRange(data?.value, data?.length) ?? { min: 0, max: 1 };
  if (range.max > range.min) {
    return range;
  }
  const pad = Math.max(Math.abs(range.min), 1) * 0.5;
  return { min: range.min - pad, max: range.max + pad };
}

/** Values a color bar of about this many pixels tells apart. */
const VALUE_RESOLUTION_STEPS = 1000;

/**
 * Formats a choropleth's value with its `valueFormatter`, or as a number as
 * precise as a thousandth of its value range.
 */
export function formatRegionValue(
  descriptor: Pick<SeriesDescriptor, 'style' | 'valueRange' | 'valueFormatter'>,
  data: SeriesData | undefined,
  value: number
): string {
  const { min, max } = getChoroplethValueRange(descriptor, data);
  const resolution = (max - min) / VALUE_RESOLUTION_STEPS;
  return (descriptor.valueFormatter ?? formatValue)(value, resolution);
}

/**
 * Resolves a choropleth's color scale: its style's, or else the theme's,
 * over its value range.
 */
export function resolveColorScale(
  descriptor: Pick<SeriesDescriptor, 'style' | 'valueRange'>,
  data: SeriesData | undefined,
  theme: PlotTheme
): ResolvedColorScale {
  const scale = descriptor.style?.colorScale ?? theme.colorScale;
  const { min, max } = getChoroplethValueRange(descriptor, data);
  return {
    stops: resolveStops(scale.length > 0 ? scale : theme.colorScale),
    min,
    max,
    missing: parseColor(theme.regionMissingColor),
  };
}

/**
 * The color of `value`, not premultiplied: its place between the scale's
 * `min` and `max`, clamped, or the missing color if it is not finite.
 */
export function sampleColorScale(
  scale: ResolvedColorScale,
  value: number
): Rgba {
  if (!Number.isFinite(value)) {
    return scale.missing;
  }
  const offset = (value - scale.min) / (scale.max - scale.min);
  return sampleFillStops(scale.stops, Math.min(1, Math.max(0, offset)));
}
