import { useCallback, useRef } from "react";
import Log from "@deephaven/log";
import type { PlotLegendClickEvent, PlotLegendClickHandler } from "gigaplot";
import type { ServerCallback, ServerEvent } from "./plotEvents";

const log = Log.module("deephaven-plugin-gigaplot.useServerEvents");

/**
 * A handler that sends an event to a Python callback, or `undefined` while
 * there is none, so the plot skips the work of finding what was clicked.
 * `toEvent` should keep its identity between renders.
 */
export function useServerEvent<T>(
  callback: ServerCallback | null | undefined,
  toEvent: (value: T) => ServerEvent,
): ((value: T) => void) | undefined {
  // The callback is a new function on each document update
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  const handler = useCallback(
    (value: T) => {
      callbackRef.current?.(toEvent(value)).catch((error: unknown) => {
        log.error("Event callback failed", error);
      });
    },
    [toEvent],
  );
  return callback != null ? handler : undefined;
}

/**
 * A legend click handler that asks a Python callback first, and shows or
 * hides the series once it returns, unless it returns `False`.
 */
export function useServerLegendClick(
  callback: ServerCallback | null | undefined,
  toEvent: (event: PlotLegendClickEvent) => ServerEvent,
): PlotLegendClickHandler | undefined {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  const handler = useCallback<PlotLegendClickHandler>(
    (event) => {
      const current = callbackRef.current;
      return current?.(toEvent(event)).then((result) =>
        result === false ? false : undefined,
      );
    },
    [toEvent],
  );
  return callback != null ? handler : undefined;
}
