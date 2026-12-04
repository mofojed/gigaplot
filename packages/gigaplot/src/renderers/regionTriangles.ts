import earcut from 'earcut';
import type { Bounds } from '../model/PlotTypes';
import {
  getRegionCount,
  getRegionGeometryBounds,
  getRegionSubset,
  type RegionGeometry,
} from '../model/regionGeometry';

/** Bytes per vertex of {@link RegionTriangles.vertices}: x and y f32, region u32. */
export const REGION_VERTEX_BYTES = 12;

/**
 * A region geometry as triangles for a GPU, relative to `origin` so f32 keeps
 * its precision.
 */
export interface RegionTriangles {
  origin: { x: number; y: number };
  /** Per vertex: x and y as f32, then its region as u32. */
  vertices: ArrayBuffer;
  vertexCount: number;
  /** Three vertex indexes per triangle. */
  indices: Uint32Array;
}

/** The outlines of a geometry's regions, relative to its triangles' origin. */
export interface RegionEdges {
  /** `x0, y0, x1, y1` of each edge. Cells of merged regions have none. */
  edges: Float32Array;
  count: number;
}

const cache = new WeakMap<RegionGeometry, RegionTriangles>();

const edgeCache = new WeakMap<
  RegionGeometry,
  { all?: RegionEdges; unique?: RegionEdges }
>();

/**
 * Earcut's triangles of single polygons, relative to each one's first
 * vertex, by polygon, for geometries others are made from. Filled in as
 * polygons are needed, so a window of a few regions of a large geometry only
 * triangulates those, and the next window reuses them. Fans are quicker to
 * make again than to keep, for a million grid cells.
 */
const polygonCache = new WeakMap<RegionGeometry, (Uint32Array | undefined)[]>();

/** True if the ring turns the same way at every vertex, so a fan fills it. */
function isConvexRing(
  coordinates: Float64Array,
  start: number,
  end: number
): boolean {
  const count = end - start;
  if (count <= 3) {
    return true;
  }
  let sign = 0;
  for (let i = 0; i < count; i += 1) {
    const a = start + i;
    const b = start + ((i + 1) % count);
    const c = start + ((i + 2) % count);
    const cross =
      (coordinates[b * 2] - coordinates[a * 2]) *
        (coordinates[c * 2 + 1] - coordinates[b * 2 + 1]) -
      (coordinates[b * 2 + 1] - coordinates[a * 2 + 1]) *
        (coordinates[c * 2] - coordinates[b * 2]);
    if (cross !== 0) {
      const turn = cross > 0 ? 1 : -1;
      if (sign === 0) {
        sign = turn;
      } else if (turn !== sign) {
        return false;
      }
    }
  }
  return true;
}

/** True if polygon `p` is a convex outline without holes, which a fan fills. */
function isFanPolygon(geometry: RegionGeometry, p: number): boolean {
  const { coordinates, ringStarts, polygonStarts } = geometry;
  return (
    polygonStarts[p + 1] - polygonStarts[p] === 1 &&
    isConvexRing(
      coordinates,
      ringStarts[polygonStarts[p]],
      ringStarts[polygonStarts[p] + 1]
    )
  );
}

/** A fan over `count` vertices, as indexes from the first. */
function makeFan(count: number): Uint32Array {
  const fan = new Uint32Array(Math.max(0, (count - 2) * 3));
  for (let v = 1; v + 1 < count; v += 1) {
    fan[(v - 1) * 3 + 1] = v;
    fan[(v - 1) * 3 + 2] = v + 1;
  }
  return fan;
}

/**
 * Triangles of polygon `p`, as indexes from its first vertex: a fan for a
 * convex outline without holes, such as a grid cell, and earcut otherwise.
 */
function triangulatePolygon(geometry: RegionGeometry, p: number): Uint32Array {
  const { coordinates, ringStarts, polygonStarts } = geometry;
  const firstRing = polygonStarts[p];
  const endRing = polygonStarts[p + 1];
  const start = ringStarts[firstRing];
  const end = ringStarts[endRing];
  if (isFanPolygon(geometry, p)) {
    return makeFan(end - start);
  }
  // Relative to the polygon's first vertex, which earcut's tests rely on
  const x0 = coordinates[start * 2];
  const y0 = coordinates[start * 2 + 1];
  const flat = new Float64Array((end - start) * 2);
  for (let v = start; v < end; v += 1) {
    flat[(v - start) * 2] = coordinates[v * 2] - x0;
    flat[(v - start) * 2 + 1] = coordinates[v * 2 + 1] - y0;
  }
  const holes: number[] = [];
  for (let ring = firstRing + 1; ring < endRing; ring += 1) {
    holes.push(ringStarts[ring] - start);
  }
  return Uint32Array.from(
    earcut(flat, holes.length > 0 ? holes : undefined, 2)
  );
}

