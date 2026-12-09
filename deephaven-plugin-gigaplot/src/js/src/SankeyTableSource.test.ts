import type { dh as DhType } from "@deephaven/jsapi-types";
import type { SeriesDelta } from "gigaplot";
import SankeyTableSource, {
  SANKEY_SERIES_ID,
  SANKEY_SOURCE_COLUMN,
  SANKEY_TARGET_COLUMN,
  SANKEY_VALUE_COLUMN,
} from "./SankeyTableSource";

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

function row(source: string, target: string, value: unknown): Row {
  return {
    [SANKEY_SOURCE_COLUMN]: source,
    [SANKEY_TARGET_COLUMN]: target,
    [SANKEY_VALUE_COLUMN]: value,
  };
}

const REQUEST = {
  seriesId: SANKEY_SERIES_ID,
  viewport: { xMin: 0, xMax: 1, yMin: 0, yMax: 1 },
  pixelSize: { width: 100, height: 100 },
  style: {},
};

describe("SankeyTableSource", () => {
  it("holds requests until the first links arrive", async () => {
    const source = new SankeyTableSource(dh, { name: "Flow" });
    const { table, emit } = makeTable();
    let resolved = false;
    const request = source.requestSeriesData(REQUEST).then((result) => {
      resolved = true;
      return result;
    });
    source.setTable(table);
    await Promise.resolve();
    expect(resolved).toBe(false);

    emit([row("a", "b", 1), row("b", "c", 2)]);
    const { data, complete } = await request;
    expect(complete).toBe(true);
    expect(data.labels).toEqual(["a", "b"]);
    expect(data.targets).toEqual(["b", "c"]);
    expect(Array.from(data.y.subarray(0, data.length))).toEqual([1, 2]);
    source.close();
  });

  it("replaces the links on every update, unwrapping longs", async () => {
    const source = new SankeyTableSource(dh, {
      name: "Flow",
      title: "Flows",
      nodeColors: { a: "red" },
    });
    const shape = await source.getShape();
    expect(shape.title).toBe("Flows");
    expect(shape.series[0]).toMatchObject({
      name: "Flow",
      type: "sankey",
      style: { nodeColors: { a: "red" } },
    });

    const { table, emit } = makeTable();
    source.setTable(table);
    const deltas: SeriesDelta[] = [];
    source.addEventListener("datachanged", (event) =>
      deltas.push(...event.deltas),
    );
    emit([row("a", "b", 1)]);
    emit([row("a", "c", { asNumber: () => 5 }), row("c", "d", 3)]);

    expect(deltas).toHaveLength(2);
    const last = deltas[1];
    expect(last.type).toBe("replace");
    if (last.type === "replace") {
      expect(last.data.labels).toEqual(["a", "c"]);
      expect(last.data.targets).toEqual(["c", "d"]);
      expect(Array.from(last.data.y.subarray(0, 2))).toEqual([5, 3]);
    }
    source.close();
  });

  it("closes the tables it is given, even once closed", () => {
    const source = new SankeyTableSource(dh, { name: "Flow" });
    const first = makeTable();
    source.setTable(first.table);
    const second = makeTable();
    source.setTable(second.table);
    expect(first.subscription.close).toHaveBeenCalled();
    expect(first.table.close).toHaveBeenCalled();

    source.close();
    expect(second.table.close).toHaveBeenCalled();
    const late = makeTable();
    source.setTable(late.table);
    expect(late.table.close).toHaveBeenCalled();
    expect(late.table.subscribe).not.toHaveBeenCalled();
  });
});
