import type { SeriesDataRequest } from '../model/PlotDataSource';
import type { Bounds, SeriesData } from '../model/PlotTypes';
import {
  getRegionAreas,
  getRegionBounds,
  getRegionCount,
  getRegionGeometryBounds,
  getRegionLabelPoints,
  getRegionVertexCount,
  mapRegionGeometryLazily,
  setRegionSubset,
  type RegionGeometry,
} from '../model/regionGeometry';
import {
  cachePlotRegionGeometry,
  linearScale,
  toPlotRegionGeometry,
  type PlotScale,
} from '../scale/PlotScale';
import type { Downsampler } from './Downsampler';

/**
 * Outlines are snapped to a grid no coarser than this many pixels, so
 * simplifying them moves no edge more than half a pixel. Fills are not
 * antialiased, so their edges are on whole pixels anyway.
 */
export const CHOROPLETH_GRID_PIXELS = 1;

/**
 * A `choropleth` with no more vertices than this, and no more regions than
 * {@link CHOROPLETH_MAX_WHOLE_REGIONS}, is returned whole, so panning and
 * zooming need no new request and its value updates apply directly. Past
 * it, outlines are simplified for the zoom, and only those near the
 * viewport are returned.
 */
export const CHOROPLETH_MAX_WHOLE_VERTICES = 250_000;

/** See {@link CHOROPLETH_MAX_WHOLE_VERTICES}. */
export const CHOROPLETH_MAX_WHOLE_REGIONS = 50_000;

/** Windows of regions kept per geometry, for panning back and forth. */
const CACHED_WINDOWS = 4;

/**
 * A window kept from before is reused while it covers what is needed and
 * is no more than this many times its area, so zooming in within a level of
 * detail, and panning within a window, return the same regions.
 */
const WINDOW_REUSE_AREA = 16;

/** Finer than this many halvings of the geometry's extent is not simplified. */
const MAX_LEVEL = 40;

/**
 * A level that keeps at least this share of the original vertices, and drops
 * no region, is not worth keeping a copy of: it, and every finer level, draw
 * the original outlines.
 */
const FULL_DETAIL_SHARE = 0.9;

/**
 * Regions smaller than this many grid steps across, one and a half to three
 * pixels, are merged into cells as large, rather than outlined: at that size
 * an outline is mostly border, and there can be about as many of them as
 * pixels. Cells are placed by where regions' label points fall, so they must
 * be no smaller than the regions in them, or a run of cells no label falls in
 * leaves a gap through a tiling of regions.
 */
const CELL_GRID_STEPS = 3;

/**
 * Islands and holes whose snapped outline is less than this many grid steps
 * across, one to two pixels, are dropped: hundreds of them line a detailed
 * coast, each costing as much to outline and hover as a large polygon.
 */
const ISLAND_GRID_STEPS = 2;

/** Edges and regions sampled to tell when a level would change little. */
const DETAIL_SAMPLES = 50_000;

/** Cell coordinates below this pack into one number as a map key. */
const CELL_KEY_SPAN = 2 ** 26;

/** Regions too small to see at a level, merged into a cell of a pixel or so. */
interface Cells {
  count: number;
  /** Column and row of each cell, on the level's cell grid. */
  columns: Float64Array;
  rows: Float64Array;
  /** The first member of each cell in `members`, then the member count. */
  starts: Uint32Array;
  /** Source regions, by cell. */
  members: Uint32Array;
}

/** The outlines of a geometry simplified for one zoom. */
interface Level {
  /** Grid spacing outlines are snapped to, in plot units. */
  grid: number;
  /** Size of the cells regions too small to see are merged into. */
  cellSize: number;
  /** Regions that keep an outline, in plot units. */
  geometry: RegionGeometry;
  /** Source region of each region of `geometry`, or undefined for all of them. */
  kept?: Int32Array;
  cells: Cells;
  /** Vertices to draw the whole level, counting a cell as four. */
  vertexCount: number;
  /** True for the original outlines, which no grid simplifies. */
  isFull: boolean;
}

/** The regions of a level near the viewport, ready to return. */
interface RegionWindow {
  key: string;
  /** The level of detail it is a window of. */
  levelKey: string;
  /** The area its regions were chosen to cover, in plot units. */
  bounds?: Bounds;
  /** In data units. */
  geometry: RegionGeometry;
  x: Float64Array;
  y: Float64Array;
  /** Source region of each region, or `-1 - cell` for a cell of merged ones. */
  sources: Int32Array;
  cells: Cells;
}

