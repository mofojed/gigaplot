import {
  createRandom,
  type Bounds,
  type SeriesData,
  type StaticSeriesDefinition,
} from "gigaplot";
import { ScorchedEarthSource } from "./ScorchedEarthSource";

/** The battlefield, in meters, which the plot shows at home. */
export const WORLD: Bounds = { xMin: 0, xMax: 1000, yMin: 0, yMax: 560 };

// Ground runs well past the world, so a plot wider or taller than the world
// still shows ground to its edges
const TERRAIN_X_MIN = -1000;
const TERRAIN_X_MAX = 2000;
const TERRAIN_STEP = 2;
const TERRAIN_BASE = -2000;
/** Craters never dig below this, so there is always ground to land on. */
const GROUND_MIN = 4;

/** Downward acceleration of shells and falling tanks, in m/s². */
export const GRAVITY = 200;
/** Speed of a shell fired at full power, in m/s. */
export const MAX_SPEED = 500;
/** How far from the barrel a click must be for full power, in meters. */
export const MAX_AIM_DISTANCE = 320;
export const BLAST_RADIUS = 40;
/** Damage to a tank at the center of a blast. Tanks start with 100. */
const MAX_DAMAGE = 70;
/** Tanks whose center is closer than this to a blast take damage. */
const BLAST_REACH = BLAST_RADIUS + 14;
/** Strongest sideways acceleration the wind gives a shell, in m/s². */
export const WIND_MAX = 40;
/** Falls shorter than this do no damage, in meters. */
const SAFE_FALL = 12;
const FALL_DAMAGE_PER_METER = 0.5;

/** Physics steps this long, however long a frame is, so shells never tunnel. */
const SUBSTEP_SECONDS = 1 / 240;
/** A frame after a stall is clamped to this, so shells do not jump. */
const MAX_FRAME_SECONDS = 1 / 20;
/** Every this many steps, the shell's position is added to its trail. */
const TRAIL_STEPS = 4;
/** Shells this far outside the plot are lost, in meters. */
const LOST_MARGIN = 100;
const MAX_FLIGHT_SECONDS = 20;

const BLAST_GROW_SECONDS = 0.15;
const BLAST_HOLD_SECONDS = 0.3;
const BLAST_SECONDS = 0.6;
const BLAST_POINTS = 41;

const TANK_HALF_WIDTH = 18;
const TANK_HEIGHT = 20;
/** Height of the turret's center, where the barrel pivots. */
const PIVOT_HEIGHT = 12;
const TURRET_RADIUS = 8;
const BARREL_LENGTH = 24;

export const PLAYERS: readonly { name: string; color: string }[] = [
  { name: "Red", color: "#ff6b5b" },
  { name: "Blue", color: "#5bc0ff" },
  { name: "Gold", color: "#ffd166" },
];

export const SERIES_IDS = {
  terrain: "terrain",
  barrels: "barrels",
  aim: "aim",
  trail: "trail",
  shell: "shell",
  blast: "blast",
} as const;

export function getTankSeriesId(index: number): string {
  return `tank-${index}`;
}

export type GamePhase = "aiming" | "flying" | "exploding" | "settling" | "over";

/** A heightmap: the ground's height at evenly spaced x. */
export interface Terrain {
  x0: number;
  step: number;
  heights: Float64Array;
}

interface Tank {
  name: string;
  color: string;
  x: number;
  /** Height of the bottom of the tracks. */
  y: number;
  /** Radians above the +x axis the barrel points, from 0 to π. */
  angle: number;
  health: number;
  isAlive: boolean;
  /** Falling speed, and where the fall started, while the ground drops away. */
  vy: number;
  fallFrom?: number;
}

interface Shell {
  owner: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  steps: number;
}

export interface Aim {
  /** Degrees above the +x axis, from 0 to 180. */
  angle: number;
  /** From 0 to 1. */
  power: number;
}

export interface TankSnapshot {
  name: string;
  color: string;
  health: number;
  isAlive: boolean;
}

