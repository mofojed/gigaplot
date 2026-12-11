import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSelector } from "react-redux";
import { useApi } from "@deephaven/jsapi-bootstrap";
import type { dh as DhType } from "@deephaven/jsapi-types";
import { getSettings, type RootState } from "@deephaven/redux";
import {
  LayeredDataSource,
  Plot,
  type LayeredAxisOptions,
  type PlotClick,
  type PlotRelayout,
  type PlotAxisSide,
  type PlotColorScale,
  type PlotFill,
  type PlotLegendPosition,
  type PlotScaleSpec,
  type PlotSeriesType,
  type PlotWheelBehavior,
} from "gigaplot";
import ChoroplethTableSource from "./ChoroplethTableSource";
import { useAnimationOptions, type AnimationProp } from "./animationOptions";
import DownsamplingIndicator from "./DownsamplingIndicator";
import TableDataSource, {
  type InstantFormatterFactory,
} from "./TableDataSource";
import type { DownsampleParams } from "./downsampleParams";
import { InstantAxis } from "./instants";
import { createInstantFormatter } from "./instantFormatter";
import {
  toServerClick,
  toServerLegendClick,
  toServerRelayout,
  type LayeredEventContext,
  type ServerCallback,
} from "./plotEvents";
import { getTooltipOptions, type TooltipProp } from "./tooltipOptions";
import { useFetchedTable } from "./useFetchedTable";
import { useServerEvent, useServerLegendClick } from "./useServerEvents";

const CONTAINER_STYLE = {
  position: "relative",
  width: "100%",
  height: "100%",
} as const;

/** One layer of a plot: a table, the series to draw from it, and its axes. */
export interface GigaplotLayerProps {
  /** The table to plot. Absent until the first downsample request is served. */
  table?: DhType.WidgetExportedObject;
  /** The params `table` was downsampled for, present when downsampling. */
  viewport?: DownsampleParams;
  /** One row table with the full extent, present when downsampling. */
  bounds?: DhType.WidgetExportedObject;
  /** Asks the server for a new downsampled table, present when downsampling. */
  onViewportChange?: (params: DownsampleParams) => Promise<unknown>;
  x: string;
  /**
   * Columns of `line`, `scatter`, and `area` series, one series each, or the
   * numbered row column of a `gantt` plot.
   */
  y?: string[] | null;
  /** Where each bar of a `gantt` plot ends. `x` is where it starts. */
  xEnd?: string | null;
  /** The category column of a `gantt` plot, which labels its rows. */
  category?: string | null;
  /** A `gantt` plot's categories, with the number of each one's row. */
  rows?: DhType.WidgetExportedObject | null;
  /** The column splitting a `gantt` plot into series. */
  by?: string | null;
  /** The values of `by`, with the number of each one's series. */
  groups?: DhType.WidgetExportedObject | null;
  /** Columns of `ohlc` and `candlestick` series, one series per index. */
  open?: string[] | null;
  high?: string[] | null;
  low?: string[] | null;
  close?: string[] | null;
  type: PlotSeriesType;
  /** True if the `y` columns of an `area` layer hold running totals to stack. */
  stacked?: boolean | null;
  /** Fill of each `area` series: a CSS color, a gradient, or null for the default. */
  fill?: (PlotFill | null)[] | null;
  /** CSS color of each series, or null for the theme's colorway. */
  color?: (string | null)[] | null;
  /** Point diameter or line width of every series, in pixels. */
  size?: number | null;
  /** Id of the x axis the layer is drawn against. Defaults to `x`. */
  xAxis?: string | null;
  /** Id of the y axis the layer is drawn against. Defaults to `y`. */
  yAxis?: string | null;
  /** The scale of the layer's x axis, which every layer on it shares. */
  xScale?: PlotScaleSpec | null;
  /** The scale of the layer's y axis. */
  yScale?: PlotScaleSpec | null;
  /** The column of a `choropleth` plot's region ids. Its values are in `y`. */
  locations?: string | null;
  /** A one row table of a `choropleth` plot's GeoJSON, as a string. */
  geojson?: DhType.WidgetExportedObject | null;
  /** Where to fetch a `choropleth` plot's GeoJSON, in place of `geojson`. */
  geojsonUrl?: string | null;
  /** Where each feature's id is: `id`, or a property, as `properties.NAME`. */
  featureIdKey?: string | null;
  /** The property naming each region in tooltips. */
  nameKey?: string | null;
  /** Joins regions across the antimeridian, for longitude and latitude. */
  unwrapLongitude?: boolean | null;
  /** Colors of a `choropleth` plot's values, from lowest to highest. */
  colorScale?: PlotColorScale | null;
  /** The values the ends of the color scale stand for, as `[min, max]`. */
  rangeColor?: [number, number] | null;
}

