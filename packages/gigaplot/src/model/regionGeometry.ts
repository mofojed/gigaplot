import type { Bounds } from './PlotTypes';

/**
 * The outlines of the regions of a `choropleth` series, such as countries or
 * the cells of a grid, packed into flat arrays so millions of them cost a
 * handful of allocations.
 *
 * A region is any number of polygons, and a polygon is an outer ring followed
 * by the rings of its holes. Rings are not closed: the last vertex joins back
 * to the first. Polygons of a region are expected not to overlap, so filling
 * every ring of a region even-odd draws it.
 *
 * Geometry is immutable once made. Series data, renderers, and downsamplers
 * share one geometry by reference, and cache what they derive from it, such
 * as triangles, by its identity. Make a new one to change any outline.
 */
export interface RegionGeometry {
  /** X and y of every vertex, interleaved: `x0, y0, x1, y1, ...`. */
  readonly coordinates: Float64Array;
  /** The first vertex of each ring, then the vertex count: rings + 1 entries. */
  readonly ringStarts: Uint32Array;
  /** The first ring of each polygon, then the ring count: polygons + 1 entries. */
  readonly polygonStarts: Uint32Array;
  /** The first polygon of each region, then the polygon count: regions + 1 entries. */
  readonly regionStarts: Uint32Array;
  /** Each region's name, for tooltips. */
  readonly names?: readonly (string | undefined)[];
  /**
   * How many regions of the original data each region stands for, where a
   * downsampler merged regions too small to see into cells of a pixel or so.
   * 1 when absent.
   */
  readonly counts?: Uint32Array;
  /**
   * 1 for each region that is such a cell, a square standing in for the
   * regions in it, which is drawn without an outline.
   */
  readonly merged?: Uint8Array;
}

/** `[x, y]`, as in GeoJSON. Anything past y, such as altitude, is ignored. */
export type RegionPosition = readonly number[];

/** A ring's vertices. A closing vertex equal to the first is dropped. */
export type RegionRing = readonly RegionPosition[];

/** An outer ring, then the rings of any holes, as a GeoJSON `Polygon`. */
export type RegionPolygon = readonly RegionRing[];

/** Number of regions in a geometry. */
export function getRegionCount(geometry: RegionGeometry): number {
  return geometry.regionStarts.length - 1;
}

/** Number of vertices in a geometry. */
export function getRegionVertexCount(geometry: RegionGeometry): number {
  return geometry.ringStarts[geometry.ringStarts.length - 1] ?? 0;
}

/**
 * Packs regions into a {@link RegionGeometry}, appending rings one at a
 * time. Rings with fewer than three vertices are dropped, as is a polygon
 * whose outer ring is, so a region may end up with no polygons.
 */
export class RegionGeometryBuilder {
  private coordinates: number[] = [];

  private ringStarts: number[] = [0];

  private polygonStarts: number[] = [0];

  private regionStarts: number[] = [0];

  private names: (string | undefined)[] = [];

  private hasNames = false;

  private ringCount = 0;

  private polygonCount = 0;

  /** True while the polygon being added has a kept outer ring. */
  private isPolygonOpen = false;

  /** Starts a polygon; its first ring added is its outline. */
  beginPolygon(): void {
    this.isPolygonOpen = false;
  }

  /**
   * Adds a ring to the polygon begun last: its outline, if it is the first,
   * otherwise a hole. Returns false if the ring was dropped.
   */
  addRing(ring: RegionRing): boolean {
    let count = ring.length;
    // A closing vertex repeats the first
    if (
      count > 1 &&
      ring[0][0] === ring[count - 1][0] &&
      ring[0][1] === ring[count - 1][1]
    ) {
      count -= 1;
    }
    let finite = 0;
    for (let i = 0; i < count; i += 1) {
      if (Number.isFinite(ring[i][0]) && Number.isFinite(ring[i][1])) {
        finite += 1;
      }
    }
    if (finite < 3) {
      return false;
    }
    const isOutline = !this.isPolygonOpen;
    for (let i = 0; i < count; i += 1) {
      const [x, y] = ring[i];
      if (Number.isFinite(x) && Number.isFinite(y)) {
        this.coordinates.push(x, y);
      }
    }
    this.ringCount += 1;
    this.ringStarts.push(this.coordinates.length / 2);
    if (isOutline) {
      this.isPolygonOpen = true;
      this.polygonCount += 1;
      this.polygonStarts.push(this.ringCount);
    } else {
      this.polygonStarts[this.polygonCount] = this.ringCount;
    }
    return true;
  }

