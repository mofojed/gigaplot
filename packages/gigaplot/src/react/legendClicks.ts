import type { PlotLegendClickEvent } from '../view/legendInteraction';

/**
 * Handles a legend click. Returning `false` keeps the series as they are.
 * Returning a promise holds the default until it settles, and skips it if
 * it resolves to `false`, such as for a handler on a server.
 */
export type PlotLegendClickHandler = (
  event: PlotLegendClickEvent
) => boolean | void | PromiseLike<boolean | void>;

type LegendClickType = 'legendclick' | 'legenddoubleclick';

/** A view with a clickable legend, such as `PlotView` or `PieView`. */
export interface LegendClickTarget {
  addEventListener: (
    type: LegendClickType,
    listener: (event: PlotLegendClickEvent) => void
  ) => void;
  removeEventListener: (
    type: LegendClickType,
    listener: (event: PlotLegendClickEvent) => void
  ) => void;
  toggleSeries: (id: string) => void;
  isolateSeries: (id: string) => void;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value != null && typeof (value as PromiseLike<unknown>).then === 'function'
  );
}

/**
 * Calls the latest handlers for a view's legend clicks, and applies the
 * default a handler held once it settles. A double click supersedes clicks
 * on the same entry still held, so it is never undone by the click before
 * it. Other clicks still held apply in turn.
 *
 * @returns Stops listening
 */
export function listenForLegendClicks(
  view: LegendClickTarget,
  getHandlers: () => {
    onLegendClick?: PlotLegendClickHandler;
    onLegendDoubleClick?: PlotLegendClickHandler;
  }
): () => void {
  // Double clicks on each entry, which supersede that entry's held clicks
  const doubleClicks = new Map<string, number>();
  let isListening = true;
  const listen = (type: LegendClickType) => {
    const listener = (event: PlotLegendClickEvent) => {
      const { seriesId } = event;
      if (type === 'legenddoubleclick') {
        doubleClicks.set(seriesId, (doubleClicks.get(seriesId) ?? 0) + 1);
      }
      const held = doubleClicks.get(seriesId) ?? 0;
      const handlers = getHandlers();
      const handler =
        type === 'legendclick'
          ? handlers.onLegendClick
          : handlers.onLegendDoubleClick;
      const result = handler?.(event);
      if (result === false) {
        event.preventDefault();
        return;
      }
      if (!isPromiseLike(result)) {
        return;
      }
      event.preventDefault();
      const applyDefault = (value: unknown) => {
        if (
          value === false ||
          !isListening ||
          held !== (doubleClicks.get(seriesId) ?? 0)
        ) {
          return;
        }
        if (type === 'legendclick') {
          view.toggleSeries(seriesId);
        } else {
          view.isolateSeries(seriesId);
        }
      };
      // A handler that fails still shows or hides the series
      result.then(applyDefault, () => applyDefault(undefined));
    };
    view.addEventListener(type, listener);
    return () => view.removeEventListener(type, listener);
  };
  const stops = [listen('legendclick'), listen('legenddoubleclick')];
  return () => {
    isListening = false;
    stops.forEach(stop => stop());
  };
}
