import type { dh as DhType } from "@deephaven/jsapi-types";
import type { SeriesDelta } from "gigaplot";
import ChoroplethTableSource, {
  CHOROPLETH_SERIES_ID,
  GEOJSON_COLUMN,
} from "./ChoroplethTableSource";

const EVENT_UPDATED = "updated";
const dh = { Table: { EVENT_UPDATED } } as unknown as typeof DhType;

type Row = Record<string, unknown>;

/** A table whose single subscription can be fed rows with `emit`. */
function makeTable() {
  let listener: ((event: { detail: unknown }) => void) | undefined;
  const subscription = {
    addEventListener: jest.fn((_type: string, l: typeof listener) => {
      listener = l;
      return () => {
        listener = undefined;
      };
    }),
    close: jest.fn(),
  };
  const table = {
    findColumn: (name: string) => ({ name }),
    subscribe: jest.fn(() => subscription),
    close: jest.fn(),
  };
  const emit = (rows: Row[]) => {
    listener?.({
      detail: {
        fullIndex: {
          size: rows.length,
          iterator: () =>
            Array.from({ length: rows.length }, (_, i) => i)[Symbol.iterator](),
        },
        getData: (key: number, column: { name: string }) =>
          rows[key][column.name],
      },
    });
  };
  return { table: table as unknown as DhType.Table, emit, subscription };
}

function square(x: number) {
  return {
    type: "Polygon",
    coordinates: [
      [
        [x, 0],
        [x + 1, 0],
        [x + 1, 1],
        [x, 1],
        [x, 0],
      ],
    ],
  };
}

const GEOJSON = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "01",
      properties: { name: "One" },
      geometry: square(0),
    },
    {
      type: "Feature",
      id: "02",
      properties: { name: "Two" },
      geometry: square(1),
    },
  ],
};

describe("ChoroplethTableSource", () => {
  it("colors each feature by the row with its id, whichever arrives first", async () => {
    const source = new ChoroplethTableSource(dh, {
      locations: "Fips",
      color: "Rate",
      nameKey: "name",
      rangeColor: [0, 10],
    });
    const deltas: SeriesDelta[][] = [];
    source.addEventListener("datachanged", ({ deltas: d }) => deltas.push(d));
    const values = makeTable();
    source.setTable(values.table);
    // Values before any regions have nowhere to go yet
    values.emit([
      { Fips: "02", Rate: 4 },
      { Fips: "99", Rate: 1 },
    ]);
    expect(deltas).toHaveLength(0);

    const geojson = makeTable();
    source.setGeoJSONTable(geojson.table);
    geojson.emit([{ [GEOJSON_COLUMN]: JSON.stringify(GEOJSON) }]);
    expect(deltas[0][0]).toMatchObject({
      type: "replace",
      seriesId: CHOROPLETH_SERIES_ID,
    });
    expect(Array.from(source.getValues(CHOROPLETH_SERIES_ID))).toEqual([
      Number.NaN,
      4,
    ]);

    // Numbers are matched as they print
    values.emit([
      { Fips: "01", Rate: 2 },
      { Fips: "02", Rate: { asNumber: () => 3 } },
    ]);
    expect(Array.from(source.getValues(CHOROPLETH_SERIES_ID))).toEqual([2, 3]);
    expect(deltas[1][0]).toMatchObject({ type: "update", offset: 0 });

    const shape = await source.getShape();
    expect(shape.aspectRatio).toBe(1);
    expect(shape.series[0].style?.valueRange).toEqual({ min: 0, max: 10 });
    const result = await source.requestSeriesData({
      seriesId: CHOROPLETH_SERIES_ID,
      viewport: { xMin: 0, xMax: 2, yMin: 0, yMax: 1 },
      pixelSize: { width: 100, height: 100 },
      style: {},
    });
    expect(result.data.geometry?.names).toEqual(["One", "Two"]);

    source.close();
    expect(values.subscription.close).toHaveBeenCalled();
    expect(geojson.subscription.close).toHaveBeenCalled();
  });

  it("closes tables it is given once closed", () => {
    const source = new ChoroplethTableSource(dh, {
      locations: "Fips",
      color: "Rate",
    });
    source.close();
    const { table } = makeTable();
    source.setTable(table);

    expect(table.close).toHaveBeenCalled();
  });
});