/** What the page shows beside the plot. Replaced whenever any of it changes. */
export interface GameSnapshot {
  phase: GamePhase;
  /** Index of the player whose turn it is. */
  turn: number;
  tanks: readonly TankSnapshot[];
  /** Sideways acceleration of shells this turn, in m/s², positive to the right. */
  wind: number;
  aim?: Aim;
  message: string;
  /** Name of the last tank standing, or null for a draw, once the game is over. */
  winner?: string | null;
  shots: number;
}

function createData(length: number, withBase = false): SeriesData {
  return {
    x: new Float64Array(length),
    y: new Float64Array(length),
    ...(withBase ? { base: new Float64Array(length) } : {}),
    length,
  };
}

/** Rolling hills from a few sine waves of random size, length, and phase. */
export function generateTerrain(random: () => number): Terrain {
  const count = Math.round((TERRAIN_X_MAX - TERRAIN_X_MIN) / TERRAIN_STEP) + 1;
  const waves = [
    { amplitude: 80, wavelength: 900 },
    { amplitude: 45, wavelength: 380 },
    { amplitude: 20, wavelength: 170 },
    { amplitude: 6, wavelength: 55 },
  ].map(({ amplitude, wavelength }) => ({
    amplitude: amplitude * (0.6 + random() * 0.8),
    wavelength: wavelength * (0.8 + random() * 0.4),
    phase: random() * Math.PI * 2,
  }));
  const heights = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const x = TERRAIN_X_MIN + i * TERRAIN_STEP;
    let height = 190;
    waves.forEach(({ amplitude, wavelength, phase }) => {
      height += amplitude * Math.sin((2 * Math.PI * x) / wavelength + phase);
    });
    // Squashed rather than clamped below the floor, so valleys stay rounded
    const floor = 60;
    heights[i] = Math.min(
      400,
      height < floor ? floor - (floor - height) * 0.3 : height,
    );
  }
  return { x0: TERRAIN_X_MIN, step: TERRAIN_STEP, heights };
}

/** The ground's height at `x`, or NaN off the ends of the terrain. */
export function heightAt(terrain: Terrain, x: number): number {
  const { x0, step, heights } = terrain;
  const at = (x - x0) / step;
  if (!(at >= 0 && at <= heights.length - 1)) {
    return Number.NaN;
  }
  const i = Math.min(Math.floor(at), heights.length - 2);
  const t = at - i;
  return heights[i] * (1 - t) + heights[i + 1] * t;
}

/**
 * Blasts a circle out of the ground. Ground above the circle falls into the
 * hole, as a heightmap has no overhangs, so each column loses the part of it
 * the circle covers.
 */
export function carveCrater(
  terrain: Terrain,
  cx: number,
  cy: number,
  radius: number,
): void {
  const { x0, step, heights } = terrain;
  const first = Math.max(0, Math.ceil((cx - radius - x0) / step));
  const last = Math.min(
    heights.length - 1,
    Math.floor((cx + radius - x0) / step),
  );
  for (let i = first; i <= last; i += 1) {
    const dx = x0 + i * step - cx;
    const half = Math.sqrt(Math.max(0, radius * radius - dx * dx));
    const bottom = cy - half;
    const height = heights[i];
    if (height > bottom) {
      const removed = Math.min(height, cy + half) - bottom;
      heights[i] = Math.max(GROUND_MIN, height - removed);
    }
  }
}

/** Damage to a tank whose center is `distance` from a blast. */
export function blastDamage(distance: number): number {
  return distance >= BLAST_REACH
    ? 0
    : Math.round(MAX_DAMAGE * (1 - distance / BLAST_REACH));
}

/** Levels the ground under a tank, so it sits flat, easing back into the hills around it. */
function flattenUnder(terrain: Terrain, x: number): number {
  const height = heightAt(terrain, x);
  const { x0, step, heights } = terrain;
  const pad = TANK_HALF_WIDTH + 4;
  const ramp = 30;
  const first = Math.max(0, Math.ceil((x - pad - ramp - x0) / step));
  const last = Math.min(
    heights.length - 1,
    Math.floor((x + pad + ramp - x0) / step),
  );
  for (let i = first; i <= last; i += 1) {
    const t = Math.max(0, Math.abs(x0 + i * step - x) - pad) / ramp;
    heights[i] = height * (1 - t) + heights[i] * t;
  }
  return height;
}