/** A geometry placed on a plot's scales, with what has been made from it. */
interface ScaledGeometry {
  plot: RegionGeometry;
  bounds: Bounds;
  /** The larger of its width and height, which level 0's grid spans. */
  extent: number;
  regionBounds: Float64Array;
  areas: Float64Array;
  labels: Float64Array;
  levels: Map<number, Level>;
  /** The coarsest level that draws the original outlines. */
  fullLevel: number;
  /**
   * The length of an edge, along its longer axis, that nearly every edge is
   * longer than. Snapping to a finer grid hardly simplifies anything.
   */
  shortEdge: number;
  /**
   * The size, along its longer axis, that nearly every region is larger
   * than. No region smaller than a cell this size is merged.
   */
  smallRegion: number;
  /** Most recently used last. */
  windows: Map<string, RegionWindow>;
}

const scaledGeometries = new WeakMap<
  RegionGeometry,
  WeakMap<PlotScale, WeakMap<PlotScale, ScaledGeometry>>
>();

function getScaledGeometry(
  geometry: RegionGeometry,
  xScale: PlotScale,
  yScale: PlotScale
): ScaledGeometry | undefined {
  let byX = scaledGeometries.get(geometry);
  if (byX == null) {
    byX = new WeakMap();
    scaledGeometries.set(geometry, byX);
  }
  let byY = byX.get(xScale);
  if (byY == null) {
    byY = new WeakMap();
    byX.set(xScale, byY);
  }
  let scaled = byY.get(yScale);
  if (scaled == null) {
    const plot = toPlotRegionGeometry(geometry, { x: xScale, y: yScale });
    const bounds = getRegionGeometryBounds(plot);
    const extent =
      bounds == null
        ? 0
        : Math.max(bounds.xMax - bounds.xMin, bounds.yMax - bounds.yMin);
    if (bounds == null || !(extent > 0) || !Number.isFinite(extent)) {
      return undefined;
    }
    const regionBounds = getRegionBounds(plot);
    scaled = {
      plot,
      bounds,
      extent,
      regionBounds,
      areas: getRegionAreas(plot),
      labels: getRegionLabelPoints(plot),
      levels: new Map(),
      fullLevel: MAX_LEVEL + 1,
      ...sampleDetail(plot, regionBounds),
      windows: new Map(),
    };
    byY.set(yScale, scaled);
  }
  return scaled;
}

/** The value `fraction` of the way through `values`, once sorted. */
function quantile(values: Float64Array, fraction: number): number {
  if (values.length === 0) {
    return 0;
  }
  values.sort();
  return values[
    Math.min(values.length - 1, Math.floor(values.length * fraction))
  ];
}

/**
 * How fine a geometry's detail is: the length most edges are longer than,
 * and the size nearly every region is larger than, from a sample of each.
 */
function sampleDetail(
  geometry: RegionGeometry,
  regionBounds: Float64Array
): { shortEdge: number; smallRegion: number } {
  const { coordinates, ringStarts } = geometry;
  const vertexCount = getRegionVertexCount(geometry);
  const edgeStep = Math.max(1, Math.floor(vertexCount / DETAIL_SAMPLES));
  const edges: number[] = [];
  let ring = 0;
  for (let v = 0; v < vertexCount; v += edgeStep) {
    while (ringStarts[ring + 1] <= v) {
      ring += 1;
    }
    const next = v + 1 < ringStarts[ring + 1] ? v + 1 : ringStarts[ring];
    edges.push(
      Math.max(
        Math.abs(coordinates[next * 2] - coordinates[v * 2]),
        Math.abs(coordinates[next * 2 + 1] - coordinates[v * 2 + 1])
      )
    );
  }
  const regionCount = getRegionCount(geometry);
  const regionStep = Math.max(1, Math.floor(regionCount / DETAIL_SAMPLES));
  const sizes: number[] = [];
  for (let r = 0; r < regionCount; r += regionStep) {
    const size = Math.max(
      regionBounds[r * 4 + 2] - regionBounds[r * 4],
      regionBounds[r * 4 + 3] - regionBounds[r * 4 + 1]
    );
    if (Number.isFinite(size)) {
      sizes.push(size);
    }
  }
  return {
    shortEdge: quantile(Float64Array.from(edges), 1 - FULL_DETAIL_SHARE),
    // Merging even a few regions into cells leaves holes beside them
    smallRegion: quantile(Float64Array.from(sizes), 0),
  };
}

const NO_CELLS: Cells = {
  count: 0,
  columns: new Float64Array(0),
  rows: new Float64Array(0),
  starts: new Uint32Array(1),
  members: new Uint32Array(0),
};

function getFullLevel(scaled: ScaledGeometry): Level {
  return {
    grid: 0,
    cellSize: 0,
    geometry: scaled.plot,
    cells: NO_CELLS,
    vertexCount: getRegionVertexCount(scaled.plot),
    isFull: true,
  };
}