  /** Adds a polygon: an outer ring, then any holes. */
  addPolygon(polygon: RegionPolygon): void {
    this.beginPolygon();
    for (let i = 0; i < polygon.length; i += 1) {
      // Holes of a polygon without an outline are dropped with it
      if (!this.addRing(polygon[i]) && i === 0) {
        return;
      }
    }
  }

  /** Ends the region whose polygons were added since the last one ended. */
  endRegion(name?: string): void {
    this.regionStarts.push(this.polygonCount);
    this.names.push(name);
    if (name != null) {
      this.hasNames = true;
    }
    this.isPolygonOpen = false;
  }

  /** Adds a region of polygons, as GeoJSON `MultiPolygon` coordinates. */
  addRegion(polygons: readonly RegionPolygon[], name?: string): void {
    for (let i = 0; i < polygons.length; i += 1) {
      this.addPolygon(polygons[i]);
    }
    this.endRegion(name);
  }

  build(): RegionGeometry {
    return {
      coordinates: Float64Array.from(this.coordinates),
      ringStarts: Uint32Array.from(this.ringStarts),
      polygonStarts: Uint32Array.from(this.polygonStarts),
      regionStarts: Uint32Array.from(this.regionStarts),
      ...(this.hasNames ? { names: this.names } : {}),
    };
  }
}

/**
 * Makes a geometry of regions, each given as the coordinates of a GeoJSON
 * `MultiPolygon`: polygons, of rings, of `[x, y]` positions.
 */
export function createRegionGeometry(
  regions: readonly (readonly RegionPolygon[])[],
  names?: readonly (string | undefined)[]
): RegionGeometry {
  const builder = new RegionGeometryBuilder();
  for (let i = 0; i < regions.length; i += 1) {
    builder.addRegion(regions[i], names?.[i]);
  }
  return builder.build();
}

/** The parts of GeoJSON {@link regionGeometryFromGeoJSON} reads. */
export interface GeoJSONGeometryLike {
  type: string;
  coordinates?: unknown;
  geometries?: readonly GeoJSONGeometryLike[];
}

export interface GeoJSONFeatureLike {
  type?: string;
  id?: string | number;
  properties?: Record<string, unknown> | null;
  geometry: GeoJSONGeometryLike | null;
}

export interface GeoJSONFeatureCollectionLike {
  type?: string;
  features: readonly GeoJSONFeatureLike[];
}

export interface RegionGeometryFromGeoJSONOptions {
  /**
   * Where each feature's id is read from: `id` for the feature's own id, the
   * default, or the name of one of its properties, optionally prefixed with
   * `properties.` as plotly's `featureidkey` is.
   */
  idKey?: string;
  /** The property naming each region in tooltips. Defaults to its id. */
  nameKey?: string;
  /**
   * Treats x as longitude in degrees, joining rings that cross the
   * antimeridian, from 180 to -180, across it rather than the long way round
   * the map, and closing a ring around a pole through the pole. Each polygon
   * of a region is then moved by whole turns to within half a turn of its
   * largest, so islands either side of the antimeridian stay together. A
   * region crossing it then reaches past 180, such as the east of Russia.
   */
  unwrapLongitude?: boolean;
}

export interface RegionGeometryWithIds {
  geometry: RegionGeometry;
  /** Each region's id, in order, for matching values to regions. */
  ids: string[];
}

function readFeatureKey(
  feature: GeoJSONFeatureLike,
  key: string
): string | undefined {
  const value =
    key === 'id'
      ? feature.id
      : feature.properties?.[key.replace(/^properties\./, '')];
  return value == null ? undefined : String(value);
}

/**
 * A ring of longitudes and latitudes made continuous across the antimeridian:
 * each step of more than 180 degrees is taken the short way, by moving the
 * rest of the ring a turn. A ring that ends a turn from where it started
 * goes around a pole, so it is closed along the pole nearest its middle.
 * The ring is then moved by whole turns so most of it stays between -180
 * and 180.
 */
