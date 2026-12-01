import {
  StaticDataSource,
  appendSeriesData,
  createCategoryFormatter,
  createCategoryTicks,
  createGanttSeriesData,
  createRandom,
  ganttSeriesDataFromArrays,
  type Bounds,
  type GanttSeriesData,
  type SeriesDelta,
  type StaticDataSourceOptions,
} from "gigaplot";
import type { StreamableSource } from "./StreamableSource";

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/** Shortest job, so a draw from the tail of the distribution is still a job. */
const MIN_JOB_MS = 60_000;

/** Id of the series of jobs still running, one bar per machine. */
export const RUNNING_SERIES_ID = "running";

/** Id of the series of jobs that failed, whatever their kind. */
export const FAILED_SERIES_ID = "failed";

/** A kind of job, drawn as a series of its own once it completes. */
export interface ClusterJobKind {
  id: string;
  name: string;
}

/** Machines that run the same sort of work. */
export interface ClusterPool {
  /** Prefixes the names of its machines, such as `gpu-0001`. */
  name: string;
  machines: number;
  /** Id of the kind most of its jobs are. */
  kind: string;
  /** Mean length of a job. */
  meanJobMs: number;
  /** Mean time a machine sits idle between jobs. */
  meanGapMs: number;
  /** UTC hours the pool starts jobs in, such as a nightly window. Defaults to all day. */
  hours?: [number, number];
}

export interface ClusterJobsSourceOptions extends StaticDataSourceOptions {
  kinds: ClusterJobKind[];
  pools: ClusterPool[];
  /** Epoch milliseconds the history starts at. */
  startMs: number;
  /** How much history to generate before the first tick. */
  historyMs: number;
  /** How far the clock moves each tick. */
  tickMs: number;
  /** Milliseconds between ticks when running. */
  intervalMs: number;
  /** Fraction of jobs that fail part way through. */
  failureRate: number;
  /** Fraction of jobs of another kind than their pool's. */
  mixRate: number;
  /** Fixed seed keeps demo and e2e output reproducible. */
  seed?: number;
}

interface Machine {
  pool: ClusterPool;
  /** When the current job started, or when the next one will. */
  start: number;
  /** When the current job ends. NaN while idle. */
  end: number;
  kind: string;
  isFailing: boolean;
}

/**
 * A compute cluster's job schedule as a gantt chart: a row per machine, and a
 * bar per job, colored by its kind. Machines are numbered down from the top,
 * row `-i` for machine `i`, and grouped in pools that run different work, so
 * a pool of GPUs runs long training jobs and a nightly pool only runs at
 * night.
 *
 * Ticking runs the clock forward. Each running job is a bar in the `running`
 * series at its machine's index, so every tick updates them all with one
 * `update` delta as they grow. Jobs that finish are appended to the series of
 * their kind, or of failures.
 */