/**
 * Snaps every outline to a grid `grid` apart, dropping vertices that land on
 * the one before, spikes, and vertices on a straight line between their
 * neighbours. Rings left less than {@link ISLAND_GRID_STEPS} across are
 * dropped, and polygons whose outline is. Regions left with no polygons, or
 * smaller than {@link CELL_GRID_STEPS} steps of the grid across, are merged
 * into cells of that size, by where their label point falls.
 *
 * Neighbouring regions share the vertices of their common border, which snap
 * to the same places, so simplifying opens no cracks between them.
 */
function buildLevel(scaled: ScaledGeometry, grid: number): Level {
  const { plot, bounds, labels, regionBounds } = scaled;
  const cellSize = grid * CELL_GRID_STEPS;
  const { coordinates, ringStarts, polygonStarts, regionStarts } = plot;
  const regionCount = getRegionCount(plot);
  const originX = bounds.xMin;
  const originY = bounds.yMin;

  const isSpeck = (r: number): boolean =>
    regionBounds[r * 4 + 2] - regionBounds[r * 4] < cellSize &&
    regionBounds[r * 4 + 3] - regionBounds[r * 4 + 1] < cellSize;
  // Snapped rings never have more vertices than the originals, and specks
  // keep none, so a level of a million tiny regions allocates next to nothing
  let maxVertices = 0;
  let maxRings = 0;
  let maxPolygons = 0;
  for (let r = 0; r < regionCount; r += 1) {
    if (!isSpeck(r)) {
      const firstPolygon = regionStarts[r];
      const endPolygon = regionStarts[r + 1];
      maxPolygons += endPolygon - firstPolygon;
      maxRings += polygonStarts[endPolygon] - polygonStarts[firstPolygon];
      maxVertices +=
        ringStarts[polygonStarts[endPolygon]] -
        ringStarts[polygonStarts[firstPolygon]];
    }
  }
  const outCoordinates = new Float64Array(maxVertices * 2);
  const outRingStarts = new Uint32Array(maxRings + 1);
  const outPolygonStarts = new Uint32Array(maxPolygons + 1);
  const outRegionStarts = new Uint32Array(regionCount + 1);
  const kept = new Int32Array(regionCount);
  let vertexCount = 0;
  let ringCount = 0;
  let polygonCount = 0;
  let keptCount = 0;
  const collapsed: number[] = [];

  // Adds ring `ring` snapped, returning false, and adding nothing, if it has
  // no area left
  const addRing = (ring: number): boolean => {
    const start = vertexCount;
    let previousX = Number.NaN;
    let previousY = Number.NaN;
    for (let v = ringStarts[ring]; v < ringStarts[ring + 1]; v += 1) {
      const ix = Math.round((coordinates[v * 2] - originX) / grid);
      const iy = Math.round((coordinates[v * 2 + 1] - originY) / grid);
      if (ix !== previousX || iy !== previousY) {
        outCoordinates[vertexCount * 2] = ix;
        outCoordinates[vertexCount * 2 + 1] = iy;
        vertexCount += 1;
        previousX = ix;
        previousY = iy;
      }
    }
    if (
      vertexCount - start > 1 &&
      outCoordinates[start * 2] === previousX &&
      outCoordinates[start * 2 + 1] === previousY
    ) {
      vertexCount -= 1;
    }
    vertexCount = reduceRing(outCoordinates, start, vertexCount);
    let xLow = Infinity;
    let xHigh = -Infinity;
    let yLow = Infinity;
    let yHigh = -Infinity;
    for (let v = start; v < vertexCount; v += 1) {
      xLow = Math.min(xLow, outCoordinates[v * 2]);
      xHigh = Math.max(xHigh, outCoordinates[v * 2]);
      yLow = Math.min(yLow, outCoordinates[v * 2 + 1]);
      yHigh = Math.max(yHigh, outCoordinates[v * 2 + 1]);
    }
    if (xHigh - xLow < ISLAND_GRID_STEPS && yHigh - yLow < ISLAND_GRID_STEPS) {
      vertexCount = start;
      return false;
    }
    let doubleArea = 0;
    if (vertexCount - start >= 3) {
      // Whole grid steps, so this is exact
      for (let v = start; v < vertexCount; v += 1) {
        const next = v + 1 < vertexCount ? v + 1 : start;
        doubleArea +=
          outCoordinates[v * 2] * outCoordinates[next * 2 + 1] -
          outCoordinates[next * 2] * outCoordinates[v * 2 + 1];
      }
    }
    if (doubleArea === 0) {
      vertexCount = start;
      return false;
    }
    ringCount += 1;
    outRingStarts[ringCount] = vertexCount;
    return true;
  };

  for (let r = 0; r < regionCount; r += 1) {
    const regionPolygonStart = polygonCount;
    const speck = isSpeck(r);
    for (let p = regionStarts[r]; !speck && p < regionStarts[r + 1]; p += 1) {
      if (addRing(polygonStarts[p])) {
        for (let h = polygonStarts[p] + 1; h < polygonStarts[p + 1]; h += 1) {
          addRing(h);
        }
        polygonCount += 1;
        outPolygonStarts[polygonCount] = ringCount;
      }
    }
    if (polygonCount > regionPolygonStart) {
      kept[keptCount] = r;
      keptCount += 1;
      outRegionStarts[keptCount] = polygonCount;
    } else if (regionStarts[r + 1] > regionStarts[r]) {
      collapsed.push(r);
    }
  }

  for (let i = 0; i < vertexCount * 2; i += 2) {
    outCoordinates[i] = originX + outCoordinates[i] * grid;
    outCoordinates[i + 1] = originY + outCoordinates[i + 1] * grid;
  }

  const cells = mergeCells(collapsed, labels, originX, originY, cellSize);
  const geometry: RegionGeometry = {
    coordinates: outCoordinates.slice(0, vertexCount * 2),
    ringStarts: outRingStarts.slice(0, ringCount + 1),
    polygonStarts: outPolygonStarts.slice(0, polygonCount + 1),
    regionStarts: outRegionStarts.slice(0, keptCount + 1),
  };
  return {
    grid,
    cellSize,
    geometry,
    kept: kept.slice(0, keptCount),
    cells,
    vertexCount: vertexCount + cells.count * 4,
    isFull: false,
  };
}