export function unwrapLongitudeRing(ring: RegionRing): RegionRing {
  if (ring.length < 2) {
    return ring;
  }
  const unwrapped: [number, number][] = [];
  let offset = 0;
  let previous = Number.NaN;
  let latitudes = 0;
  let longitudes = 0;
  for (let i = 0; i < ring.length; i += 1) {
    let x = ring[i][0] + offset;
    const y = ring[i][1];
    if (x - previous > 180) {
      offset -= 360;
      x -= 360;
    } else if (x - previous < -180) {
      offset += 360;
      x += 360;
    }
    unwrapped.push([x, y]);
    previous = x;
    latitudes += y;
    longitudes += x;
  }
  const turns = Math.round(longitudes / ring.length / 360);
  if (turns !== 0) {
    for (let i = 0; i < unwrapped.length; i += 1) {
      unwrapped[i][0] -= turns * 360;
    }
  }
  const first = unwrapped[0];
  const last = unwrapped[unwrapped.length - 1];
  if (Math.abs(last[0] - first[0]) > 180) {
    const pole = latitudes < 0 ? -90 : 90;
    unwrapped.push([last[0], pole], [first[0], pole]);
  }
  return unwrapped;
}

/** The polygons of a GeoJSON geometry, of any kind. */
function collectGeoJSONPolygons(
  geometry: GeoJSONGeometryLike | null | undefined,
  polygons: RegionPolygon[]
): RegionPolygon[] {
  if (geometry?.type === 'Polygon') {
    polygons.push(geometry.coordinates as RegionPolygon);
  } else if (geometry?.type === 'MultiPolygon') {
    polygons.push(...(geometry.coordinates as readonly RegionPolygon[]));
  } else if (geometry?.type === 'GeometryCollection') {
    geometry.geometries?.forEach(part =>
      collectGeoJSONPolygons(part, polygons)
    );
  }
  return polygons;
}

/** The extent of a polygon's outline along x and y. */
function getOutlineExtent(polygon: RegionPolygon): {
  xMin: number;
  xMax: number;
  area: number;
} {
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  (polygon[0] ?? []).forEach(([x, y]) => {
    xMin = Math.min(xMin, x);
    xMax = Math.max(xMax, x);
    yMin = Math.min(yMin, y);
    yMax = Math.max(yMax, y);
  });
  return { xMin, xMax, area: (xMax - xMin) * (yMax - yMin) };
}

/**
 * A region's polygons in longitude and latitude, each continuous across the
 * antimeridian, and those within a quarter turn of it moved by whole turns
 * to within half a turn of its largest, so islands either side of the
 * antimeridian, such as the Aleutians, stay beside the rest of their region.
 * Others are left where they are, however far away, such as a territory in
 * another ocean.
 */
function unwrapLongitudePolygons(
  polygons: readonly RegionPolygon[]
): RegionPolygon[] {
  const unwrapped = polygons.map(polygon => polygon.map(unwrapLongitudeRing));
  const extents = unwrapped.map(getOutlineExtent);
  let largest = 0;
  extents.forEach((extent, i) => {
    if (extent.area > extents[largest].area) {
      largest = i;
    }
  });
  const reference =
    extents.length > 0
      ? (extents[largest].xMin + extents[largest].xMax) / 2
      : 0;
  return unwrapped.map((polygon, i) => {
    const middle = (extents[i].xMin + extents[i].xMax) / 2;
    const turns =
      Math.abs(middle) >= 90 ? Math.round((middle - reference) / 360) : 0;
    return turns === 0 || !Number.isFinite(turns)
      ? polygon
      : polygon.map(ring =>
          ring.map(([x, y]) => [x - turns * 360, y] as [number, number])
        );
  });
}

function hasPolygons(geometry: GeoJSONGeometryLike | null): boolean {
  if (geometry == null) {
    return false;
  }
  if (geometry.type === 'GeometryCollection') {
    return geometry.geometries?.some(hasPolygons) ?? false;
  }
  return geometry.type === 'Polygon' || geometry.type === 'MultiPolygon';
}

/**
 * Reads the polygons of GeoJSON features into a geometry, a region per
 * feature, in order. Features with no polygons, such as points and lines,
 * are skipped. Coordinates are used as they are, so longitude is x and
 * latitude y.
 */
