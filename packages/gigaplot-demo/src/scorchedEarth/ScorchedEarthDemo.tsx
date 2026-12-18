import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
} from "react";
import {
  Plot,
  type Bounds,
  type PlotClick,
  type PlotHover,
  type PlotLegendClickEvent,
  type PlotLegendPosition,
  type PlotThemeOverrides,
} from "gigaplot";
import { ScorchedEarthGame, SERIES_IDS, WIND_MAX } from "./ScorchedEarthGame";

/** A night sky in either page theme, so the shell and legend always show. */
const SKY_THEME: PlotThemeOverrides = {
  plotBackgroundColor: "#141a2e",
  gridColor: "rgba(255, 255, 255, 0.06)",
  legendTextColor: "#f0f0ee",
};

const MAX_EVENTS = 8;

interface LoggedEvent {
  id: number;
  handler: string;
  detail: string;
}

function formatMeters(value: number): string {
  return `${Math.round(value)} m`;
}

export interface ScorchedEarthDemoProps {
  rendererPreference?: readonly string[];
  legendPosition?: PlotLegendPosition;
  onRendererChanged?: (name: string) => void;
  onError?: (error: unknown) => void;
}

/**
 * Scorched Earth, played in a plot. The ground is an area series, the tanks
 * are filled areas, and every shot is a scatter point trailing a line. The
 * plot's event handlers run the game: `onClick` fires, `onHover` reads the
 * ground under the cursor, `onViewportChanged` tells the game where the edge
 * of the screen is, and `onLegendClick` keeps the legend from hiding tanks.
 */
