import type { dh as DhType } from "@deephaven/jsapi-types";
import Log from "@deephaven/log";
import {
  PieDataSource,
  type SeriesDataRequest,
  type SeriesDataResult,
} from "gigaplot";

const log = Log.module("deephaven-plugin-gigaplot.PieTableSource");

/** The id of a pie's one series. */
export const PIE_SERIES_ID = "pie";

/**
 * The columns of the slices table `gigaplot.py` sends for a pie: each
 * slice's label as text, and its total.
 */
export const PIE_LABEL_COLUMN = "__GigaplotLabel";
export const PIE_VALUE_COLUMN = "__GigaplotValue";

export interface PieTableSourceOptions {
  /** Names the values in tooltips. */
  name: string;
  /** Colors of slices by label. Others take the theme's colorway in turn. */
  sliceColors?: Readonly<Record<string, string>> | null;
}

/** A cell as a number, unwrapping the JS API's wrappers of longs and decimals. */
export function toNumber(value: unknown): number {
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

/**
 * The slices of a pie from a Deephaven table, a row per slice, as summed and
 * ranked on the server. The whole table is subscribed to, which the server
 * keeps to at most `max_slices` rows and one for the rest, and every update
 * replaces the slices, so a ticking table redraws the pie live.
 *
 * Takes ownership of the tables it is given, and closes them.
 */
export class PieTableSource extends PieDataSource {
  private dh: typeof DhType;

  private table: DhType.Table | null = null;

  private subscription: DhType.TableSubscription | null = null;

  private removeListener: (() => void) | null = null;

  private isClosed = false;

  /** Resolves once the first slices have arrived. */
  private loaded: Promise<void>;

  private resolveLoaded: () => void = () => {};

  constructor(dh: typeof DhType, options: PieTableSourceOptions) {
    super([
      {
        id: PIE_SERIES_ID,
        name: options.name,
        style:
          options.sliceColors != null
            ? { sliceColors: options.sliceColors }
            : undefined,
      },
    ]);
    this.dh = dh;
    this.loaded = new Promise((resolve) => {
      this.resolveLoaded = resolve;
    });
  }

  private closeTable(): void {
    this.removeListener?.();
    this.removeListener = null;
    this.subscription?.close();
    this.subscription = null;
    this.table?.close();
    this.table = null;
  }

  /** Sets the table of slices to draw. */
  setTable(table: DhType.Table | null): void {
    this.closeTable();
    if (this.isClosed) {
      table?.close();
      return;
    }
    if (table == null) {
      return;
    }
    const labelColumn = table.findColumn(PIE_LABEL_COLUMN);
    const valueColumn = table.findColumn(PIE_VALUE_COLUMN);
    const subscription = table.subscribe([labelColumn, valueColumn]);
    this.table = table;
    this.subscription = subscription;
    this.removeListener =
      subscription.addEventListener<DhType.SubscriptionTableData>(
        this.dh.Table.EVENT_UPDATED,
        (event) => {
          try {
            const data = event.detail;
            const labels: string[] = [];
            const values: number[] = [];
            // Bounded by `size`: the JS API's row set iterators have no
            // `hasNext` from deephaven-core 43, and report `done` wrongly before
            const iterator = data.fullIndex.iterator();
            for (let i = 0; i < data.fullIndex.size; i += 1) {
              const key = iterator.next().value;
              labels.push(String(data.getData(key, labelColumn)));
              values.push(toNumber(data.getData(key, valueColumn)));
            }
            this.setSlices(PIE_SERIES_ID, labels, values);
            this.resolveLoaded();
          } catch (e) {
            log.error("Unable to read table update", e);
            this.fireError(e);
          }
        },
      );
  }

  /**
   * Waits for the first slices, so the plot shows it is loading rather than
   * an empty pie.
   */
  async requestSeriesData(
    request: SeriesDataRequest,
  ): Promise<SeriesDataResult> {
    await this.loaded;
    return super.requestSeriesData(request);
  }

  close(): void {
    this.isClosed = true;
    this.closeTable();
    super.close();
  }
}

export default PieTableSource;