export function regionGeometryFromGeoJSON(
  geojson:
    | GeoJSONFeatureCollectionLike
    | GeoJSONFeatureLike
    | readonly GeoJSONFeatureLike[],
  {
    idKey = 'id',
    nameKey,
    unwrapLongitude = false,
  }: RegionGeometryFromGeoJSONOptions = {}
): RegionGeometryWithIds {
  let features: readonly GeoJSONFeatureLike[];
  if (Array.isArray(geojson)) {
    features = geojson;
  } else if ('features' in geojson) {
    features = geojson.features;
  } else {
    features = [geojson as GeoJSONFeatureLike];
  }
  const builder = new RegionGeometryBuilder();
  const ids: string[] = [];
  for (let i = 0; i < features.length; i += 1) {
    const feature = features[i];
    if (hasPolygons(feature.geometry)) {
      const id = readFeatureKey(feature, idKey) ?? String(i);
      const polygons = collectGeoJSONPolygons(feature.geometry, []);
      (unwrapLongitude ? unwrapLongitudePolygons(polygons) : polygons).forEach(
        polygon => builder.addPolygon(polygon)
      );
      builder.endRegion(
        nameKey != null ? (readFeatureKey(feature, nameKey) ?? id) : id
      );
      ids.push(id);
    }
  }
  return { geometry: builder.build(), ids };
}

/**
 * Twice the signed area of ring `ring`: positive when its vertices run
 * counterclockwise with y up.
 */
export function getRingDoubleArea(
  geometry: RegionGeometry,
  ring: number
): number {
  const { coordinates, ringStarts } = geometry;
  const start = ringStarts[ring];
  const end = ringStarts[ring + 1];
  if (end - start < 3) {
    return 0;
  }
  // Relative to the first vertex, so large coordinates keep their precision
  const x0 = coordinates[start * 2];
  const y0 = coordinates[start * 2 + 1];
  let sum = 0;
  let previousX = 0;
  let previousY = 0;
  for (let v = start + 1; v < end; v += 1) {
    const x = coordinates[v * 2] - x0;
    const y = coordinates[v * 2 + 1] - y0;
    sum += previousX * y - x * previousY;
    previousX = x;
    previousY = y;
  }
  return sum;
}

interface RegionGeometryInfo {
  bounds?: Bounds;
  /** Per region: xMin, yMin, xMax, yMax, NaN for a region with no polygons. */
  regionBounds?: Float64Array;
  areas?: Float64Array;
  labels?: Float64Array;
  index?: RegionGridIndex;
}

const infos = new WeakMap<RegionGeometry, RegionGeometryInfo>();

function getInfo(geometry: RegionGeometry): RegionGeometryInfo {
  let info = infos.get(geometry);
  if (info == null) {
    info = {};
    infos.set(geometry, info);
  }
  return info;
}

/**
 * Each region's bounding box, as `xMin, yMin, xMax, yMax` per region, NaN for
 * a region with no polygons. Computed once per geometry.
 */
export function getRegionBounds(geometry: RegionGeometry): Float64Array {
  const info = getInfo(geometry);
  if (info.regionBounds == null) {
    const { coordinates, ringStarts, polygonStarts, regionStarts } = geometry;
    const count = getRegionCount(geometry);
    const bounds = new Float64Array(count * 4).fill(Number.NaN);
    for (let r = 0; r < count; r += 1) {
      const firstVertex = ringStarts[polygonStarts[regionStarts[r]]];
      const endVertex = ringStarts[polygonStarts[regionStarts[r + 1]]];
      if (endVertex > firstVertex) {
        let xMin = Infinity;
        let yMin = Infinity;
        let xMax = -Infinity;
        let yMax = -Infinity;
        for (let v = firstVertex; v < endVertex; v += 1) {
          const x = coordinates[v * 2];
          const y = coordinates[v * 2 + 1];
          if (x < xMin) xMin = x;
          if (x > xMax) xMax = x;
          if (y < yMin) yMin = y;
          if (y > yMax) yMax = y;
        }
        bounds[r * 4] = xMin;
        bounds[r * 4 + 1] = yMin;
        bounds[r * 4 + 2] = xMax;
        bounds[r * 4 + 3] = yMax;
      }
    }
    info.regionBounds = bounds;
  }
  return info.regionBounds;
}

