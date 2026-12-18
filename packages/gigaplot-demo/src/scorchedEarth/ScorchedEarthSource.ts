import {
  identityDownsampler,
  StaticDataSource,
  type Bounds,
  type SeriesData,
  type StaticSeriesDefinition,
} from "gigaplot";

/**
 * The game's series, each replaced whole as the game moves. Nothing is
 * downsampled, so every replace is complete and the plot applies it without
 * asking for data again.
 */
export class ScorchedEarthSource extends StaticDataSource {
  private bounds: Bounds;

  constructor(series: StaticSeriesDefinition[], bounds: Bounds) {
    super(series, {
      // Square units, so blasts and craters are round on screen
      aspectRatio: 1,
      downsampler: identityDownsampler,
    });
    this.bounds = bounds;
  }

  // Fixed, so the plot never rescales as shells fly and terrain falls away
  protected getBounds(): Bounds {
    return this.bounds;
  }

  /** Replaces the data of each series given, in a single update. */
  replace(updates: ReadonlyMap<string, SeriesData>): void {
    if (updates.size === 0) {
      return;
    }
    updates.forEach((data, seriesId) => this.seriesData.set(seriesId, data));
    this.fireDataChanged(
      Array.from(updates, ([seriesId, data]) => ({
        type: "replace" as const,
        seriesId,
        data,
      })),
    );
  }
}

export default ScorchedEarthSource;
