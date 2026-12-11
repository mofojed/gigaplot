/**
 * A click on a legend entry. Unless prevented, a click shows or hides the
 * entry's series, and a double click isolates it, as plotly does.
 */
export interface PlotLegendClickEvent {
  /** The id of the series clicked, or for a pie, the slice label. */
  seriesId: string;
  /** The name the entry is listed under. */
  name: string;
  /** Ids of the series hidden before the click. */
  hiddenSeries: readonly string[];
  /** True once `preventDefault` has been called. */
  readonly defaultPrevented: boolean;
  /** Keeps the series as they are. Call it while handling the event. */
  preventDefault: () => void;
}

export function createLegendClickEvent(
  seriesId: string,
  name: string,
  hidden: ReadonlySet<string>
): PlotLegendClickEvent {
  let defaultPrevented = false;
  return {
    seriesId,
    name,
    hiddenSeries: Array.from(hidden),
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault: () => {
      defaultPrevented = true;
    },
  };
}

/** Hides a series if shown, or shows it if hidden. */
export function toggleHidden(
  hidden: ReadonlySet<string>,
  id: string
): Set<string> {
  const next = new Set(hidden);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}

/**
 * Shows a series alone, hiding every other listed in `ids`. If every other
 * is hidden already, shows them all instead, so a second double click
 * undoes the first.
 */
export function isolateHidden(
  hidden: ReadonlySet<string>,
  id: string,
  ids: readonly string[]
): Set<string> {
  const others = ids.filter(other => other !== id);
  if (others.every(other => hidden.has(other))) {
    return new Set();
  }
  return new Set(others);
}

export function setsEqual(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>
): boolean {
  return a.size === b.size && Array.from(a).every(value => b.has(value));
}
