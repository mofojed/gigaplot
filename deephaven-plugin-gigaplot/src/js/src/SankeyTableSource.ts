import type { dh as DhType } from "@deephaven/jsapi-types";
import Log from "@deephaven/log";
import {
  SankeyDataSource,
  type SeriesDataRequest,
  type SeriesDataResult,
} from "gigaplot";
import { toNumber } from "./PieTableSource";

const log = Log.module("deephaven-plugin-gigaplot.SankeyTableSource");

/** The id of a Sankey diagram's one series. */
export const SANKEY_SERIES_ID = "sankey";

/**
 * The columns of the links table `gigaplot.py` sends for a Sankey diagram:
 * the node each link flows from and to, as text, and its total.
 */
export const SANKEY_SOURCE_COLUMN = "__GigaplotSource";
export const SANKEY_TARGET_COLUMN = "__GigaplotTarget";
export const SANKEY_VALUE_COLUMN = "__GigaplotValue";

export interface SankeyTableSourceOptions {
  /** Names the values in tooltips. */
  name: string;
  title?: string | null;
  /** Colors of nodes by name. Others take the theme's colorway in turn. */
  nodeColors?: Readonly<Record<string, string>> | null;
}

/**
 * The links of a Sankey diagram from a Deephaven table, a row per link, as
 * summed on the server. The whole table is subscribed to, which the server
 * keeps to at most `max_links` rows, and every update replaces the links,
 * so a ticking table redraws the diagram live.
 *
 * Takes ownership of the tables it is given, and closes them.
 */
export class SankeyTableSource extends SankeyDataSource {
  private dh: typeof DhType;

  private table: DhType.Table | null = null;

  private subscription: DhType.TableSubscription | null = null;

  private removeListener: (() => void) | null = null;

  private isClosed = false;

  /** Resolves once the first links have arrived. */
  private loaded: Promise<void>;

  private resolveLoaded: () => void = () => {};

  constructor(dh: typeof DhType, options: SankeyTableSourceOptions) {
    super(
      [
        {
          id: SANKEY_SERIES_ID,
          name: options.name,
          style:
            options.nodeColors != null
              ? { nodeColors: options.nodeColors }
              : undefined,
        },
      ],
      { title: options.title ?? undefined },
    );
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

  /** Sets the table of links to draw. */
  setTable(table: DhType.Table | null): void {
    this.closeTable();
    if (this.isClosed) {
      table?.close();
      return;
    }
    if (table == null) {
      return;
    }
    const sourceColumn = table.findColumn(SANKEY_SOURCE_COLUMN);
    const targetColumn = table.findColumn(SANKEY_TARGET_COLUMN);
    const valueColumn = table.findColumn(SANKEY_VALUE_COLUMN);
    const subscription = table.subscribe([
      sourceColumn,
      targetColumn,
      valueColumn,
    ]);
    this.table = table;
    this.subscription = subscription;
    this.removeListener =
      subscription.addEventListener<DhType.SubscriptionTableData>(
        this.dh.Table.EVENT_UPDATED,
        (event) => {
          try {
            const data = event.detail;
            const sources: string[] = [];
            const targets: string[] = [];
            const values: number[] = [];
            // Bounded by `size`: the JS API's row set iterators have no
            // `hasNext` from deephaven-core 43, and report `done` wrongly before
            const iterator = data.fullIndex.iterator();
            for (let i = 0; i < data.fullIndex.size; i += 1) {
              const key = iterator.next().value;
              sources.push(String(data.getData(key, sourceColumn)));
              targets.push(String(data.getData(key, targetColumn)));
              values.push(toNumber(data.getData(key, valueColumn)));
            }
            this.setLinks(SANKEY_SERIES_ID, sources, targets, values);
            this.resolveLoaded();
          } catch (e) {
            log.error("Unable to read table update", e);
            this.fireError(e);
          }
        },
      );
  }

  /**
   * Waits for the first links, so the plot shows it is loading rather than
   * an empty diagram.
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

export default SankeyTableSource;