/**
 * Scorched Earth: tanks take turns lobbing shells at each other over hills,
 * pushed by the wind, and every blast digs a crater the tanks fall into.
 *
 * The game draws itself into a {@link ScorchedEarthSource}, replacing the
 * series that changed once per {@link step}. Call {@link start} to step it
 * every animation frame, or {@link step} directly in tests.
 */
export class ScorchedEarthGame {
  readonly source: ScorchedEarthSource;

  private seed: number;

  private random: () => number;

  private terrain: Terrain;

  private tanks: Tank[];

  private turn = 0;

  private phase: GamePhase = "aiming";

  private wind = 0;

  private aim: Aim | undefined;

  private isAimShown = false;

  private shell: Shell | undefined;

  private trail: { x: number[]; y: number[] } = { x: [], y: [] };

  private blast: { x: number; y: number; age: number } | undefined;

  private message = "";

  private winner: string | null | undefined;

  private shots = 0;

  private visible: Bounds = WORLD;

  private dirty = new Set<string>();

  private snapshot!: GameSnapshot;

  private listeners = new Set<() => void>();

  private frame: number | undefined;

  private lastFrameTime: number | undefined;

  constructor(seed = 1) {
    this.seed = seed;
    this.random = createRandom(seed);
    this.terrain = generateTerrain(this.random);
    this.tanks = this.placeTanks();
    this.beginGame();
    this.source = new ScorchedEarthSource(this.buildSeries(), WORLD);
    this.dirty.clear();
  }

  /** The state shown beside the plot. The same object until something changes. */
  getSnapshot = (): GameSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Starts a new game on new ground. */
  newGame(): void {
    this.seed += 1;
    this.random = createRandom(this.seed);
    this.terrain = generateTerrain(this.random);
    this.tanks = this.placeTanks();
    this.shell = undefined;
    this.blast = undefined;
    this.trail = { x: [], y: [] };
    this.isAimShown = false;
    this.beginGame();
    this.markAllDirty();
    this.flush();
  }

  /** Where a tank's barrel pivots, which shots are aimed from. */
  getTankPivot(index: number): { x: number; y: number } {
    return ScorchedEarthGame.getPivot(this.tanks[index]);
  }

  /** The region the plot shows, in meters. Shells that leave it are lost. */
  setVisibleBounds(bounds: Bounds): void {
    this.visible = bounds;
  }

  /** Points the current tank's barrel at a spot, and shows the shot it would fire. */
  aimAt(x: number, y: number): void {
    if (this.phase !== "aiming") {
      return;
    }
    const tank = this.tanks[this.turn];
    const pivot = ScorchedEarthGame.getPivot(tank);
    const dx = x - pivot.x;
    // Barrels never point into the ground
    const dy = Math.max(0, y - pivot.y);
    tank.angle = Math.atan2(dy, dx);
    this.aim = {
      angle: (tank.angle * 180) / Math.PI,
      power: Math.min(1, Math.hypot(dx, dy) / MAX_AIM_DISTANCE),
    };
    this.isAimShown = true;
    this.dirty.add(SERIES_IDS.barrels);
    this.dirty.add(SERIES_IDS.aim);
    this.publish();
    this.flush();
  }

  hideAim(): void {
    if (!this.isAimShown) {
      return;
    }
    this.isAimShown = false;
    this.dirty.add(SERIES_IDS.aim);
    this.flush();
  }