/** Triangles of polygon `p` of a geometry others are made from, kept. */
function getPolygonTriangles(geometry: RegionGeometry, p: number): Uint32Array {
  let polygons = polygonCache.get(geometry);
  if (polygons == null) {
    polygons = new Array(geometry.polygonStarts.length - 1);
    polygonCache.set(geometry, polygons);
  }
  let triangles = polygons[p];
  if (triangles == null) {
    triangles = triangulatePolygon(geometry, p);
    polygons[p] = triangles;
  }
  return triangles;
}

function getOrigin(geometry: RegionGeometry): { x: number; y: number } {
  const bounds = getRegionGeometryBounds(geometry);
  return bounds == null
    ? { x: 0, y: 0 }
    : {
        x: (bounds.xMin + bounds.xMax) / 2,
        y: (bounds.yMin + bounds.yMax) / 2,
      };
}

/**
 * Triangulates every polygon of a geometry, once per geometry. A geometry
 * made of another's polygons, see {@link getRegionSubset}, reuses their
 * triangles, so windows of a large map only triangulate what is new to them.
 */
export function getRegionTriangles(geometry: RegionGeometry): RegionTriangles {
  const cached = cache.get(geometry);
  if (cached != null) {
    return cached;
  }
  const { coordinates, ringStarts, polygonStarts, regionStarts } = geometry;
  const origin = getOrigin(geometry);
  const vertexCount = coordinates.length / 2;
  const vertices = new ArrayBuffer(vertexCount * REGION_VERTEX_BYTES);
  const floats = new Float32Array(vertices);
  const regionIds = new Uint32Array(vertices);
  const regionCount = getRegionCount(geometry);
  for (let r = 0; r < regionCount; r += 1) {
    const vertexStart = ringStarts[polygonStarts[regionStarts[r]]];
    const vertexEnd = ringStarts[polygonStarts[regionStarts[r + 1]]];
    for (let v = vertexStart; v < vertexEnd; v += 1) {
      floats[v * 3] = coordinates[v * 2] - origin.x;
      floats[v * 3 + 1] = coordinates[v * 2 + 1] - origin.y;
      regionIds[v * 3 + 2] = r;
    }
  }

  const subset = getRegionSubset(geometry);
  // A polygon of n vertices and h holes has n + 2h - 2 triangles
  const indices = new Uint32Array(
    Math.max(0, (vertexCount + 2 * (ringStarts.length - 1)) * 3)
  );
  let indexCount = 0;
  const polygonCount = polygonStarts.length - 1;
  for (let p = 0; p < polygonCount; p += 1) {
    const start = ringStarts[polygonStarts[p]];
    const source = subset?.polygons[p] ?? -1;
    let triangles: Uint32Array;
    if (isFanPolygon(geometry, p)) {
      triangles = makeFan(ringStarts[polygonStarts[p] + 1] - start);
    } else if (subset != null && source >= 0) {
      triangles = getPolygonTriangles(subset.parent, source);
    } else {
      triangles = triangulatePolygon(geometry, p);
    }
    for (let i = 0; i < triangles.length; i += 1) {
      indices[indexCount + i] = start + triangles[i];
    }
    indexCount += triangles.length;
  }

  const triangles: RegionTriangles = {
    origin,
    vertices,
    vertexCount,
    indices: indices.slice(0, indexCount),
  };
  cache.set(geometry, triangles);
  return triangles;
}

/**
 * Drops edges that repeat another, either way round, comparing their
 * vertices' f32 bits. Neighbouring regions share the vertices of their common
 * border, so it would otherwise be drawn twice.
 */