/** True if `b` is a spike from `a` that returns to it, or lies on `a` to `c`. */
function isRedundant(
  points: Float64Array,
  a: number,
  b: number,
  c: number
): boolean {
  const ax = points[a * 2];
  const ay = points[a * 2 + 1];
  const cx = points[c * 2];
  const cy = points[c * 2 + 1];
  if (ax === cx && ay === cy) {
    return true;
  }
  const bx = points[b * 2];
  const by = points[b * 2 + 1];
  return (bx - ax) * (cy - by) - (by - ay) * (cx - bx) === 0;
}

/**
 * Drops the vertices of a snapped ring, `points` `start` to `end`, that draw
 * nothing: spikes out and straight back, and vertices on a straight line
 * between their neighbours, which snapping a jagged coast leaves plenty of.
 * Points are whole grid steps, so the tests are exact, and they only look at
 * a vertex and its neighbours, so two regions sharing a border drop the same
 * vertices from it and stay joined. Returns the ring's new end.
 */
function reduceRing(points: Float64Array, start: number, end: number): number {
  let w = start;
  for (let r = start; r < end; r += 1) {
    points[w * 2] = points[r * 2];
    points[w * 2 + 1] = points[r * 2 + 1];
    w += 1;
    while (w - start >= 3 && isRedundant(points, w - 3, w - 2, w - 1)) {
      const isSpike =
        points[(w - 3) * 2] === points[(w - 1) * 2] &&
        points[(w - 3) * 2 + 1] === points[(w - 1) * 2 + 1];
      if (isSpike) {
        w -= 2;
      } else {
        points[(w - 2) * 2] = points[(w - 1) * 2];
        points[(w - 2) * 2 + 1] = points[(w - 1) * 2 + 1];
        w -= 1;
      }
    }
  }
  // The same across where the ring closes, from either side
  let isChanged = true;
  while (isChanged && w - start >= 3) {
    isChanged = false;
    const last = w - 1;
    if (isRedundant(points, last - 1, last, start)) {
      const isSpike =
        points[(last - 1) * 2] === points[start * 2] &&
        points[(last - 1) * 2 + 1] === points[start * 2 + 1];
      w -= isSpike ? 2 : 1;
      isChanged = true;
    } else if (isRedundant(points, last, start, start + 1)) {
      const isSpike =
        points[last * 2] === points[(start + 1) * 2] &&
        points[last * 2 + 1] === points[(start + 1) * 2 + 1];
      const removed = isSpike ? 2 : 1;
      points.copyWithin(start * 2, (start + removed) * 2, w * 2);
      w -= removed;
      isChanged = true;
    }
  }
  return w;
}