  /**
   * Fires the current tank's shell at a spot: in its direction from the
   * barrel, harder the farther away it is. Ignored unless it is a tank's
   * turn to aim.
   */
  fire(x: number, y: number): boolean {
    if (this.phase !== "aiming") {
      return false;
    }
    this.aimAt(x, y);
    const tank = this.tanks[this.turn];
    const { power } = this.aim ?? { power: 0 };
    const pivot = ScorchedEarthGame.getPivot(tank);
    const direction = { x: Math.cos(tank.angle), y: Math.sin(tank.angle) };
    const speed = power * MAX_SPEED;
    this.shell = {
      owner: this.turn,
      x: pivot.x + direction.x * BARREL_LENGTH,
      y: pivot.y + direction.y * BARREL_LENGTH,
      vx: direction.x * speed,
      vy: direction.y * speed,
      age: 0,
      steps: 0,
    };
    this.trail = { x: [this.shell.x], y: [this.shell.y] };
    this.isAimShown = false;
    this.phase = "flying";
    this.shots += 1;
    this.message = `${tank.name} fires at ${Math.round(
      this.aim?.angle ?? 0,
    )}° with ${Math.round(power * 100)}% power`;
    this.dirty.add(SERIES_IDS.aim);
    this.dirty.add(SERIES_IDS.shell);
    this.dirty.add(SERIES_IDS.trail);
    this.publish();
    this.flush();
    return true;
  }

  /** Moves the game on by `seconds`, and draws what changed. */
  step(seconds: number): void {
    const elapsed = Math.min(Math.max(seconds, 0), MAX_FRAME_SECONDS);
    if (this.phase === "flying") {
      this.flyShell(elapsed);
    } else if (this.phase === "exploding") {
      this.growBlast(elapsed);
    } else if (this.phase === "settling") {
      this.settleTanks(elapsed);
    }
    this.flush();
  }

  /** Steps the game every animation frame until {@link stop}. */
  start(): void {
    if (this.frame != null) {
      return;
    }
    const tick = (time: number) => {
      if (this.lastFrameTime != null) {
        this.step((time - this.lastFrameTime) / 1000);
      }
      this.lastFrameTime = time;
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.frame != null) {
      cancelAnimationFrame(this.frame);
    }
    this.frame = undefined;
    this.lastFrameTime = undefined;
  }

  close(): void {
    this.stop();
    this.listeners.clear();
    this.source.close();
  }

  private static getPivot(tank: Tank): { x: number; y: number } {
    return { x: tank.x, y: tank.y + PIVOT_HEIGHT };
  }

  /** Spreads the tanks across the world, one to each slice of it. */
  private placeTanks(): Tank[] {
    const width = WORLD.xMax - WORLD.xMin;
    const slice = width / PLAYERS.length;
    const middle = (WORLD.xMin + WORLD.xMax) / 2;
    return PLAYERS.map(({ name, color }, index) => {
      const x =
        WORLD.xMin +
        slice * (index + 0.5) +
        (this.random() - 0.5) * slice * 0.4;
      return {
        name,
        color,
        x,
        y: flattenUnder(this.terrain, x),
        angle: x < middle ? Math.PI / 4 : (Math.PI * 3) / 4,
        health: 100,
        isAlive: true,
        vy: 0,
      };
    });
  }

  private beginGame(): void {
    this.turn = 0;
    this.phase = "aiming";
    this.wind = this.pickWind();
    this.aim = undefined;
    this.winner = undefined;
    this.shots = 0;
    this.message = `${this.tanks[0].name} goes first`;
    this.publish();
  }

  private pickWind(): number {
    return Math.round((this.random() * 2 - 1) * WIND_MAX);
  }

  private flyShell(seconds: number): void {
    const { shell } = this;
    if (shell == null) {
      return;
    }
    const steps = Math.max(1, Math.ceil(seconds / SUBSTEP_SECONDS));
    const dt = seconds / steps;
    for (let i = 0; i < steps; i += 1) {
      shell.vx += this.wind * dt;
      shell.vy -= GRAVITY * dt;
      shell.x += shell.vx * dt;
      shell.y += shell.vy * dt;
      shell.age += dt;
      shell.steps += 1;
      if (shell.steps % TRAIL_STEPS === 0) {
        this.trail.x.push(shell.x);
        this.trail.y.push(shell.y);
      }
      const ground = heightAt(this.terrain, shell.x);
      const hitTank = this.tanks.some(
        (tank) =>
          tank.isAlive &&
          Math.abs(shell.x - tank.x) <= TANK_HALF_WIDTH &&
          shell.y >= tank.y &&
          shell.y <= tank.y + TANK_HEIGHT,
      );
      if (hitTank || shell.y <= ground) {
        this.trail.x.push(shell.x);
        this.trail.y.push(shell.y);
        this.detonate(shell.x, shell.y);
        break;
      }
      if (this.isLost(shell)) {
        this.shell = undefined;
        this.message = `${this.tanks[shell.owner].name}'s shell sails off the map`;
        this.phase = "settling";
        this.publish();
        break;
      }
    }
    this.dirty.add(SERIES_IDS.shell);
    this.dirty.add(SERIES_IDS.trail);
  }

