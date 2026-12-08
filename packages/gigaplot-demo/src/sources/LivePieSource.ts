import { createRandom, PieDataSource } from "gigaplot";
import type { StreamableSource } from "./StreamableSource";

export interface LivePieCategory {
  label: string;
  /** Where the category's value starts. */
  value: number;
  /** Ticks before the category first appears. Defaults to 0, from the start. */
  appearsAt?: number;
}

export interface LivePieSourceOptions {
  seed: number;
  /** Milliseconds between ticks when running. */
  intervalMs: number;
  /** Largest relative change of a value per tick, such as 0.1 for 10%. */
  volatility: number;
}

/** The one series of a live pie. */
export const LIVE_PIE_SERIES_ID = "volume";

/**
 * A pie whose slices change every tick, as the totals of a live table do:
 * each value takes a seeded random walk, and some categories join partway
 * through, so slices grow, shrink, swap places, and arrive.
 */
export class LivePieSource extends PieDataSource implements StreamableSource {
  private categories: LivePieCategory[];

  private values: number[];

  private random: () => number;

  private streamOptions: LivePieSourceOptions;

  private tickCount = 0;

  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    name: string,
    categories: LivePieCategory[],
    options: LivePieSourceOptions,
  ) {
    super([{ id: LIVE_PIE_SERIES_ID, name }]);
    this.categories = categories;
    this.values = categories.map((category) => category.value);
    this.random = createRandom(options.seed);
    this.streamOptions = options;
    this.publish();
  }

  /** Moves every value on by a tick. Exposed so tests can drive it without timers. */
  tick(): void {
    this.tickCount += 1;
    const { volatility } = this.streamOptions;
    this.values = this.values.map((value) =>
      Math.max(1, value * (1 + (this.random() * 2 - 1) * volatility)),
    );
    this.publish();
  }

  private publish(): void {
    const labels: string[] = [];
    const values: number[] = [];
    this.categories.forEach((category, i) => {
      if ((category.appearsAt ?? 0) <= this.tickCount) {
        labels.push(category.label);
        values.push(Math.round(this.values[i]));
      }
    });
    this.setSlices(LIVE_PIE_SERIES_ID, labels, values);
  }

  start(): void {
    if (this.timer == null) {
      this.timer = setInterval(() => this.tick(), this.streamOptions.intervalMs);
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

export default LivePieSource;