/** Groups regions by the cell of a grid `size` apart their label falls in. */
function mergeCells(
  regions: readonly number[],
  labels: Float64Array,
  originX: number,
  originY: number,
  size: number
): Cells {
  if (regions.length === 0) {
    return NO_CELLS;
  }
  const keys = new Map<number | string, number>();
  const cellOf = new Int32Array(regions.length).fill(-1);
  const columns: number[] = [];
  const rows: number[] = [];
  for (let i = 0; i < regions.length; i += 1) {
    const r = regions[i];
    const column = Math.floor((labels[r * 2] - originX) / size);
    const row = Math.floor((labels[r * 2 + 1] - originY) / size);
    if (Number.isFinite(column) && Number.isFinite(row)) {
      const key =
        column >= 0 && row >= 0 && column < CELL_KEY_SPAN && row < CELL_KEY_SPAN
          ? column * CELL_KEY_SPAN + row
          : `${column}:${row}`;
      let cell = keys.get(key);
      if (cell == null) {
        cell = columns.length;
        keys.set(key, cell);
        columns.push(column);
        rows.push(row);
      }
      cellOf[i] = cell;
    }
  }
  const count = columns.length;
  const starts = new Uint32Array(count + 1);
  for (let i = 0; i < regions.length; i += 1) {
    if (cellOf[i] >= 0) {
      starts[cellOf[i] + 1] += 1;
    }
  }
  for (let c = 0; c < count; c += 1) {
    starts[c + 1] += starts[c];
  }
  const cursor = starts.slice(0, count);
  const members = new Uint32Array(starts[count]);
  for (let i = 0; i < regions.length; i += 1) {
    const cell = cellOf[i];
    if (cell >= 0) {
      members[cursor[cell]] = regions[i];
      cursor[cell] += 1;
    }
  }
  return {
    count,
    columns: Float64Array.from(columns),
    rows: Float64Array.from(rows),
    starts,
    members,
  };
}

/** The level for outlines snapped `extent / 2 ** level` apart. */
function getLevel(scaled: ScaledGeometry, level: number): Level {
  const grid = scaled.extent / 2 ** level;
  if (
    level >= scaled.fullLevel ||
    // Too fine to simplify most edges, or to merge any region
    (grid <= scaled.shortEdge && grid * CELL_GRID_STEPS <= scaled.smallRegion)
  ) {
    return getFullLevel(scaled);
  }
  let built = scaled.levels.get(level);
  if (built == null) {
    built = buildLevel(scaled, grid);
    const original = getRegionVertexCount(scaled.plot);
    if (
      built.cells.count === 0 &&
      built.geometry.regionStarts.length - 1 ===
        getRegionCount(scaled.plot) - countEmptyRegions(scaled.plot) &&
      built.geometry.coordinates.length / 2 >= original * FULL_DETAIL_SHARE
    ) {
      // Barely simpler than the original, so this and every finer level draw it
      scaled.fullLevel = level;
      scaled.levels.forEach((_unused, key) => {
        if (key >= level) {
          scaled.levels.delete(key);
        }
      });
      scaled.windows.clear();
      return getFullLevel(scaled);
    }
    scaled.levels.set(level, built);
  }
  return built;
}

function countEmptyRegions(geometry: RegionGeometry): number {
  const { regionStarts } = geometry;
  let empty = 0;
  for (let r = 0; r < regionStarts.length - 1; r += 1) {
    if (regionStarts[r + 1] === regionStarts[r]) {
      empty += 1;
    }
  }
  return empty;
}

/**
 * Copies the regions of a level whose bounds meet `window`, and the cells
 * inside it, into a geometry of their own, with each one's source.
 */