  private isLost(shell: Shell): boolean {
    const { visible } = this;
    return (
      Number.isNaN(heightAt(this.terrain, shell.x)) ||
      shell.x < visible.xMin - LOST_MARGIN ||
      shell.x > visible.xMax + LOST_MARGIN ||
      shell.y < visible.yMin - LOST_MARGIN ||
      shell.age > MAX_FLIGHT_SECONDS
    );
  }

  private detonate(x: number, y: number): void {
    const shooter = this.tanks[this.shell?.owner ?? this.turn];
    this.shell = undefined;
    carveCrater(this.terrain, x, y, BLAST_RADIUS);
    const hits: string[] = [];
    this.tanks.forEach((tank) => {
      if (!tank.isAlive) {
        return;
      }
      const damage = blastDamage(
        Math.hypot(tank.x - x, tank.y + TANK_HEIGHT / 2 - y),
      );
      if (damage > 0) {
        tank.health = Math.max(0, tank.health - damage);
        hits.push(`${tank === shooter ? "itself" : tank.name} for ${damage}`);
      }
    });
    this.message =
      hits.length > 0
        ? `${shooter.name} hits ${hits.join(" and ")}`
        : `${shooter.name} misses`;
    this.blast = { x, y, age: 0 };
    this.phase = "exploding";
    this.dirty.add(SERIES_IDS.terrain);
    this.dirty.add(SERIES_IDS.blast);
    this.publish();
  }

  private growBlast(seconds: number): void {
    const { blast } = this;
    if (blast == null) {
      return;
    }
    blast.age += seconds;
    if (blast.age >= BLAST_SECONDS) {
      this.blast = undefined;
      this.phase = "settling";
    }
    this.dirty.add(SERIES_IDS.blast);
  }

  /** Drops tanks whose ground was blasted away, then ends the turn once all land. */
  private settleTanks(seconds: number): void {
    let isFalling = false;
    this.tanks.forEach((tank, index) => {
      if (!tank.isAlive) {
        return;
      }
      const ground = heightAt(this.terrain, tank.x);
      if (tank.y <= ground) {
        tank.y = ground;
        return;
      }
      tank.fallFrom ??= tank.y;
      tank.vy -= GRAVITY * seconds;
      tank.y += tank.vy * seconds;
      if (tank.y <= ground) {
        const fall = tank.fallFrom - ground;
        tank.health = Math.max(
          0,
          tank.health -
            Math.round(Math.max(0, fall - SAFE_FALL) * FALL_DAMAGE_PER_METER),
        );
        tank.y = ground;
        tank.vy = 0;
        tank.fallFrom = undefined;
      } else {
        isFalling = true;
      }
      this.dirty.add(getTankSeriesId(index));
      this.dirty.add(SERIES_IDS.barrels);
    });
    if (!isFalling) {
      this.endTurn();
    }
  }

  private endTurn(): void {
    const destroyed: string[] = [];
    this.tanks.forEach((tank, index) => {
      if (tank.isAlive && tank.health <= 0) {
        tank.isAlive = false;
        destroyed.push(tank.name);
        this.dirty.add(getTankSeriesId(index));
        this.dirty.add(SERIES_IDS.barrels);
      }
    });
    if (destroyed.length > 0) {
      this.message += `. ${destroyed.join(" and ")} ${
        destroyed.length > 1 ? "are" : "is"
      } destroyed`;
    }
    const alive = this.tanks.filter((tank) => tank.isAlive);
    if (alive.length <= 1) {
      this.phase = "over";
      this.winner = alive[0]?.name ?? null;
      this.publish();
      return;
    }
    do {
      this.turn = (this.turn + 1) % this.tanks.length;
    } while (!this.tanks[this.turn].isAlive);
    this.wind = this.pickWind();
    this.aim = undefined;
    this.phase = "aiming";
    this.publish();
  }

