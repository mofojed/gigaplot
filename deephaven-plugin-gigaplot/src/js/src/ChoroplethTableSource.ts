import type { dh as DhType } from "@deephaven/jsapi-types";
import Log from "@deephaven/log";
import {
  ChoroplethDataSource,
  createRegionGeometry,
  regionGeometryFromGeoJSON,
  type GeoJSONFeatureCollectionLike,
  type PlotColorScale,
  type PlotRange,
  type PlotScaleSpec,
  type SeriesDataRequest,
  type SeriesDataResult,
  createPlotScale,
} from "gigaplot";

const log = Log.module("deephaven-plugin-gigaplot.ChoroplethTableSource");

/** The id of a choropleth layer's one series. */
export const CHOROPLETH_SERIES_ID = "value";

/**
 * The column of the one row table a choropleth's GeoJSON is sent in, as made
 * by `_geojson_table` in `gigaplot.py`.
 */
export const GEOJSON_COLUMN = "GeoJSON";

export interface ChoroplethTableSourceOptions {
  /** The column of each row's region id, matched against each feature's. */
  locations: string;
  /** The column of each row's value, which colors its region. */
  color: string;
  /**
   * Where each feature's id is read from: `id`, or a property, as
   * `properties.NAME`. Defaults to `id`.
   */
  featureIdKey?: string | null;
  /** The property naming each region in tooltips. Defaults to its id. */
  nameKey?: string | null;
  /** Fetched for the GeoJSON, in place of a table sent with the layer. */
  geojsonUrl?: string | null;
  /** Joins regions across the antimeridian, for longitude and latitude. */
  unwrapLongitude?: boolean | null;
  /** Colors of the values, from lowest to highest. */
  colorScale?: PlotColorScale | null;
  /** The values the ends of the color scale stand for. */
  rangeColor?: readonly [number, number] | null;
  /** Color of the regions' outlines. */
  borderColor?: string | null;
  /** Width of the regions' outlines, in pixels. */
  borderWidth?: number | null;
  /** Names the series, in tooltips and over its color bar. */
  name?: string | null;
  xScale?: PlotScaleSpec | null;
  yScale?: PlotScaleSpec | null;
  title?: string;
  xAxisLabel?: string;
  yAxisLabel?: string;
}

interface Subscription {
  table: DhType.Table;
  subscription: DhType.TableSubscription;
  removeListener: () => void;
}

function closeSubscription({
  table,
  subscription,
  removeListener,
}: Subscription): void {
  removeListener();
  subscription.close();
  table.close();
}

/** A cell as a number, unwrapping the JS API's wrappers of longs and decimals. */
function toNumber(value: unknown): number {
  if (typeof value === "number") {
    return value;
  }
  if (value == null) {
    return Number.NaN;
  }
  if (
    typeof value === "object" &&
    "asNumber" in value &&
    typeof value.asNumber === "function"
  ) {
    return value.asNumber() as number;
  }
  return Number(value);
}

/** A cell as a region id: text as is, and numbers as they print. */
function toId(value: unknown): string | undefined {
  if (value == null) {
    return undefined;
  }
  if (typeof value === "object" && "asNumber" in value) {
    return String(toNumber(value));
  }
  return String(value);
}

/**
 * Colors the regions of a GeoJSON by the values of a Deephaven table, a row
 * per region, matched by id. The whole table is subscribed to, and every
 * update recolors the regions in place, so outlines are only read and
 * uploaded once. Regions are downsampled in the browser, where the outlines
 * are, so there is no viewport to send to the server.
 *
 * Takes ownership of the tables it is given, and closes them.
 */
export class ChoroplethTableSource extends ChoroplethDataSource {
  private dh: typeof DhType;

  private tableOptions: ChoroplethTableSourceOptions;

  private current: Subscription | null = null;

  private geojsonSubscription: Subscription | null = null;

  /** The id of each region, in order, once the GeoJSON has loaded. */
  private regionIds: string[] = [];

  /** Each region id's value, from the latest update. */
  private rowValues = new Map<string, number>();

  private isClosed = false;

  /** Resolves once the GeoJSON has loaded. */
  private geometryLoaded: Promise<void>;

  private resolveGeometryLoaded: () => void = () => {};

  constructor(dh: typeof DhType, options: ChoroplethTableSourceOptions) {
    super(
      [
        {
          id: CHOROPLETH_SERIES_ID,
          name: options.name ?? options.color,
          geometry: createRegionGeometry([]),
          style: {
            ...(options.colorScale != null
              ? { colorScale: options.colorScale }
              : {}),
            ...(options.rangeColor != null
              ? {
                  valueRange: {
                    min: options.rangeColor[0],
                    max: options.rangeColor[1],
                  } satisfies PlotRange,
                }
              : {}),
            ...(options.borderColor != null
              ? { color: options.borderColor }
              : {}),
            ...(options.borderWidth != null
              ? { lineWidth: options.borderWidth }
              : {}),
          },
        },
      ],
      {
        title: options.title,
        xAxisLabel: options.xAxisLabel,
        yAxisLabel: options.yAxisLabel,
        xScale:
          options.xScale != null ? createPlotScale(options.xScale) : undefined,
        yScale:
          options.yScale != null ? createPlotScale(options.yScale) : undefined,
      },
    );
    this.geometryLoaded = new Promise((resolve) => {
      this.resolveGeometryLoaded = resolve;
    });
    this.dh = dh;
    this.tableOptions = options;
    if (options.geojsonUrl != null) {
      this.fetchGeoJSON(options.geojsonUrl);
    }
  }

