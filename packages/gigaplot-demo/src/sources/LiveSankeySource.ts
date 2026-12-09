import { createRandom, SankeyDataSource } from "gigaplot";
import type { StreamableSource } from "./StreamableSource";

export interface LiveSankeyLink {
  source: string;
  target: string;
  /** Where the link's value starts. */
  value: number;
  /** Ticks before the link first appears. Defaults to 0, from the start. */
  appearsAt?: number;
}

export interface LiveSankeySourceOptions {
  seed: number;
  /** Milliseconds between ticks when running. */
  intervalMs: number;
  /** Largest relative change of a value per tick, such as 0.1 for 10%. */
  volatility: number;
}

/** The one series of a live Sankey diagram. */
export const LIVE_SANKEY_SERIES_ID = "flow";

/**
 * A Sankey diagram whose links change every tick, as the totals of a live
 * table do: each value takes a seeded random walk, and some links join
 * partway through, so nodes grow, shrink, move, and arrive.
 */
export class LiveSankeySource
  extends SankeyDataSource
  implements StreamableSource
{
  private links: LiveSankeyLink[];

  private values: number[];

  private random: () => number;

  private streamOptions: LiveSankeySourceOptions;

  private tickCount = 0;

  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    name: string,
    links: LiveSankeyLink[],
    options: LiveSankeySourceOptions,
  ) {
    super([{ id: LIVE_SANKEY_SERIES_ID, name }]);
    this.links = links;
    this.values = links.map((link) => link.value);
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
    const sources: string[] = [];
    const targets: string[] = [];
    const values: number[] = [];
    this.links.forEach((link, i) => {
      if ((link.appearsAt ?? 0) <= this.tickCount) {
        sources.push(link.source);
        targets.push(link.target);
        values.push(Math.round(this.values[i]));
      }
    });
    this.setLinks(LIVE_SANKEY_SERIES_ID, sources, targets, values);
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

export default LiveSankeySource;