  private publish(): void {
    this.snapshot = {
      phase: this.phase,
      turn: this.turn,
      tanks: this.tanks.map(({ name, color, health, isAlive }) => ({
        name,
        color,
        health,
        isAlive,
      })),
      wind: this.wind,
      aim: this.aim,
      message: this.message,
      winner: this.winner,
      shots: this.shots,
    };
    this.listeners.forEach((listener) => listener());
  }

  private markAllDirty(): void {
    Object.values(SERIES_IDS).forEach((id) => this.dirty.add(id));
    this.tanks.forEach((_tank, index) =>
      this.dirty.add(getTankSeriesId(index)),
    );
  }

  /** Sends the series that changed to the plot in one update. */
  private flush(): void {
    if (this.dirty.size === 0) {
      return;
    }
    const updates = new Map<string, SeriesData>();
    this.dirty.forEach((id) => updates.set(id, this.getSeriesData(id)));
    this.dirty.clear();
    this.source.replace(updates);
  }

  private getSeriesData(id: string): SeriesData {
    switch (id) {
      case SERIES_IDS.terrain:
        return this.getTerrainData();
      case SERIES_IDS.barrels:
        return this.getBarrelsData();
      case SERIES_IDS.aim:
        return this.getAimData();
      case SERIES_IDS.trail:
        return this.getTrailData();
      case SERIES_IDS.shell:
        return this.getShellData();
      case SERIES_IDS.blast:
        return this.getBlastData();
      default:
        return ScorchedEarthGame.getTankData(
          this.tanks[Number(id.slice("tank-".length))],
        );
    }
  }

  /** Every series, in the order the legend lists them. */
  private buildSeries(): StaticSeriesDefinition[] {
    return [
      {
        id: SERIES_IDS.terrain,
        name: "Terrain",
        type: "area",
        style: {
          color: "#7cc35a",
          lineWidth: 3,
          fill: {
            type: "linear",
            stops: [
              { offset: 0.2, color: "#9a7650" },
              { offset: 1, color: "#3a2a1c" },
            ],
          },
        },
        data: this.getTerrainData(),
      },
      ...this.tanks.map((tank, index) => ({
        id: getTankSeriesId(index),
        name: tank.name,
        type: "area" as const,
        style: { color: tank.color, lineWidth: 1, fill: tank.color },
        data: ScorchedEarthGame.getTankData(tank),
      })),
      {
        id: SERIES_IDS.barrels,
        name: "Barrels",
        type: "line",
        style: { color: "#c8c8c8", lineWidth: 4 },
        data: this.getBarrelsData(),
      },
      {
        id: SERIES_IDS.aim,
        name: "Aim",
        type: "line",
        style: { color: "rgba(255, 255, 255, 0.5)", lineWidth: 1.5 },
        data: this.getAimData(),
      },
      {
        id: SERIES_IDS.trail,
        name: "Trail",
        type: "line",
        style: { color: "rgba(255, 255, 255, 0.35)", lineWidth: 1.5 },
        data: this.getTrailData(),
      },
      {
        id: SERIES_IDS.shell,
        name: "Shell",
        type: "scatter",
        style: { color: "#ffffff", pointSize: 7 },
        data: this.getShellData(),
      },
      {
        id: SERIES_IDS.blast,
        name: "Blast",
        type: "area",
        style: {
          color: "#ffd23f",
          lineWidth: 2,
          fill: "rgba(255, 120, 30, 0.9)",
        },
        data: this.getBlastData(),
      },
    ];
  }

  private getTerrainData(): SeriesData {
    const { x0, step, heights } = this.terrain;
    const data = createData(heights.length, true);
    for (let i = 0; i < heights.length; i += 1) {
      data.x[i] = x0 + i * step;
      data.y[i] = heights[i];
      // Below the bottom of any plot, so the ground fills it
      (data.base as Float64Array)[i] = TERRAIN_BASE;
    }
    return data;
  }