  private async fetchGeoJSON(url: string): Promise<void> {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch ${url}: ${response.status}`);
      }
      this.setGeoJSON(await response.json());
    } catch (e) {
      log.error("Unable to load GeoJSON", e);
      this.fireError(e);
    }
  }

  private subscribe(
    table: DhType.Table,
    columnNames: readonly string[],
    onUpdate: (
      data: DhType.SubscriptionTableData,
      columns: DhType.Column[],
    ) => void,
  ): Subscription {
    const columns = columnNames.map((name) => table.findColumn(name));
    const subscription = table.subscribe(columns);
    const removeListener =
      subscription.addEventListener<DhType.SubscriptionTableData>(
        this.dh.Table.EVENT_UPDATED,
        (event) => {
          try {
            onUpdate(event.detail, columns);
          } catch (e) {
            log.error("Unable to read table update", e);
            this.fireError(e);
          }
        },
      );
    return { table, subscription, removeListener };
  }

  /** Sets the table of values to plot, a row per region. */
  setTable(table: DhType.Table | null): void {
    if (this.current != null) {
      closeSubscription(this.current);
      this.current = null;
    }
    if (this.isClosed) {
      table?.close();
      return;
    }
    if (table == null) {
      return;
    }
    const { locations, color } = this.tableOptions;
    this.current = this.subscribe(
      table,
      [locations, color],
      (data, [locationColumn, colorColumn]) => {
        const values = new Map<string, number>();
        // Bounded by `size`: the JS API's row set iterators have no `hasNext`
        // from deephaven-core 43, and report `done` wrongly before
        const iterator = data.fullIndex.iterator();
        for (let i = 0; i < data.fullIndex.size; i += 1) {
          const key = iterator.next().value;
          const id = toId(data.getData(key, locationColumn));
          if (id != null) {
            values.set(id, toNumber(data.getData(key, colorColumn)));
          }
        }
        this.rowValues = values;
        this.recolor();
      },
    );
  }

  /** Sets the one row table holding the GeoJSON, as a string. */
  setGeoJSONTable(table: DhType.Table | null): void {
    if (this.geojsonSubscription != null) {
      closeSubscription(this.geojsonSubscription);
      this.geojsonSubscription = null;
    }
    if (this.isClosed) {
      table?.close();
      return;
    }
    if (table == null) {
      return;
    }
    this.geojsonSubscription = this.subscribe(
      table,
      [GEOJSON_COLUMN],
      (data, [column]) => {
        const iterator = data.fullIndex.iterator();
        if (data.fullIndex.size > 0) {
          const text = data.getData(iterator.next().value, column);
          if (typeof text === "string") {
            this.setGeoJSON(JSON.parse(text));
          }
        }
      },
    );
  }

  private setGeoJSON(geojson: GeoJSONFeatureCollectionLike): void {
    const { geometry, ids } = regionGeometryFromGeoJSON(geojson, {
      idKey: this.tableOptions.featureIdKey ?? "id",
      nameKey: this.tableOptions.nameKey ?? undefined,
      unwrapLongitude: this.tableOptions.unwrapLongitude === true,
    });
    this.regionIds = ids;
    this.setGeometry(CHOROPLETH_SERIES_ID, geometry, this.getRegionValues());
    this.resolveGeometryLoaded();
  }

  private getRegionValues(): Float64Array {
    const { regionIds, rowValues } = this;
    return Float64Array.from(
      regionIds,
      (id) => rowValues.get(id) ?? Number.NaN,
    );
  }

  /** Colors the regions by the latest values. */
  private recolor(): void {
    if (this.regionIds.length > 0) {
      this.setValues(CHOROPLETH_SERIES_ID, this.getRegionValues());
    }
  }

  /**
   * Waits for the GeoJSON, which can take seconds to download, so the plot
   * shows it is loading rather than an empty map.
   */
  async requestSeriesData(
    request: SeriesDataRequest,
  ): Promise<SeriesDataResult> {
    await this.geometryLoaded;
    return super.requestSeriesData(request);
  }

  /** Choropleths have no Instant axes, so there is nothing to format. */
  // eslint-disable-next-line class-methods-use-this
  setInstantFormatter(): void {}

  close(): void {
    this.isClosed = true;
    if (this.current != null) {
      closeSubscription(this.current);
      this.current = null;
    }
    if (this.geojsonSubscription != null) {
      closeSubscription(this.geojsonSubscription);
      this.geojsonSubscription = null;
    }
    super.close();
  }
}

export default ChoroplethTableSource;
