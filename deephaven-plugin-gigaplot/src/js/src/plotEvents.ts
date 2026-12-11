import {
  parseLayeredSeriesId,
  type PieHover,
  type PlotClick,
  type PlotHoverPoint,
  type PlotLegendClickEvent,
  type PlotRelayout,
  type SankeyHover,
} from "gigaplot";
import { toEpochNanos, type InstantAxis } from "./instants";

/**
 * Event payloads sent to Python callbacks. Keys are snake case, since
 * `deephaven.ui` passes callback arguments as they are. Instants are sent as
 * epoch nanoseconds in strings, which a float cannot hold exactly, and the
 * server turns them back into Instants.
 */
export type ServerValue = number | string | null;

export type ServerEvent = Record<string, unknown>;

/** A Python callback, which resolves to what it returns. */
export type ServerCallback = (event: ServerEvent) => Promise<unknown>;

/** What a layered plot knows to describe its events to the server. */
export interface LayeredEventContext {
  /** The Instants of an axis, by id, if it plots Instants. */
  getAxisInstants: (axisId: string) => InstantAxis | undefined;
  /** The category of a `gantt` row of a layer, by its y. */
  getCategory: (layer: number, row: number) => string | undefined;
}

/** A value in plot units as the server takes it. */
export function toServerValue(
  value: number | undefined,
  instants: InstantAxis | undefined,
): ServerValue {
  if (value == null || !Number.isFinite(value)) {
    return null;
  }
  const origin = instants?.originSeconds;
  return origin != null ? toEpochNanos(value, origin) : value;
}

function toServerPoint(
  point: PlotHoverPoint,
  { getAxisInstants, getCategory }: LayeredEventContext,
): ServerEvent {
  const layer = parseLayeredSeriesId(point.seriesId)?.layer ?? null;
  const xInstants = getAxisInstants(point.xAxis ?? "x");
  const yInstants = getAxisInstants(point.yAxis ?? "y");
  const toX = (value: number | undefined) => toServerValue(value, xInstants);
  const toY = (value: number | undefined) => toServerValue(value, yInstants);
  const event: ServerEvent = {
    series: point.name,
    layer,
    type: point.type,
    x: toX(point.x),
  };
  switch (point.type) {
    case "gantt":
      event.x_end = toX(point.xEnd);
      event.category =
        layer != null ? (getCategory(layer, point.y) ?? null) : null;
      break;
    case "ohlc":
    case "candlestick":
      event.open = toY(point.open);
      event.high = toY(point.high);
      event.low = toY(point.low);
      event.close = toY(point.y);
      break;
    case "choropleth":
      event.y = toY(point.y);
      event.name = point.label ?? null;
      event.value = point.value ?? null;
      break;
    default:
      event.y = toY(point.y);
      // A stacked area is drawn at its running total
      if (point.value != null) {
        event.value = toY(point.value);
      }
  }
  return event;
}

/** A click on a layered plot, as `on_click` receives it. */
export function toServerClick(
  click: PlotClick,
  context: LayeredEventContext,
): ServerEvent {
  return {
    x: toServerValue(click.x, context.getAxisInstants("x")),
    y: toServerValue(click.y, context.getAxisInstants("y")),
    points: click.points.map((point) => toServerPoint(point, context)),
  };
}

/** Where a layered plot settled, as `on_relayout` receives it: `[min, max]` by axis id. */
export function toServerRelayout(
  { axes }: PlotRelayout,
  context: Pick<LayeredEventContext, "getAxisInstants">,
): ServerEvent {
  const event: ServerEvent = {};
  Object.entries(axes).forEach(([id, { min, max }]) => {
    const instants = context.getAxisInstants(id);
    event[id] = [toServerValue(min, instants), toServerValue(max, instants)];
  });
  return event;
}

/** A legend click on a layered plot, as `on_legend_click` receives it. */
export function toServerLegendClick(event: PlotLegendClickEvent): ServerEvent {
  return {
    series: event.name,
    layer: parseLayeredSeriesId(event.seriesId)?.layer ?? null,
    hidden: event.hiddenSeries.includes(event.seriesId),
  };
}

/** A legend click on a pie, as `on_legend_click` receives it. */
export function toServerPieLegendClick(
  event: PlotLegendClickEvent,
): ServerEvent {
  return {
    label: event.seriesId,
    hidden: event.hiddenSeries.includes(event.seriesId),
  };
}

/** A click on a pie slice, as `on_click` receives it. */
export function toServerPieClick(slice: PieHover): ServerEvent {
  return {
    series: slice.seriesName,
    label: slice.label,
    value: slice.value,
    fraction: slice.fraction,
  };
}

/** A click on a Sankey node or link, as `on_click` receives it. */
export function toServerSankeyClick(target: SankeyHover): ServerEvent {
  return target.kind === "node"
    ? {
        kind: "node",
        series: target.seriesName,
        label: target.label,
        value_in: target.valueIn,
        value_out: target.valueOut,
      }
    : {
        kind: "link",
        series: target.seriesName,
        source: target.source,
        target: target.target,
        value: target.value,
      };
}