export class ClusterJobsSource
  extends StaticDataSource
  implements StreamableSource
{
  private machines: Machine[] = [];

  private random: () => number;

  private now: number;

  private startMs: number;

  private tickMs: number;

  private intervalMs: number;

  private kindIds: string[];

  private failureRate: number;

  private mixRate: number;

  private timer: ReturnType<typeof setInterval> | undefined;

  /** Jobs finished since the last flush, by series. */
  private finished = new Map<string, [number[], number[], number[]]>();

  constructor(options: ClusterJobsSourceOptions) {
    const machineNames = options.pools.flatMap((pool) =>
      Array.from(
        { length: pool.machines },
        (_unused, i) => `${pool.name}-${String(i + 1).padStart(4, "0")}`,
      ),
    );
    const rowOptions = { reversed: true };
    super(
      [
        ...options.kinds.map(({ id, name }) => ({
          id,
          name,
          type: "gantt" as const,
          data: createGanttSeriesData(),
        })),
        {
          id: RUNNING_SERIES_ID,
          name: "Running",
          type: "gantt",
          data: createGanttSeriesData(),
        },
        {
          id: FAILED_SERIES_ID,
          name: "Failed",
          type: "gantt",
          data: createGanttSeriesData(),
        },
      ],
      {
        yAxisTicks: createCategoryTicks(machineNames, rowOptions),
        yAxisFormatter: createCategoryFormatter(machineNames, rowOptions),
        ...options,
      },
    );
    this.random = createRandom(options.seed ?? 1);
    this.startMs = options.startMs;
    this.now = options.startMs;
    this.tickMs = options.tickMs;
    this.intervalMs = options.intervalMs;
    this.kindIds = options.kinds.map((kind) => kind.id);
    this.failureRate = options.failureRate;
    this.mixRate = options.mixRate;
    options.pools.forEach((pool) => {
      for (let i = 0; i < pool.machines; i += 1) {
        const machine: Machine = {
          pool,
          start: Number.NaN,
          end: Number.NaN,
          kind: pool.kind,
          isFailing: false,
        };
        this.scheduleNext(machine, options.startMs);
        this.machines.push(machine);
      }
    });
    this.advance(options.startMs + options.historyMs);
    this.flush();
  }

  /** Every job, finished or running. */
  getJobCount(): number {
    let count = 0;
    this.seriesData.forEach((data, id) => {
      count +=
        id === RUNNING_SERIES_ID
          ? this.machines.filter((machine) => Number.isFinite(machine.end))
              .length
          : data.length;
    });
    return count;
  }

  /** The next moment at or after `time` the pool starts jobs. */
  private static nextInHours(pool: ClusterPool, time: number): number {
    if (pool.hours == null) {
      return time;
    }
    const [from, to] = pool.hours;
    const day = Math.floor(time / MS_PER_DAY) * MS_PER_DAY;
    const hour = (time - day) / MS_PER_HOUR;
    if (hour >= from && hour < to) {
      return time;
    }
    return (hour < from ? day : day + MS_PER_DAY) + from * MS_PER_HOUR;
  }

  /** An exponential draw with mean `mean`, so most jobs are short. */
  private sample(mean: number): number {
    return -Math.log(1 - this.random()) * mean;
  }

  /** Leaves the machine idle until its next job starts, at or after `after`. */
  private scheduleNext(machine: Machine, after: number): void {
    const { pool } = machine;
    const start = ClusterJobsSource.nextInHours(
      pool,
      after + this.sample(pool.meanGapMs),
    );
    /* eslint-disable no-param-reassign */
    machine.start = start;
    machine.end = Number.NaN;
    machine.kind =
      this.random() < this.mixRate
        ? this.kindIds[Math.floor(this.random() * this.kindIds.length)]
        : pool.kind;
    machine.isFailing = this.random() < this.failureRate;
    /* eslint-enable no-param-reassign */
  }

  private record(seriesId: string, start: number, end: number, row: number) {
    let columns = this.finished.get(seriesId);
    if (columns == null) {
      columns = [[], [], []];
      this.finished.set(seriesId, columns);
    }
    columns[0].push(start);
    columns[1].push(end);
    columns[2].push(row);
  }

  /** Runs every machine's schedule up to `time`. */
  private advance(time: number): void {
    this.now = time;
    this.machines.forEach((machine, index) => {
      for (;;) {
        if (Number.isNaN(machine.end)) {
          if (machine.start > time) {
            return;
          }
          // eslint-disable-next-line no-param-reassign
          machine.end =
            machine.start +
            Math.max(MIN_JOB_MS, this.sample(machine.pool.meanJobMs)) *
              (machine.isFailing ? this.random() : 1);
        }
        if (machine.end > time) {
          return;
        }
        this.record(
          machine.isFailing ? FAILED_SERIES_ID : machine.kind,
          machine.start,
          machine.end,
          -index,
        );
        this.scheduleNext(machine, machine.end);
      }
    });
  }

  private getClusterBounds(): Bounds {
    return {
      xMin: this.startMs,
      xMax: this.now,
      yMin: 0.5 - this.machines.length,
      yMax: 0.5,
    };
  }

  /**
   * Appends the jobs finished since the last flush, and redraws the running
   * jobs up to now, returning the deltas.
   */
  private flush(): SeriesDelta[] {
    const deltas: SeriesDelta[] = [];
    this.finished.forEach(([starts, ends, rows], seriesId) => {
      const appended = ganttSeriesDataFromArrays(starts, ends, rows);
      appendSeriesData(
        this.seriesData.get(seriesId) as GanttSeriesData,
        appended,
      );
      deltas.push({ type: "append", seriesId, data: appended });
    });
    this.finished.clear();

    const running = createGanttSeriesData(this.machines.length);
    this.machines.forEach((machine, index) => {
      const isRunning = Number.isFinite(machine.end);
      running.x[index] = isRunning ? machine.start : Number.NaN;
      running.xEnd[index] = this.now;
      running.y[index] = -index;
    });
    running.length = this.machines.length;
    this.seriesData.set(RUNNING_SERIES_ID, running);
    deltas.push({
      type: "update",
      seriesId: RUNNING_SERIES_ID,
      offset: 0,
      data: running,
    });

    const bounds = this.getClusterBounds();
    this.descriptors.forEach((descriptor) => {
      // eslint-disable-next-line no-param-reassign
      descriptor.bounds = bounds;
    });
    return deltas;
  }

  /** Runs the clock one tick forward. Exposed so tests can drive it without timers. */
  tick(): void {
    this.advance(this.now + this.tickMs);
    const deltas = this.flush();
    this.fireShapeChanged(this.buildShape());
    this.fireDataChanged(deltas);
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

export default ClusterJobsSource;