export function ScorchedEarthDemo({
  rendererPreference,
  legendPosition,
  onRendererChanged,
  onError,
}: ScorchedEarthDemoProps): JSX.Element {
  const [game] = useState(() => new ScorchedEarthGame());
  const snapshot = useSyncExternalStore(game.subscribe, game.getSnapshot);
  const [ground, setGround] = useState<{ x: number; y: number }>();
  const [events, setEvents] = useState<LoggedEvent[]>([]);
  const eventIdRef = useRef(0);
  const viewportRef = useRef<Bounds>();
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(
    function runGame() {
      game.start();
      return () => game.stop();
    },
    [game],
  );

  const logEvent = useCallback((handler: string, detail: string) => {
    eventIdRef.current += 1;
    const id = eventIdRef.current;
    setEvents((previous) =>
      [{ id, handler, detail }, ...previous].slice(0, MAX_EVENTS),
    );
  }, []);

  const handleClick = useCallback(
    (click: PlotClick) => {
      const fired = game.fire(click.x, click.y);
      logEvent(
        "onClick",
        `${formatMeters(click.x)}, ${formatMeters(click.y)}${
          fired ? "" : " (wait for your turn)"
        }`,
      );
    },
    [game, logEvent],
  );

  const handleHover = useCallback((hover: PlotHover | undefined) => {
    // The ground snaps to the cursor's x, so it is under the cursor anywhere
    const point = hover?.points.find(
      ({ seriesId }) => seriesId === SERIES_IDS.terrain,
    );
    setGround(point == null ? undefined : { x: point.x, y: point.y });
  }, []);

  const handleViewportChanged = useCallback(
    (viewport: Bounds) => {
      viewportRef.current = viewport;
      game.setVisibleBounds(viewport);
      logEvent(
        "onViewportChanged",
        `x ${formatMeters(viewport.xMin)} to ${formatMeters(viewport.xMax)}`,
      );
    },
    [game, logEvent],
  );

  const handleLegendClick = useCallback(
    ({ name }: PlotLegendClickEvent) => {
      logEvent("onLegendClick", `${name}: kept, no hiding mid battle`);
      return false;
    },
    [logEvent],
  );

  // Hover only reports when the point under the cursor changes, so aiming
  // follows the pointer itself, mapped through the data layer, which covers
  // exactly the plot area
  const toData = useCallback(
    (event: PointerEvent): { x: number; y: number } | undefined => {
      const viewport = viewportRef.current;
      const canvas = stageRef.current?.querySelector(
        "canvas[data-dh-plot-layer=data]",
      );
      if (viewport == null || canvas == null) {
        return undefined;
      }
      const rect = canvas.getBoundingClientRect();
      const fx = (event.clientX - rect.left) / rect.width;
      const fy = (event.clientY - rect.top) / rect.height;
      if (!(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1)) {
        return undefined;
      }
      return {
        x: viewport.xMin + fx * (viewport.xMax - viewport.xMin),
        y: viewport.yMax - fy * (viewport.yMax - viewport.yMin),
      };
    },
    [],
  );

  const handlePointerMove = useCallback(
    (event: PointerEvent) => {
      const point = toData(event);
      if (point == null) {
        game.hideAim();
      } else {
        game.aimAt(point.x, point.y);
      }
    },
    [game, toData],
  );

  const { phase, tanks, turn, wind, aim, message, winner } = snapshot;
  const current = tanks[turn];
  let status = `${current.name}'s turn`;
  if (phase === "over") {
    status = winner == null ? "Draw" : `${winner} wins!`;
  }
  let windLabel = "Calm";
  if (wind !== 0) {
    windLabel = `${wind < 0 ? "←" : "→"} ${Math.abs(wind)}`;
  }

  return (
    <div className="scorched-earth" data-testid="scorched-earth">
      <div className="scorched-earth-status">
        <span
          className="scorched-earth-turn"
          data-testid="scorched-earth-turn"
          style={{ color: phase === "over" ? undefined : current.color }}
        >
          {status}
        </span>
        <span
          data-testid="scorched-earth-wind"
          title={`Wind pushes shells sideways, up to ${WIND_MAX} m/s²`}
        >
          {`Wind ${windLabel}`}
        </span>
        <span>
          {aim == null
            ? "Aim: move over the plot"
            : `Aim ${Math.round(aim.angle)}° · ${Math.round(
                aim.power * 100,
              )}% power`}
        </span>
        <span>
          {ground == null
            ? "Ground: hover the plot"
            : `Ground ${formatMeters(ground.y)} high at ${formatMeters(
                ground.x,
              )}`}
        </span>
      </div>

      <div className="scorched-earth-body">
        <div
          ref={stageRef}
          className="scorched-earth-stage"
          onPointerMove={handlePointerMove}
          onPointerLeave={() => game.hideAim()}
        >
          <Plot
            className="plot-demo-plot"
            source={game.source}
            theme={SKY_THEME}
            // Clicks fire shells, so the plot never pans or zooms
            interactive={false}
            tooltip={false}
            legendPosition={legendPosition}
            rendererPreference={rendererPreference}
            onRendererChanged={onRendererChanged}
            onClick={handleClick}
            onHover={handleHover}
            onViewportChanged={handleViewportChanged}
            onLegendClick={handleLegendClick}
            onLegendDoubleClick={handleLegendClick}
            onError={onError}
          />
          {phase === "over" && (
            <div className="scorched-earth-banner">
              <strong>{status}</strong>
              <button
                type="button"
                data-testid="scorched-earth-rematch"
                onClick={() => game.newGame()}
              >
                Play again
              </button>
            </div>
          )}
        </div>

        <div className="scorched-earth-controls">
          <h3>Tanks</h3>
          <ul className="scorched-earth-tanks">
            {tanks.map((tank, index) => (
              <li
                key={tank.name}
                className={index === turn ? "is-current" : undefined}
                data-testid={`scorched-earth-tank-${index}`}
              >
                <span
                  className="scorched-earth-swatch"
                  style={{ background: tank.color }}
                />
                <span className="scorched-earth-name">{tank.name}</span>
                <span className="scorched-earth-health">
                  <span
                    style={{
                      background: tank.color,
                      width: `${tank.health}%`,
                    }}
                  />
                </span>
                <span className="scorched-earth-hp">
                  {tank.isAlive ? tank.health : "✕"}
                </span>
              </li>
            ))}
          </ul>
          <p
            className="scorched-earth-message"
            data-testid="scorched-earth-message"
          >
            {message}
          </p>
          <button
            type="button"
            className="scorched-earth-new-game"
            data-testid="scorched-earth-new-game"
            onClick={() => game.newGame()}
          >
            New game
          </button>

          <h3>Plot events</h3>
          <ol
            className="scorched-earth-events"
            data-testid="scorched-earth-events"
          >
            {events.map(({ id, handler, detail }) => (
              <li key={id}>
                <code>{handler}</code> {detail}
              </li>
            ))}
          </ol>
          <p className="plot-demo-hint">
            Click to fire from the tank whose turn it is. The shell flies toward
            the click, harder the farther away you click. Wind changes every
            turn.
          </p>
        </div>
      </div>
    </div>
  );
}

export default ScorchedEarthDemo;