/** Settings of an axis, by id in `axes`. */
export interface GigaplotAxisProps {
  side?: PlotAxisSide | null;
  /** Defaults to the first layer's column on the axis. Empty hides it. */
  title?: string | null;
}

export interface LayeredGigaplotViewProps {
  layers: GigaplotLayerProps[];
  /** Settings of each axis, by id, including the primary `x` and `y`. */
  axes?: Record<string, GigaplotAxisProps> | null;
  title?: string | null;
  /**
   * What to draw while hovering: a boolean for the default parts or none, or
   * the names of the parts to draw. See `TOOLTIP_PARTS`.
   */
  tooltip?: TooltipProp;
  /** Where to draw the legend. Defaults to over the top of the plot. */
  legendPosition?: PlotLegendPosition;
  /** What the mouse wheel does: zoom, the default, or pan, which scrolls. */
  wheel?: PlotWheelBehavior | null;
  /**
   * Moves each layer to its new place when its table changes: true for the
   * default duration, or the duration in milliseconds.
   */
  animation?: AnimationProp;
  /** Called with what was clicked on the plot area. See `toServerClick`. */
  onClick?: ServerCallback | null;
  /**
   * Called for a click on a legend entry, which shows or hides its series
   * once it returns, unless it returns `False`.
   */
  onLegendClick?: ServerCallback | null;
  /** Called with the range of every axis once a zoom or pan settles. */
  onRelayout?: ServerCallback | null;
}

/** What a layer's source is made from, which recreates it when it changes. */
type LayerStructure = Omit<
  GigaplotLayerProps,
  | "table"
  | "viewport"
  | "bounds"
  | "onViewportChange"
  | "rows"
  | "groups"
  | "geojson"
> & { isDownsampled: boolean };

function getLayerStructure({
  table,
  viewport,
  bounds,
  onViewportChange,
  rows,
  groups,
  geojson,
  ...rest
}: GigaplotLayerProps): LayerStructure {
  return { ...rest, isDownsampled: onViewportChange != null };
}

/**
 * Fetches a layer's tables into its source. Renders nothing; it is a
 * component so each layer can use hooks however many layers there are.
 */