  /** A hull with sloped ends and a domed turret, filled between its top and tracks. */
  private static getTankData(tank: Tank): SeriesData {
    if (!tank.isAlive) {
      return createData(0, true);
    }
    const count = TANK_HALF_WIDTH * 2 + 1;
    const data = createData(count, true);
    const base = data.base as Float64Array;
    for (let i = 0; i < count; i += 1) {
      const dx = i - TANK_HALF_WIDTH;
      const edge = Math.max(0, Math.abs(dx) - (TANK_HALF_WIDTH - 4));
      let top = PIVOT_HEIGHT - 2 - edge * 0.75;
      if (Math.abs(dx) <= TURRET_RADIUS) {
        top = Math.max(
          top,
          PIVOT_HEIGHT + Math.sqrt(TURRET_RADIUS ** 2 - dx * dx),
        );
      }
      data.x[i] = tank.x + dx;
      data.y[i] = tank.y + top;
      base[i] = tank.y + edge * 0.5;
    }
    return data;
  }

  /** Every living tank's barrel, with gaps between them. */
  private getBarrelsData(): SeriesData {
    const alive = this.tanks.filter((tank) => tank.isAlive);
    const data = createData(alive.length * 3);
    alive.forEach((tank, index) => {
      const pivot = ScorchedEarthGame.getPivot(tank);
      const at = index * 3;
      data.x[at] = pivot.x;
      data.y[at] = pivot.y;
      data.x[at + 1] = pivot.x + Math.cos(tank.angle) * BARREL_LENGTH;
      data.y[at + 1] = pivot.y + Math.sin(tank.angle) * BARREL_LENGTH;
      data.x[at + 2] = Number.NaN;
      data.y[at + 2] = Number.NaN;
    });
    return data;
  }

  /** From the barrel to the spot aimed at, as long as the shot is strong. */
  private getAimData(): SeriesData {
    const { aim } = this;
    if (!this.isAimShown || this.phase !== "aiming" || aim == null) {
      return createData(0);
    }
    const tank = this.tanks[this.turn];
    const pivot = ScorchedEarthGame.getPivot(tank);
    const length = BARREL_LENGTH + aim.power * MAX_AIM_DISTANCE;
    const data = createData(2);
    data.x[0] = pivot.x + Math.cos(tank.angle) * BARREL_LENGTH;
    data.y[0] = pivot.y + Math.sin(tank.angle) * BARREL_LENGTH;
    data.x[1] = pivot.x + Math.cos(tank.angle) * length;
    data.y[1] = pivot.y + Math.sin(tank.angle) * length;
    return data;
  }

  private getTrailData(): SeriesData {
    const { x, y } = this.trail;
    const data = createData(x.length);
    data.x.set(x);
    data.y.set(y);
    return data;
  }

  private getShellData(): SeriesData {
    const { shell } = this;
    if (shell == null) {
      return createData(0);
    }
    const data = createData(1);
    data.x[0] = shell.x;
    data.y[0] = shell.y;
    return data;
  }

  /** A disk that swells, holds, and shrinks away, filled between its halves. */
  private getBlastData(): SeriesData {
    const { blast } = this;
    if (blast == null) {
      return createData(0, true);
    }
    const { age } = blast;
    let scale = 1;
    if (age < BLAST_GROW_SECONDS) {
      scale = 1 - (1 - age / BLAST_GROW_SECONDS) ** 2;
    } else if (age > BLAST_HOLD_SECONDS) {
      scale = Math.max(
        0,
        1 - (age - BLAST_HOLD_SECONDS) / (BLAST_SECONDS - BLAST_HOLD_SECONDS),
      );
    }
    const radius = BLAST_RADIUS * scale;
    const data = createData(BLAST_POINTS, true);
    const base = data.base as Float64Array;
    for (let i = 0; i < BLAST_POINTS; i += 1) {
      // Spaced by angle, so the ends are as round as the middle
      const theta = Math.PI * (1 - i / (BLAST_POINTS - 1));
      data.x[i] = blast.x + radius * Math.cos(theta);
      data.y[i] = blast.y + radius * Math.sin(theta);
      base[i] = blast.y - radius * Math.sin(theta);
    }
    return data;
  }
}

export default ScorchedEarthGame;