/** The bounds of every region together, or undefined with no vertices. */
export function getRegionGeometryBounds(
  geometry: RegionGeometry
): Bounds | undefined {
  const info = getInfo(geometry);
  if (info.bounds == null) {
    const { coordinates } = geometry;
    let xMin = Infinity;
    let yMin = Infinity;
    let xMax = -Infinity;
    let yMax = -Infinity;
    for (let i = 0; i < coordinates.length; i += 2) {
      const x = coordinates[i];
      const y = coordinates[i + 1];
      if (x < xMin) xMin = x;
      if (x > xMax) xMax = x;
      if (y < yMin) yMin = y;
      if (y > yMax) yMax = y;
    }
    if (!Number.isFinite(xMin)) {
      return undefined;
    }
    info.bounds = { xMin, xMax, yMin, yMax };
  }
  return info.bounds;
}

/**
 * Each region's area: its outlines less its holes, in the geometry's units
 * squared. Computed once per geometry.
 */
export function getRegionAreas(geometry: RegionGeometry): Float64Array {
  const info = getInfo(geometry);
  if (info.areas == null) {
    const { polygonStarts, regionStarts } = geometry;
    const count = getRegionCount(geometry);
    const areas = new Float64Array(count);
    for (let r = 0; r < count; r += 1) {
      let area = 0;
      for (let p = regionStarts[r]; p < regionStarts[r + 1]; p += 1) {
        const firstRing = polygonStarts[p];
        area += Math.abs(getRingDoubleArea(geometry, firstRing)) / 2;
        for (let h = firstRing + 1; h < polygonStarts[p + 1]; h += 1) {
          area -= Math.abs(getRingDoubleArea(geometry, h)) / 2;
        }
      }
      areas[r] = Math.max(0, area);
    }
    info.areas = areas;
  }
  return info.areas;
}

/**
 * A point to place each region at, as `x, y` per region: the centroid of
 * its largest polygon's outline, or NaN for a region with no polygons.
 * Computed once per geometry.
 */
export function getRegionLabelPoints(geometry: RegionGeometry): Float64Array {
  const info = getInfo(geometry);
  if (info.labels == null) {
    const { coordinates, ringStarts, polygonStarts, regionStarts } = geometry;
    const count = getRegionCount(geometry);
    const labels = new Float64Array(count * 2).fill(Number.NaN);
    for (let r = 0; r < count; r += 1) {
      let largest = -1;
      let largestArea = -1;
      for (let p = regionStarts[r]; p < regionStarts[r + 1]; p += 1) {
        const area = Math.abs(getRingDoubleArea(geometry, polygonStarts[p]));
        if (area > largestArea) {
          largest = p;
          largestArea = area;
        }
      }
      if (largest >= 0) {
        const ring = polygonStarts[largest];
        const start = ringStarts[ring];
        const end = ringStarts[ring + 1];
        const x0 = coordinates[start * 2];
        const y0 = coordinates[start * 2 + 1];
        let cx = 0;
        let cy = 0;
        let doubleArea = 0;
        for (let v = start; v < end; v += 1) {
          const next = v + 1 < end ? v + 1 : start;
          const ax = coordinates[v * 2] - x0;
          const ay = coordinates[v * 2 + 1] - y0;
          const bx = coordinates[next * 2] - x0;
          const by = coordinates[next * 2 + 1] - y0;
          const cross = ax * by - bx * ay;
          doubleArea += cross;
          cx += (ax + bx) * cross;
          cy += (ay + by) * cross;
        }
        if (doubleArea !== 0) {
          labels[r * 2] = x0 + cx / (3 * doubleArea);
          labels[r * 2 + 1] = y0 + cy / (3 * doubleArea);
        } else {
          // A degenerate outline is placed at its middle
          const bounds = getRegionBounds(geometry);
          labels[r * 2] = (bounds[r * 4] + bounds[r * 4 + 2]) / 2;
          labels[r * 2 + 1] = (bounds[r * 4 + 1] + bounds[r * 4 + 3]) / 2;
        }
      }
    }
    info.labels = labels;
  }
  return info.labels;
}

/**
 * A copy of the geometry with every vertex moved by `toX` and `toY`, sharing
 * the original's rings, names, and counts.
 */