function dedupeEdges(edges: Float32Array, count: number): Float32Array {
  const bits = new Uint32Array(edges.buffer, edges.byteOffset, count * 4);
  let size = 1;
  while (size < count * 2) {
    size *= 2;
  }
  const slots = new Int32Array(size).fill(-1);
  const kept = new Uint8Array(count);
  let keptCount = 0;
  const isForward = (base: number): boolean =>
    edges[base] < edges[base + 2] ||
    (edges[base] === edges[base + 2] && edges[base + 1] <= edges[base + 3]);
  for (let e = 0; e < count; e += 1) {
    const base = e * 4;
    // Ordered by their ends, so an edge matches its reverse
    const forward = isForward(base);
    const a0 = bits[forward ? base : base + 2];
    const a1 = bits[forward ? base + 1 : base + 3];
    const b0 = bits[forward ? base + 2 : base];
    const b1 = bits[forward ? base + 3 : base + 1];
    /* eslint-disable no-bitwise -- hashing bits */
    let hash = Math.imul(a0 ^ 0x9e3779b9, 0x85ebca6b);
    hash = Math.imul(hash ^ a1, 0xc2b2ae35);
    hash = Math.imul(hash ^ b0, 0x85ebca6b);
    hash = Math.imul(hash ^ b1, 0xc2b2ae35);
    let slot = (hash ^ (hash >>> 16)) & (size - 1);
    /* eslint-enable no-bitwise */
    let isDuplicate = false;
    while (slots[slot] >= 0) {
      const other = slots[slot] * 4;
      const otherForward = isForward(other);
      if (
        bits[otherForward ? other : other + 2] === a0 &&
        bits[otherForward ? other + 1 : other + 3] === a1 &&
        bits[otherForward ? other + 2 : other] === b0 &&
        bits[otherForward ? other + 3 : other + 1] === b1
      ) {
        isDuplicate = true;
        break;
      }
      // eslint-disable-next-line no-bitwise
      slot = (slot + 1) & (size - 1);
    }
    if (!isDuplicate) {
      slots[slot] = e;
      kept[e] = 1;
      keptCount += 1;
    }
  }
  if (keptCount === count) {
    return edges.subarray(0, count * 4);
  }
  const unique = new Float32Array(keptCount * 4);
  let to = 0;
  for (let e = 0; e < count; e += 1) {
    if (kept[e] === 1) {
      unique.set(edges.subarray(e * 4, e * 4 + 4), to * 4);
      to += 1;
    }
  }
  return unique;
}

/**
 * The edges of every ring, to outline regions with, relative to the origin
 * of {@link getRegionTriangles}. With `unique`, a border two regions share
 * is listed once, so a translucent outline is no darker there than anywhere
 * else; an opaque one looks the same either way, without the cost of
 * finding them. Kept per geometry.
 */
export function getRegionEdges(
  geometry: RegionGeometry,
  unique: boolean
): RegionEdges {
  let cached = edgeCache.get(geometry);
  if (cached == null) {
    cached = {};
    edgeCache.set(geometry, cached);
  }
  const kept = unique ? cached.unique : cached.all;
  if (kept != null) {
    return kept;
  }
  // From the triangles' vertices, so outlines share their origin
  const { vertices } = getRegionTriangles(geometry);
  const floats = new Float32Array(vertices);
  const { ringStarts, polygonStarts, regionStarts, merged } = geometry;
  const regionCount = getRegionCount(geometry);
  let count = 0;
  for (let r = 0; r < regionCount; r += 1) {
    if (merged?.[r] !== 1) {
      count +=
        ringStarts[polygonStarts[regionStarts[r + 1]]] -
        ringStarts[polygonStarts[regionStarts[r]]];
    }
  }
  const edges = new Float32Array(count * 4);
  let edge = 0;
  for (let r = 0; r < regionCount; r += 1) {
    if (merged?.[r] !== 1) {
      for (
        let ring = polygonStarts[regionStarts[r]];
        ring < polygonStarts[regionStarts[r + 1]];
        ring += 1
      ) {
        const start = ringStarts[ring];
        const end = ringStarts[ring + 1];
        for (let v = start; v < end; v += 1) {
          const next = v + 1 < end ? v + 1 : start;
          edges[edge * 4] = floats[v * 3];
          edges[edge * 4 + 1] = floats[v * 3 + 1];
          edges[edge * 4 + 2] = floats[next * 3];
          edges[edge * 4 + 3] = floats[next * 3 + 1];
          edge += 1;
        }
      }
    }
  }
  const listed = unique ? dedupeEdges(edges, count) : edges;
  const result = { edges: listed, count: listed.length / 4 };
  if (unique) {
    cached.unique = result;
  } else {
    cached.all = result;
  }
  return result;
}

/**
 * True if the regions of a geometry average at least `minSize` pixels across
 * where they are drawn, `viewport` onto `width` by `height` pixels, so their
 * outlines are worth drawing.
 */
export function isRegionOutlineVisible(
  geometry: RegionGeometry,
  viewport: Bounds,
  width: number,
  height: number,
  minSize: number
): boolean {
  const bounds = getRegionGeometryBounds(geometry);
  const count = getRegionCount(geometry);
  if (bounds == null || count === 0) {
    return false;
  }
  const pixelArea =
    ((bounds.xMax - bounds.xMin) / (viewport.xMax - viewport.xMin)) *
    width *
    (((bounds.yMax - bounds.yMin) / (viewport.yMax - viewport.yMin)) * height);
  return !(pixelArea / count < minSize * minSize);
}
