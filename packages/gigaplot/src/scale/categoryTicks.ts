import type { AxisTickGenerator, AxisValueFormatter } from '../model/PlotTypes';
import { formatValue, niceStep } from './ticks';

/**
 * Names of the categories along an axis, such as the rows of a `gantt`
 * series, by index: an array, or a function for categories that are looked
 * up or still arriving. Indexes without a name are left unlabelled.
 */
export type CategoryLabels =
  ArrayLike<string> | ((index: number) => string | undefined);

export interface CategoryAxisOptions {
  /**
   * Places category `i` at `-i` rather than `i`, so the first is at the top
   * of a y axis and new ones are added below, as in a schedule.
   */
  reversed?: boolean;
}

function getLabel(labels: CategoryLabels, index: number): string | undefined {
  if (typeof labels === 'function') {
    return labels(index);
  }
  return index >= 0 && index < labels.length ? labels[index] : undefined;
}

/** The category at a position, or undefined between categories. */
function getIndex(position: number, reversed: boolean): number | undefined {
  if (!Number.isInteger(position)) {
    return undefined;
  }
  // Adding zero turns the -0 of reversing zero into 0
  return (reversed ? -position : position) + 0;
}

/**
 * Ticks for an axis of categories at whole positions, labelled with their
 * names. Every category is labelled while their labels fit, as many as the
 * axis' `maxCount`, and otherwise every second, fifth, tenth, and so on.
 */
export function createCategoryTicks(
  labels: CategoryLabels,
  { reversed = false }: CategoryAxisOptions = {}
): AxisTickGenerator {
  return (min, max, targetCount, maxCount = targetCount) => {
    if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) {
      return [];
    }
    const count = Math.max(1, targetCount, maxCount);
    const step = Math.max(1, niceStep((max - min) / count));
    const ticks = [];
    // Adding zero turns the -0 of rounding up from below zero into 0
    const first = Math.ceil(min / step) * step + 0;
    for (let value = first; value <= max; value += step) {
      const index = getIndex(value, reversed);
      const label = index != null ? getLabel(labels, index) : undefined;
      if (label != null) {
        ticks.push({ value, label });
      }
    }
    return ticks;
  };
}

/**
 * Formats a position on an axis of categories, such as the hovered row of a
 * `gantt` series, as the name of the category nearest it, or as a number
 * where there is none.
 */
export function createCategoryFormatter(
  labels: CategoryLabels,
  { reversed = false }: CategoryAxisOptions = {}
): AxisValueFormatter {
  return (value, resolution) => {
    const index = getIndex(Math.round(value), reversed);
    const label = index != null ? getLabel(labels, index) : undefined;
    return label ?? formatValue(value, resolution);
  };
}