export function mapRegionGeometry(
  geometry: RegionGeometry,
  toX: (x: number) => number,
  toY: (y: number) => number
): RegionGeometry {
  const { coordinates } = geometry;
  const mapped = new Float64Array(coordinates.length);
  for (let i = 0; i < coordinates.length; i += 2) {
    mapped[i] = toX(coordinates[i]);
    mapped[i + 1] = toY(coordinates[i + 1]);
  }
  return { ...geometry, coordinates: mapped };
}

/**
 * Like {@link mapRegionGeometry}, but moves the vertices only when the
 * coordinates are first read, for geometry that may never be, such as a
 * downsampler's result in data units, which a plot maps straight back to
 * the plot units it already has.
 */
export function mapRegionGeometryLazily(
  geometry: RegionGeometry,
  toX: (x: number) => number,
  toY: (y: number) => number
): RegionGeometry {
  const { coordinates, ...rest } = geometry;
  let mapped: Float64Array | undefined;
  return Object.defineProperty({ ...rest }, 'coordinates', {
    enumerable: true,
    get: () => {
      if (mapped == null) {
        mapped = new Float64Array(coordinates.length);
        for (let i = 0; i < coordinates.length; i += 2) {
          mapped[i] = toX(coordinates[i]);
          mapped[i + 1] = toY(coordinates[i + 1]);
        }
      }
      return mapped;
    },
  }) as RegionGeometry;
}

/**
 * Where a geometry's polygons came from, for one made of whole polygons of
 * another, with exactly their vertices in order, such as a downsampler's
 * window of regions. What is worked out for a polygon of the original, such
 * as its triangles, holds for its copy too.
 */
export interface RegionSubset {
  parent: RegionGeometry;
  /** The polygon of `parent` each polygon is, or -1 for one of its own. */
  polygons: Int32Array;
}

const subsets = new WeakMap<RegionGeometry, RegionSubset>();

/** Records that `geometry`'s polygons are copies of `subset.parent`'s. */
export function setRegionSubset(
  geometry: RegionGeometry,
  subset: RegionSubset
): void {
  subsets.set(geometry, subset);
}

/** Where `geometry`'s polygons came from, if recorded. */
export function getRegionSubset(
  geometry: RegionGeometry
): RegionSubset | undefined {
  return subsets.get(geometry);
}

/** True if point `x`, `y` is inside ring `ring`, by crossings. */
function isInRing(
  geometry: RegionGeometry,
  ring: number,
  x: number,
  y: number
): boolean {
  const { coordinates, ringStarts } = geometry;
  const start = ringStarts[ring];
  const end = ringStarts[ring + 1];
  let isInside = false;
  let previous = end - 1;
  for (let v = start; v < end; v += 1) {
    const ax = coordinates[v * 2];
    const ay = coordinates[v * 2 + 1];
    const bx = coordinates[previous * 2];
    const by = coordinates[previous * 2 + 1];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) {
      isInside = !isInside;
    }
    previous = v;
  }
  return isInside;
}

/** True if point `x`, `y` is inside region `region`, filled even-odd. */
export function isInRegion(
  geometry: RegionGeometry,
  region: number,
  x: number,
  y: number
): boolean {
  const { polygonStarts, regionStarts } = geometry;
  const firstRing = polygonStarts[regionStarts[region]];
  const endRing = polygonStarts[regionStarts[region + 1]];
  let isInside = false;
  for (let ring = firstRing; ring < endRing; ring += 1) {
    if (isInRing(geometry, ring, x, y)) {
      isInside = !isInside;
    }
  }
  return isInside;
}

/** Regions by the cells of a grid their bounds overlap, for hit testing. */
interface RegionGridIndex {
  xMin: number;
  yMin: number;
  cellWidth: number;
  cellHeight: number;
  columns: number;
  rows: number;
  /** Start of each cell's regions in `regions`, then the end. */
  cellStarts: Uint32Array;
  regions: Uint32Array;
}

/** A region spanning more cells than this is listed in each anyway. */
const MAX_INDEX_CELLS = 1 << 22;

