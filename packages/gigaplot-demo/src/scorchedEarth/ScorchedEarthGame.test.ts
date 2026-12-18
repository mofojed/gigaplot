import {
  carveCrater,
  heightAt,
  ScorchedEarthGame,
  type Terrain,
} from "./ScorchedEarthGame";

function flatTerrain(height: number): Terrain {
  return { x0: 0, step: 1, heights: new Float64Array(101).fill(height) };
}

/** Steps the game until a tank can aim again, or the game ends. */
function playOut(game: ScorchedEarthGame): void {
  for (let i = 0; i < 2000; i += 1) {
    const { phase } = game.getSnapshot();
    if (phase === "aiming" || phase === "over") {
      return;
    }
    game.step(1 / 60);
  }
  throw new Error("The turn never ended");
}

/** Lobs the current tank's shell straight up, so it falls back onto it. */
function fireStraightUp(game: ScorchedEarthGame): void {
  const pivot = game.getTankPivot(game.getSnapshot().turn);
  expect(game.fire(pivot.x, pivot.y + 32)).toBe(true);
  playOut(game);
}

describe("carveCrater", () => {
  it("removes a circle of ground at the surface", () => {
    const terrain = flatTerrain(100);
    carveCrater(terrain, 50, 100, 10);

    expect(heightAt(terrain, 50)).toBeCloseTo(90);
    expect(heightAt(terrain, 40)).toBeCloseTo(100);
    expect(heightAt(terrain, 61)).toBe(100);
  });

  it("drops the ground above a buried blast into the hole", () => {
    const terrain = flatTerrain(100);
    carveCrater(terrain, 50, 50, 10);

    // The whole circle is under ground, so the column loses its diameter
    expect(heightAt(terrain, 50)).toBeCloseTo(80);
  });
});

describe("ScorchedEarthGame", () => {
  it("passes the turn once a shot lands, ignoring clicks while it flies", () => {
    const game = new ScorchedEarthGame();
    const pivot = game.getTankPivot(0);

    expect(game.fire(pivot.x + 200, pivot.y + 200)).toBe(true);
    expect(game.getSnapshot().phase).toBe("flying");
    expect(game.fire(pivot.x, pivot.y + 200)).toBe(false);

    playOut(game);
    expect(game.getSnapshot()).toMatchObject({
      phase: "aiming",
      turn: 1,
      shots: 1,
    });
  });

  it("damages a tank its own shell lands on, and digs it into a crater", () => {
    const game = new ScorchedEarthGame();
    const before = game.getTankPivot(0);

    fireStraightUp(game);

    const { tanks, message } = game.getSnapshot();
    expect(tanks[0].health).toBeLessThan(100);
    expect(tanks[1].health).toBe(100);
    expect(message).toMatch(/^Red hits itself/);
    expect(game.getTankPivot(0).y).toBeLessThan(before.y);
  });

  it("ends the game when one tank is left", () => {
    const game = new ScorchedEarthGame();
    for (let turn = 0; turn < 12 && game.getSnapshot().phase !== "over";) {
      fireStraightUp(game);
      turn += 1;
    }

    const { phase, winner, tanks } = game.getSnapshot();
    expect(phase).toBe("over");
    expect(winner).toBe("Gold");
    expect(tanks.map(({ isAlive }) => isAlive)).toEqual([false, false, true]);

    game.newGame();
    expect(game.getSnapshot()).toMatchObject({ phase: "aiming", turn: 0 });
    expect(game.getSnapshot().tanks.every(({ health }) => health === 100)).toBe(
      true,
    );
  });
});