function LayerTables({
  source,
  table,
  viewport,
  bounds,
  rows,
  groups,
  geojson,
  onError,
}: {
  source: TableDataSource | ChoroplethTableSource;
  table?: DhType.WidgetExportedObject;
  viewport?: DownsampleParams;
  bounds?: DhType.WidgetExportedObject;
  rows?: DhType.WidgetExportedObject | null;
  groups?: DhType.WidgetExportedObject | null;
  geojson?: DhType.WidgetExportedObject | null;
  onError: (error: unknown) => void;
}): null {
  const tableSource = source instanceof TableDataSource ? source : undefined;
  const choroplethSource =
    source instanceof ChoroplethTableSource ? source : undefined;
  // The viewport arrives in the same document update as its table
  const viewportKey = viewport == null ? "" : JSON.stringify(viewport);
  const setTable = useMemo(
    () => (fetched: DhType.Table) =>
      source.setTable(
        fetched,
        viewportKey === ""
          ? undefined
          : (JSON.parse(viewportKey) as DownsampleParams),
      ),
    [source, viewportKey],
  );
  const setBoundsTable = useMemo(
    () => tableSource?.setBoundsTable.bind(tableSource),
    [tableSource],
  );
  const setRowsTable = useMemo(
    () => tableSource?.setRowsTable.bind(tableSource),
    [tableSource],
  );
  const setGroupsTable = useMemo(
    () => tableSource?.setGroupsTable.bind(tableSource),
    [tableSource],
  );
  const setGeoJSONTable = useMemo(
    () => choroplethSource?.setGeoJSONTable.bind(choroplethSource),
    [choroplethSource],
  );
  useFetchedTable(table, setTable, onError);
  useFetchedTable(bounds, setBoundsTable, onError);
  useFetchedTable(rows ?? undefined, setRowsTable, onError);
  useFetchedTable(groups ?? undefined, setGroupsTable, onError);
  useFetchedTable(geojson ?? undefined, setGeoJSONTable, onError);
  return null;
}

/**
 * Plots layers of tables together, each drawn against axes it names. Every
 * layer has its own source, downsampled on its own for the viewport of its
 * axes, and layers on the same axis count Instants from the same origin.
 */