function buildGridIndex(geometry: RegionGeometry): RegionGridIndex | undefined {
  const bounds = getRegionGeometryBounds(geometry);
  if (bounds == null) {
    return undefined;
  }
  const count = getRegionCount(geometry);
  const regionBounds = getRegionBounds(geometry);
  const width = Math.max(bounds.xMax - bounds.xMin, Number.MIN_VALUE);
  const height = Math.max(bounds.yMax - bounds.yMin, Number.MIN_VALUE);
  // About one region per cell, in cells about as wide as they are tall
  const cells = Math.min(MAX_INDEX_CELLS, Math.max(1, count));
  const columns = Math.max(
    1,
    Math.min(cells, Math.round(Math.sqrt((cells * width) / height)))
  );
  const rows = Math.max(1, Math.min(cells, Math.round(cells / columns)));
  const cellWidth = width / columns;
  const cellHeight = height / rows;
  const span = (r: number) => {
    const c0 = Math.min(
      columns - 1,
      Math.max(0, Math.floor((regionBounds[r * 4] - bounds.xMin) / cellWidth))
    );
    const c1 = Math.min(
      columns - 1,
      Math.max(
        0,
        Math.floor((regionBounds[r * 4 + 2] - bounds.xMin) / cellWidth)
      )
    );
    const r0 = Math.min(
      rows - 1,
      Math.max(
        0,
        Math.floor((regionBounds[r * 4 + 1] - bounds.yMin) / cellHeight)
      )
    );
    const r1 = Math.min(
      rows - 1,
      Math.max(
        0,
        Math.floor((regionBounds[r * 4 + 3] - bounds.yMin) / cellHeight)
      )
    );
    return [c0, c1, r0, r1];
  };
  const counts = new Uint32Array(columns * rows + 1);
  for (let r = 0; r < count; r += 1) {
    if (!Number.isNaN(regionBounds[r * 4])) {
      const [c0, c1, r0, r1] = span(r);
      for (let row = r0; row <= r1; row += 1) {
        for (let column = c0; column <= c1; column += 1) {
          counts[row * columns + column + 1] += 1;
        }
      }
    }
  }
  for (let i = 0; i < columns * rows; i += 1) {
    counts[i + 1] += counts[i];
  }
  const cursor = counts.slice(0, columns * rows);
  const regions = new Uint32Array(counts[columns * rows]);
  for (let r = 0; r < count; r += 1) {
    if (!Number.isNaN(regionBounds[r * 4])) {
      const [c0, c1, r0, r1] = span(r);
      for (let row = r0; row <= r1; row += 1) {
        for (let column = c0; column <= c1; column += 1) {
          const cell = row * columns + column;
          regions[cursor[cell]] = r;
          cursor[cell] += 1;
        }
      }
    }
  }
  return {
    xMin: bounds.xMin,
    yMin: bounds.yMin,
    cellWidth,
    cellHeight,
    columns,
    rows,
    cellStarts: counts,
    regions,
  };
}

/**
 * The region containing point `x`, `y`, among the first `length` regions, or
 * -1. Of overlapping regions, the last, which is drawn on top, wins. Builds a
 * grid index the first time, so each test after only checks regions near the
 * point.
 */
export function findRegionAt(
  geometry: RegionGeometry,
  x: number,
  y: number,
  length = getRegionCount(geometry)
): number {
  const info = getInfo(geometry);
  if (info.index == null) {
    info.index = buildGridIndex(geometry);
  }
  const { index } = info;
  if (index == null || !Number.isFinite(x) || !Number.isFinite(y)) {
    return -1;
  }
  const column = Math.floor((x - index.xMin) / index.cellWidth);
  const row = Math.floor((y - index.yMin) / index.cellHeight);
  // The far edges belong to the last cell
  const c = column === index.columns ? column - 1 : column;
  const r = row === index.rows ? row - 1 : row;
  if (c < 0 || r < 0 || c >= index.columns || r >= index.rows) {
    return -1;
  }
  const cell = r * index.columns + c;
  const regionBounds = getRegionBounds(geometry);
  let found = -1;
  for (let i = index.cellStarts[cell]; i < index.cellStarts[cell + 1]; i += 1) {
    const region = index.regions[i];
    if (
      region < length &&
      region > found &&
      x >= regionBounds[region * 4] &&
      x <= regionBounds[region * 4 + 2] &&
      y >= regionBounds[region * 4 + 1] &&
      y <= regionBounds[region * 4 + 3] &&
      isInRegion(geometry, region, x, y)
    ) {
      found = region;
    }
  }
  return found;
}