function selectWindow(
  scaled: ScaledGeometry,
  level: Level,
  window: Bounds | undefined
): {
  geometry: RegionGeometry;
  sources: Int32Array;
  cellCenters: number[];
  /** The polygon of the level each polygon is, or -1 for a cell. */
  polygons: Int32Array;
} {
  const { geometry, kept, cells } = level;
  const { regionBounds, bounds } = scaled;
  const { coordinates, ringStarts, polygonStarts, regionStarts } = geometry;
  const regionCount = getRegionCount(geometry);
  const selected: number[] = [];
  let vertices = 0;
  let rings = 0;
  let polygons = 0;
  for (let r = 0; r < regionCount; r += 1) {
    const source = kept != null ? kept[r] : r;
    if (
      window == null ||
      (regionBounds[source * 4 + 2] >= window.xMin &&
        regionBounds[source * 4] <= window.xMax &&
        regionBounds[source * 4 + 3] >= window.yMin &&
        regionBounds[source * 4 + 1] <= window.yMax)
    ) {
      selected.push(r);
      const firstPolygon = regionStarts[r];
      const endPolygon = regionStarts[r + 1];
      polygons += endPolygon - firstPolygon;
      rings += polygonStarts[endPolygon] - polygonStarts[firstPolygon];
      vertices +=
        ringStarts[polygonStarts[endPolygon]] -
        ringStarts[polygonStarts[firstPolygon]];
    }
  }
  const { cellSize } = level;
  const selectedCells: number[] = [];
  for (let c = 0; c < cells.count; c += 1) {
    const xMin = bounds.xMin + cells.columns[c] * cellSize;
    const yMin = bounds.yMin + cells.rows[c] * cellSize;
    if (
      window == null ||
      (xMin + cellSize >= window.xMin &&
        xMin <= window.xMax &&
        yMin + cellSize >= window.yMin &&
        yMin <= window.yMax)
    ) {
      selectedCells.push(c);
    }
  }
  const outCount = selected.length + selectedCells.length;
  const outCoordinates = new Float64Array(
    (vertices + selectedCells.length * 4) * 2
  );
  const outRingStarts = new Uint32Array(rings + selectedCells.length + 1);
  const outPolygonStarts = new Uint32Array(polygons + selectedCells.length + 1);
  const outRegionStarts = new Uint32Array(outCount + 1);
  const sources = new Int32Array(outCount);
  const polygonSources = new Int32Array(polygons + selectedCells.length).fill(
    -1
  );
  let vertex = 0;
  let ring = 0;
  let polygon = 0;
  for (let i = 0; i < selected.length; i += 1) {
    const r = selected[i];
    sources[i] = kept != null ? kept[r] : r;
    for (let p = regionStarts[r]; p < regionStarts[r + 1]; p += 1) {
      for (let g = polygonStarts[p]; g < polygonStarts[p + 1]; g += 1) {
        const from = ringStarts[g] * 2;
        const to = ringStarts[g + 1] * 2;
        outCoordinates.set(coordinates.subarray(from, to), vertex * 2);
        vertex += (to - from) / 2;
        ring += 1;
        outRingStarts[ring] = vertex;
      }
      polygonSources[polygon] = p;
      polygon += 1;
      outPolygonStarts[polygon] = ring;
    }
    outRegionStarts[i + 1] = polygon;
  }
  const cellCenters: number[] = [];
  for (let i = 0; i < selectedCells.length; i += 1) {
    const c = selectedCells[i];
    const xMin = bounds.xMin + cells.columns[c] * cellSize;
    const yMin = bounds.yMin + cells.rows[c] * cellSize;
    // Counterclockwise, like an outline should be
    outCoordinates.set(
      [
        xMin,
        yMin,
        xMin + cellSize,
        yMin,
        xMin + cellSize,
        yMin + cellSize,
        xMin,
        yMin + cellSize,
      ],
      vertex * 2
    );
    vertex += 4;
    ring += 1;
    outRingStarts[ring] = vertex;
    polygon += 1;
    outPolygonStarts[polygon] = ring;
    outRegionStarts[selected.length + i + 1] = polygon;
    sources[selected.length + i] = -1 - c;
    cellCenters.push(xMin + cellSize / 2, yMin + cellSize / 2);
  }
  return {
    geometry: {
      coordinates: outCoordinates,
      ringStarts: outRingStarts,
      polygonStarts: outPolygonStarts,
      regionStarts: outRegionStarts,
    },
    sources,
    cellCenters,
    polygons: polygonSources,
  };
}

/**
 * Builds a window of regions, with their names, counts, and label points, in
 * data units.
 */
function makeWindow(
  key: string,
  levelKey: string,
  input: SeriesData,
  scaled: ScaledGeometry,
  level: Level,
  window: Bounds | undefined,
  xScale: PlotScale,
  yScale: PlotScale
): RegionWindow {
  const selection = selectWindow(scaled, level, window);
  const { sources, cellCenters } = selection;
  const count = sources.length;
  const sourceNames = input.geometry?.names;
  const { cells } = level;
  const hasCells = cellCenters.length > 0;
  const names: (string | undefined)[] | undefined =
    sourceNames != null ? new Array(count) : undefined;
  const counts = hasCells ? new Uint32Array(count) : undefined;
  const merged = hasCells ? new Uint8Array(count) : undefined;
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  let cell = 0;
  for (let i = 0; i < count; i += 1) {
    const source = sources[i];
    if (source >= 0) {
      if (names != null) {
        names[i] = sourceNames?.[source];
      }
      if (counts != null) {
        counts[i] = 1;
      }
      x[i] = xScale.fromPlot(scaled.labels[source * 2]);
      y[i] = yScale.fromPlot(scaled.labels[source * 2 + 1]);
    } else {
      const c = -1 - source;
      const memberCount = cells.starts[c + 1] - cells.starts[c];
      if (counts != null && merged != null) {
        counts[i] = memberCount;
        merged[i] = 1;
      }
      // A cell of one region is still that region
      if (names != null && memberCount === 1) {
        names[i] = sourceNames?.[cells.members[cells.starts[c]]];
      }
      x[i] = xScale.fromPlot(cellCenters[cell * 2]);
      y[i] = yScale.fromPlot(cellCenters[cell * 2 + 1]);
      cell += 1;
    }
  }
  const plotGeometry: RegionGeometry = {
    ...selection.geometry,
    ...(names != null ? { names } : {}),
    ...(counts != null ? { counts } : {}),
    ...(merged != null ? { merged } : {}),
  };
  // Its polygons are the level's, so their triangles are worked out once
  setRegionSubset(plotGeometry, {
    parent: level.geometry,
    polygons: selection.polygons,
  });
  const scales = { x: xScale, y: yScale };
  const isLinear = xScale.type === 'linear' && yScale.type === 'linear';
  // A plot maps the data units straight back to plot units, which it finds
  // cached, so they are only worked out if something else reads them
  const geometry = isLinear
    ? plotGeometry
    : mapRegionGeometryLazily(plotGeometry, xScale.fromPlot, yScale.fromPlot);
  if (!isLinear) {
    cachePlotRegionGeometry(geometry, scales, plotGeometry);
  }
  return {
    key,
    levelKey,
    ...(window != null ? { bounds: window } : {}),
    geometry,
    x,
    y,
    sources,
    cells,
  };
}

