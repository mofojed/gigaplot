import {
  createRandom,
  seriesDataFromArrays,
  StaticDataSource,
  type Bounds,
  type SeriesData,
} from "gigaplot";
import type { StreamableSource } from "./StreamableSource";

export interface MovingPointsSourceOptions {
  seed: number;
  /** Points in the scatter series. */
  pointCount: number;
  /** Points along the line series. */
  linePointCount: number;
  /** Milliseconds between ticks when running. */
  intervalMs: number;
}

export const MOVING_POINTS_SERIES_ID = "points";

export const MOVING_LINE_SERIES_ID = "wave";

/** Everything stays inside this box, so the plot never rescales. */
const BOUNDS: Bounds = { xMin: 0, xMax: 10, yMin: 0, yMax: 10 };

/**
 * A scatter of points that gather around new clusters, and a wave that
 * changes shape, every tick. Each tick replaces every point, so a plot
 * animating its updates shows them moving rather than jumping.
 */
export class MovingPointsSource
  extends StaticDataSource
  implements StreamableSource
{
  private random: () => number;

  private streamOptions: MovingPointsSourceOptions;

  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: MovingPointsSourceOptions) {
    const random = createRandom(options.seed);
    super(
      [
        {
          id: MOVING_POINTS_SERIES_ID,
          name: "Points",
          type: "scatter",
          style: { pointSize: 6 },
          data: MovingPointsSource.clusterPoints(random, options.pointCount),
        },
        {
          id: MOVING_LINE_SERIES_ID,
          name: "Wave",
          type: "line",
          style: { lineWidth: 2 },
          data: MovingPointsSource.wave(random, options.linePointCount),
        },
      ],
      { title: "Moving points", xAxisLabel: "x", yAxisLabel: "y" },
    );
    this.random = random;
    this.streamOptions = options;
  }

  /** Points scattered around a few randomly placed clusters. */
  private static clusterPoints(
    random: () => number,
    count: number,
  ): SeriesData {
    const centers = Array.from({ length: 3 }, () => ({
      x: 2 + random() * 6,
      y: 2 + random() * 6,
    }));
    const x: number[] = [];
    const y: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const center = centers[i % centers.length];
      // The mean of two uniforms keeps points nearer their center
      x.push(center.x + (random() + random() - 1) * 1.5);
      y.push(center.y + (random() + random() - 1) * 1.5);
    }
    return seriesDataFromArrays(x, y);
  }

  /** A sine wave of random amplitude, frequency, and phase across the plot. */
  private static wave(random: () => number, count: number): SeriesData {
    const amplitude = 1 + random() * 3;
    const frequency = 0.3 + random() * 0.9;
    const phase = random() * Math.PI * 2;
    const x: number[] = [];
    const y: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const at = (i / Math.max(1, count - 1)) * BOUNDS.xMax;
      x.push(at);
      y.push(5 + amplitude * Math.sin(at * frequency + phase));
    }
    return seriesDataFromArrays(x, y);
  }

  protected getBounds(): Bounds {
    return BOUNDS;
  }

  /** Moves every point. Exposed so tests can drive it without timers. */
  tick(): void {
    const { pointCount, linePointCount } = this.streamOptions;
    const points = MovingPointsSource.clusterPoints(this.random, pointCount);
    const wave = MovingPointsSource.wave(this.random, linePointCount);
    this.seriesData.set(MOVING_POINTS_SERIES_ID, points);
    this.seriesData.set(MOVING_LINE_SERIES_ID, wave);
    this.fireDataChanged([
      { type: "replace", seriesId: MOVING_POINTS_SERIES_ID, data: points },
      { type: "replace", seriesId: MOVING_LINE_SERIES_ID, data: wave },
    ]);
  }

  start(): void {
    if (this.timer == null) {
      this.timer = setInterval(
        () => this.tick(),
        this.streamOptions.intervalMs,
      );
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

export default MovingPointsSource;
