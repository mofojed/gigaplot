import {
  ChoroplethDataSource,
  type AxisValueFormatter,
  type SeriesDataRequest,
  type SeriesDataResult,
  createRegionGeometry,
  type RegionGeometry,
  type SeriesStyle,
  type StaticDataSourceOptions,
} from "gigaplot";
import type { StreamableSource } from "./StreamableSource";

export interface LiveChoroplethLayer {
  id: string;
  name: string;
  style?: SeriesStyle;
  valueFormatter?: AxisValueFormatter;
}

/** A layer's regions and their starting values, once loaded. */
export interface LoadedChoroplethLayer {
  id: string;
  geometry: RegionGeometry;
  values: ArrayLike<number>;
}

export interface LiveChoroplethSourceOptions extends StaticDataSourceOptions {
  /** Loads each layer's regions, such as from a map fetched on demand. */
  load: () => Promise<LoadedChoroplethLayer[]>;
  /**
   * Moves a layer's values on by a tick, in place. Returns false if they did
   * not change, such as for a layer of outlines only.
   */
  advance: (layerId: string, values: Float64Array, tick: number) => boolean;
  /** Milliseconds between ticks when running. */
  intervalMs: number;
}

/**
 * A choropleth whose regions load after it is made, and whose values tick
 * when started. Until its regions load it has none, so a plot of it shows
 * its axes, then fits the regions once they arrive.
 *
 * Each tick sets every value of each layer that changed with one
 * `setValues`, as a live feed would.
 */
export class LiveChoroplethSource
  extends ChoroplethDataSource
  implements StreamableSource
{
  /** Resolves once the regions have loaded. */
  readonly ready: Promise<void>;

  private layerIds: string[];

  private advanceValues: LiveChoroplethSourceOptions["advance"];

  private intervalMs: number;

  private tickCount = 0;

  private isLoaded = false;

  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    layers: LiveChoroplethLayer[],
    { load, advance, intervalMs, ...options }: LiveChoroplethSourceOptions,
  ) {
    const empty = createRegionGeometry([]);
    super(
      layers.map((layer) => ({ ...layer, geometry: empty })),
      options,
    );
    this.layerIds = layers.map((layer) => layer.id);
    this.advanceValues = advance;
    this.intervalMs = intervalMs;
    this.ready = load().then(
      (loaded) => {
        // Even if closed: the demo closes a source when it remounts a plot,
        // and plots the same source again
        loaded.forEach(({ id, geometry, values }) =>
          this.setGeometry(id, geometry, values),
        );
        this.isLoaded = true;
      },
      (error: unknown) => this.fireError(error),
    );
  }

  /** Waits for the regions, so the plot shows it is loading until they arrive. */
  async requestSeriesData(
    request: SeriesDataRequest,
  ): Promise<SeriesDataResult> {
    await this.ready;
    return super.requestSeriesData(request);
  }

  /** Moves every layer on by a tick. Exposed so tests can drive it without timers. */
  tick(): void {
    if (!this.isLoaded) {
      return;
    }
    this.tickCount += 1;
    this.layerIds.forEach((id) => {
      const values = this.getValues(id).slice();
      if (this.advanceValues(id, values, this.tickCount)) {
        this.setValues(id, values);
      }
    });
  }

  start(): void {
    if (this.timer == null) {
      this.timer = setInterval(() => this.tick(), this.intervalMs);
    }
  }

  stop(): void {
    if (this.timer != null) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  isRunning(): boolean {
    return this.timer != null;
  }

  close(): void {
    this.stop();
    super.close();
  }
}

export default LiveChoroplethSource;