/**
 * The value of each region of a window: its source's, or the mean of the
 * regions merged into a cell, weighted by their areas.
 */
function gatherValues(
  input: SeriesData,
  window: RegionWindow,
  areas: Float64Array
): Float64Array {
  const { sources, cells } = window;
  const { starts, members } = cells;
  const values = new Float64Array(sources.length);
  const inputValues = input.value;
  if (inputValues == null) {
    return values.fill(Number.NaN);
  }
  const { length } = input;
  for (let i = 0; i < sources.length; i += 1) {
    const source = sources[i];
    if (source >= 0) {
      values[i] = source < length ? inputValues[source] : Number.NaN;
    } else {
      const c = -1 - source;
      let sum = 0;
      let weight = 0;
      let plainSum = 0;
      let plainCount = 0;
      const end = starts[c + 1];
      for (let m = starts[c]; m < end; m += 1) {
        const member = members[m];
        // Written so NaN, and members past the data, are skipped
        const value = member < length ? inputValues[member] : Number.NaN;
        if (value - value === 0) {
          const area = areas[member];
          sum += value * area;
          weight += area;
          plainSum += value;
          plainCount += 1;
        }
      }
      if (weight > 0) {
        values[i] = sum / weight;
      } else {
        values[i] = plainCount > 0 ? plainSum / plainCount : Number.NaN;
      }
    }
  }
  return values;
}

function getArea(bounds: Bounds): number {
  return (bounds.xMax - bounds.xMin) * (bounds.yMax - bounds.yMin);
}

/**
 * The smallest window kept of a level that covers the viewport and is not
 * much larger than the window that would be made for it.
 */
function findReusableWindow(
  scaled: ScaledGeometry,
  levelKey: string,
  wanted: Bounds,
  viewport: Bounds
): RegionWindow | undefined {
  let best: RegionWindow | undefined;
  scaled.windows.forEach(candidate => {
    const { bounds } = candidate;
    if (
      candidate.levelKey === levelKey &&
      bounds != null &&
      bounds.xMin <= viewport.xMin &&
      bounds.xMax >= viewport.xMax &&
      bounds.yMin <= viewport.yMin &&
      bounds.yMax >= viewport.yMax &&
      getArea(bounds) <= getArea(wanted) * WINDOW_REUSE_AREA &&
      (best?.bounds == null || getArea(bounds) < getArea(best.bounds))
    ) {
      best = candidate;
    }
  });
  return best;
}

/**
 * Reduces a `choropleth` series to what a plot can show at its zoom.
 *
 * Series with up to {@link CHOROPLETH_MAX_WHOLE_VERTICES} vertices and
 * {@link CHOROPLETH_MAX_WHOLE_REGIONS} regions are returned whole. Larger
 * ones are simplified in three ways:
 *
 * - Outlines are snapped to a grid of at most
 *   {@link CHOROPLETH_GRID_PIXELS} pixels, a power of two fraction of the
 *   geometry's extent, dropping vertices that land together, spikes, and
 *   vertices on straight lines, and islands and holes a pixel or two across.
 *   Neighbours share their borders' vertices, and each step only looks at a
 *   vertex and its neighbours, so they stay joined without cracks.
 * - Regions smaller than one and a half to three pixels across, or left
 *   with no area, are merged into cells of that size, by where they fall,
 *   each drawn as a square of the mean of its regions' values, weighted by area. So a million regions zoomed out
 *   draw as about as many squares as there are pixels, without leaving holes.
 * - When a level of detail is still too large to return whole, only the
 *   regions near the viewport are returned, in a window aligned to tiles
 *   about a quarter of the viewport across. A window is reused while it
 *   covers the viewport, so panning within it, and zooming in until the next
 *   level of detail, return the same regions.
 *
 * Levels and windows are cached by geometry, so a request whose values have
 * changed but whose outlines have not returns the same geometry object as
 * before, which renderers keep without uploading it again. Outlines are
 * snapped in the request's scales, as they are drawn.
 */