export function LayeredGigaplotView({
  layers,
  axes,
  title,
  tooltip,
  legendPosition,
  wheel,
  animation,
  onClick,
  onLegendClick,
  onRelayout,
}: LayeredGigaplotViewProps): JSX.Element {
  const dh = useApi();
  const [error, setError] = useState<unknown>(null);
  const [downsampling, setDownsampling] = useState<ReadonlySet<number>>(
    () => new Set(),
  );

  // The callbacks may be new functions on each document update
  const onViewportChangesRef = useRef(
    layers.map((layer) => layer.onViewportChange),
  );
  onViewportChangesRef.current = layers.map((layer) => layer.onViewportChange);

  // Layer and axis settings are recreated on every render from the server
  // document. The sources outlive table swaps, so zooming does not reset them.
  const structureKey = JSON.stringify({
    layers: layers.map(getLayerStructure),
    axes: axes ?? null,
    title: title ?? null,
  });
  const { source, layerSources, axisInstants } = useMemo(() => {
    const structure = JSON.parse(structureKey) as {
      layers: LayerStructure[];
      axes: Record<string, GigaplotAxisProps> | null;
      title: string | null;
    };
    // Axis ids are unique across dimensions, so they key the axes alone
    const instantAxes = new Map<string, InstantAxis>();
    const getInstants = (axisId: string): InstantAxis => {
      let instants = instantAxes.get(axisId);
      if (instants == null) {
        instants = new InstantAxis();
        instantAxes.set(axisId, instants);
      }
      return instants;
    };
    const sources = structure.layers.map(
      (
        { isDownsampled, xAxis, yAxis, stacked, xScale, yScale, ...layer },
        index,
      ) =>
        layer.type === "choropleth"
          ? new ChoroplethTableSource(dh, {
              locations: layer.locations ?? layer.x,
              color: layer.y?.[0] ?? "",
              featureIdKey: layer.featureIdKey,
              nameKey: layer.nameKey,
              geojsonUrl: layer.geojsonUrl,
              unwrapLongitude: layer.unwrapLongitude,
              colorScale: layer.colorScale,
              rangeColor: layer.rangeColor,
              borderColor: layer.color?.[0],
              borderWidth: layer.size,
              xScale,
              yScale,
            })
          : new TableDataSource(dh, {
              ...layer,
              stacked: stacked ?? false,
              xScale,
              yScale,
              xInstants: getInstants(xAxis ?? "x"),
              yInstants: getInstants(yAxis ?? "y"),
              onViewportChange: isDownsampled
                ? (params) => onViewportChangesRef.current[index]?.(params)
                : undefined,
              onDownsamplingChange: (isDownsampling) =>
                setDownsampling((previous) => {
                  if (previous.has(index) === isDownsampling) {
                    return previous;
                  }
                  const next = new Set(previous);
                  if (isDownsampling) {
                    next.add(index);
                  } else {
                    next.delete(index);
                  }
                  return next;
                }),
            }),
    );
    const axisOptions: Record<string, LayeredAxisOptions> = {};
    Object.entries(structure.axes ?? {}).forEach(([id, axis]) => {
      axisOptions[id] = {
        side: axis.side ?? undefined,
        label: axis.title ?? undefined,
      };
    });
    return {
      source: new LayeredDataSource(
        sources.map((layerSource, index) => ({
          source: layerSource,
          xAxis: structure.layers[index].xAxis ?? undefined,
          yAxis: structure.layers[index].yAxis ?? undefined,
        })),
        { title: structure.title ?? undefined, axes: axisOptions },
      ),
      layerSources: sources,
      axisInstants: instantAxes as ReadonlyMap<string, InstantAxis>,
    };
  }, [dh, structureKey]);

  const eventContext = useMemo<LayeredEventContext>(
    () => ({
      getAxisInstants: (axisId) => axisInstants.get(axisId),
      getCategory: (layer, row) => {
        const layerSource = layerSources[layer];
        return layerSource instanceof TableDataSource
          ? layerSource.getCategory(row)
          : undefined;
      },
    }),
    [axisInstants, layerSources],
  );
  const handleClick = useServerEvent(
    onClick,
    useCallback(
      (click: PlotClick) => toServerClick(click, eventContext),
      [eventContext],
    ),
  );
  const handleRelayout = useServerEvent(
    onRelayout,
    useCallback(
      (relayout: PlotRelayout) => toServerRelayout(relayout, eventContext),
      [eventContext],
    ),
  );
  const handleLegendClick = useServerLegendClick(
    onLegendClick,
    toServerLegendClick,
  );

  useEffect(() => {
    setError(null);
    setDownsampling(new Set());
    // Closes every layer's source too
    return () => source.close();
  }, [source]);

  // Instant axes are labelled the way the user's workspace formats dates
  const settings = useSelector(getSettings<RootState>);
  const instantFormatter = useMemo<InstantFormatterFactory>(
    () => (columnName) => createInstantFormatter(dh, settings, columnName),
    [dh, settings],
  );
  useEffect(() => {
    layerSources.forEach((layerSource) =>
      layerSource.setInstantFormatter(instantFormatter),
    );
  }, [layerSources, instantFormatter]);

  // The list is recreated on every document update, so compare its contents
  const tooltipKey = JSON.stringify(tooltip ?? null);
  const tooltipOptions = useMemo(
    () => getTooltipOptions(JSON.parse(tooltipKey) as TooltipProp),
    [tooltipKey],
  );
  const animationOptions = useAnimationOptions(animation);
  const handleError = useCallback((e: unknown) => setError(e), []);

  return (
    <div style={CONTAINER_STYLE}>
      {layers.map((layer, index) => (
        <LayerTables
          // Layers are recreated with their sources, so their order is stable
          // eslint-disable-next-line react/no-array-index-key
          key={index}
          source={layerSources[index]}
          table={layer.table}
          viewport={layer.viewport}
          bounds={layer.bounds}
          rows={layer.rows}
          groups={layer.groups}
          geojson={layer.geojson}
          onError={handleError}
        />
      ))}
      {error != null && <div>{`${error}`}</div>}
      {/* Plot reads the Deephaven chart theme from CSS and follows theme switches */}
      {error == null && (
        <Plot
          source={source}
          tooltip={tooltipOptions}
          legendPosition={legendPosition}
          wheel={wheel ?? undefined}
          animation={animationOptions}
          onClick={handleClick}
          onLegendClick={handleLegendClick}
          onRelayout={handleRelayout}
          onError={handleError}
        />
      )}
      {error == null && downsampling.size > 0 && <DownsamplingIndicator />}
    </div>
  );
}

export default LayeredGigaplotView;