export const choroplethDownsampler: Downsampler = (input, request) => {
  const { geometry } = input;
  if (geometry == null) {
    return input;
  }
  const regionCount = getRegionCount(geometry);
  if (
    getRegionVertexCount(geometry) <= CHOROPLETH_MAX_WHOLE_VERTICES &&
    regionCount <= CHOROPLETH_MAX_WHOLE_REGIONS
  ) {
    return input;
  }
  const xScale = request.xScale ?? linearScale;
  const yScale = request.yScale ?? linearScale;
  const scaled = getScaledGeometry(geometry, xScale, yScale);
  const { viewport, pixelSize } = request;
  const xMin = xScale.toPlot(viewport.xMin);
  const xMax = xScale.toPlot(viewport.xMax);
  const yMin = yScale.toPlot(viewport.yMin);
  const yMax = yScale.toPlot(viewport.yMax);
  const xPerPixel = (xMax - xMin) / pixelSize.width;
  const yPerPixel = (yMax - yMin) / pixelSize.height;
  const perPixel = Math.min(xPerPixel, yPerPixel);
  if (
    scaled == null ||
    !(perPixel > 0) ||
    !Number.isFinite(perPixel) ||
    !Number.isFinite(xMin + xMax + yMin + yMax)
  ) {
    return input;
  }
  const levelIndex = Math.min(
    MAX_LEVEL,
    Math.max(
      0,
      Math.ceil(Math.log2(scaled.extent / (perPixel * CHOROPLETH_GRID_PIXELS)))
    )
  );
  const level = getLevel(scaled, levelIndex);
  let window: Bounds | undefined;
  const levelKey = level.isFull ? 'full' : `${levelIndex}`;
  let key = levelKey;
  if (
    level.vertexCount > CHOROPLETH_MAX_WHOLE_VERTICES ||
    getRegionCount(level.geometry) + level.cells.count >
      CHOROPLETH_MAX_WHOLE_REGIONS
  ) {
    // Tiles are a power of two of the grid, so windows of a level line up
    const { bounds } = scaled;
    const base = level.isFull ? scaled.extent / 2 ** MAX_LEVEL : level.grid;
    const tile =
      base *
      2 **
        Math.max(
          0,
          Math.ceil(Math.log2(Math.max(xMax - xMin, yMax - yMin) / 4 / base))
        );
    const tx0 = Math.floor((xMin - bounds.xMin) / tile) - 1;
    const tx1 = Math.floor((xMax - bounds.xMin) / tile) + 1;
    const ty0 = Math.floor((yMin - bounds.yMin) / tile) - 1;
    const ty1 = Math.floor((yMax - bounds.yMin) / tile) + 1;
    window = {
      xMin: bounds.xMin + tx0 * tile,
      xMax: bounds.xMin + (tx1 + 1) * tile,
      yMin: bounds.yMin + ty0 * tile,
      yMax: bounds.yMin + (ty1 + 1) * tile,
    };
    key = `${key}:${tile}:${tx0}:${tx1}:${ty0}:${ty1}`;
  } else if (level.isFull) {
    return input;
  }

  let regionWindow =
    scaled.windows.get(key) ??
    (window != null
      ? findReusableWindow(scaled, levelKey, window, {
          xMin,
          xMax,
          yMin,
          yMax,
        })
      : undefined);
  if (regionWindow != null) {
    key = regionWindow.key;
    // Most recently used last
    scaled.windows.delete(key);
  } else {
    regionWindow = makeWindow(
      key,
      levelKey,
      input,
      scaled,
      level,
      window,
      xScale,
      yScale
    );
    if (scaled.windows.size >= CACHED_WINDOWS) {
      const oldest = scaled.windows.keys().next().value;
      if (oldest != null) {
        scaled.windows.delete(oldest);
      }
    }
  }
  scaled.windows.set(key, regionWindow);
  return {
    x: regionWindow.x,
    y: regionWindow.y,
    value: gatherValues(input, regionWindow, scaled.areas),
    geometry: regionWindow.geometry,
    length: regionWindow.sources.length,
  };
};
