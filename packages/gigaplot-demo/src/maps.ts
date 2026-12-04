import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import {
  createMercatorScale,
  createRandom,
  getRegionLabelPoints,
  regionGeometryFromGeoJSON,
  type GeoJSONFeatureCollectionLike,
  type RegionGeometryWithIds,
  type RegionGeometry,
} from "gigaplot";
import { LiveChoroplethSource } from "./sources/LiveChoroplethSource";

/** Mercator, so countries keep their shapes, as on a web map. */
const MERCATOR = createMercatorScale();

async function fetchFeatures(
  url: string,
  object: string,
): Promise<GeoJSONFeatureCollectionLike> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to load map ${url}: ${response.status}`);
  }
  const topology = (await response.json()) as Topology;
  return feature(
    topology,
    topology.objects[object] as GeometryCollection,
  ) as unknown as GeoJSONFeatureCollectionLike;
}

/**
 * Natural Earth's countries at 1:10m, half a million vertices, with a made
 * up index per country that drifts while streaming. Too detailed to draw
 * whole zoomed out, so outlines are simplified to the zoom and resolve as it
 * zooms in.
 */
export function createWorldSource(): LiveChoroplethSource {
  const random = createRandom(23);
  let bases = new Float64Array(0);
  return new LiveChoroplethSource([{ id: "index", name: "Index" }], {
    title: "World (made up index)",
    xAxisLabel: "Longitude",
    yAxisLabel: "Latitude",
    yScale: MERCATOR,
    intervalMs: 200,
    load: async () => {
      const { worldUrl } = await import("./mapUrls");
      const { geometry } = regionGeometryFromGeoJSON(
        await fetchFeatures(worldUrl, "countries"),
        { nameKey: "name", unwrapLongitude: true },
      );
      const labels = getRegionLabelPoints(geometry);
      const count = geometry.regionStarts.length - 1;
      bases = new Float64Array(count);
      for (let i = 0; i < count; i += 1) {
        // Higher toward the poles, with a country's own share on top
        const latitude = Math.abs(labels[i * 2 + 1]);
        bases[i] = 20 + latitude + random() * 30;
      }
      return [{ id: "index", geometry, values: bases.slice() }];
    },
    advance: (_id, values) => {
      for (let i = 0; i < values.length; i += 1) {
        values[i] += (bases[i] - values[i]) * 0.05 + (random() - 0.5) * 4;
      }
      return true;
    },
  });
}

/**
 * Every US county, with a made up jobless rate that ticks ten times a
 * second, under the outlines of the states, each the mean of its counties.
 * Small enough to draw whole, so each tick only uploads the new values.
 */
export function createCountiesSource(): LiveChoroplethSource {
  const random = createRandom(31);
  let bases = new Float64Array(0);
  let counties = new Float64Array(0);
  let stateOfCounty = new Int32Array(0);
  return new LiveChoroplethSource(
    [
      {
        id: "counties",
        name: "Jobless rate",
        valueFormatter: (value) => `${value.toFixed(1)}%`,
      },
      {
        id: "states",
        name: "State",
        valueFormatter: (value) => `${value.toFixed(1)}%`,
        // Outlines only, over the counties
        style: {
          colorScale: [{ color: "#000", opacity: 0 }],
          color: "rgba(240, 240, 238, 0.7)",
          lineWidth: 1,
          colorBar: false,
        },
      },
    ],
    {
      title: "US counties (made up rates)",
      xAxisLabel: "Longitude",
      yAxisLabel: "Latitude",
      yScale: MERCATOR,
      intervalMs: 100,
      load: async () => {
        const { countiesUrl, statesUrl } = await import("./mapUrls");
        const [countyFeatures, stateFeatures] = await Promise.all([
          fetchFeatures(countiesUrl, "counties"),
          fetchFeatures(statesUrl, "states"),
        ]);
        const county = readUsRegions(countyFeatures);
        const state = readUsRegions(stateFeatures);
        const labels = getRegionLabelPoints(county.geometry);
        bases = new Float64Array(county.ids.length);
        for (let i = 0; i < bases.length; i += 1) {
          // Regional swings, and each county's own
          const lon = labels[i * 2];
          const lat = labels[i * 2 + 1];
          bases[i] =
            5 + 2 * Math.sin(lon / 6) + 1.5 * Math.cos(lat / 3) + random() * 3;
        }
        counties = bases.slice();
        // A county's id starts with its state's
        const stateIndex = new Map(state.ids.map((id, i) => [id, i]));
        stateOfCounty = Int32Array.from(
          county.ids,
          (id) => stateIndex.get(id.slice(0, 2)) ?? -1,
        );
        return [
          { id: "counties", geometry: county.geometry, values: counties },
          {
            id: "states",
            geometry: state.geometry,
            values: meanByState(counties, stateOfCounty, state.ids.length),
          },
        ];
      },
      advance: (id, values) => {
        if (id === "counties") {
          for (let i = 0; i < values.length; i += 1) {
            values[i] = Math.max(
              0,
              values[i] +
                (bases[i] - values[i]) * 0.02 +
                (random() - 0.5) * 0.4,
            );
          }
          counties = values.slice();
        } else {
          values.set(meanByState(counties, stateOfCounty, values.length));
        }
        return true;
      },
    },
  );
}

/** Territories across the Pacific, which would stretch the map around the world. */
const PACIFIC_TERRITORIES = new Set(["60", "66", "69"]);

/**
 * US regions without the Pacific territories, with the Aleutians that cross
 * the antimeridian kept beside the rest of Alaska.
 */
function readUsRegions(
  features: GeoJSONFeatureCollectionLike,
): RegionGeometryWithIds {
  return regionGeometryFromGeoJSON(
    {
      features: features.features.filter(
        (each) => !PACIFIC_TERRITORIES.has(String(each.id).slice(0, 2)),
      ),
    },
    { nameKey: "name", unwrapLongitude: true },
  );
}

function meanByState(
  values: Float64Array,
  stateOfCounty: Int32Array,
  stateCount: number,
): Float64Array {
  const sums = new Float64Array(stateCount);
  const counts = new Float64Array(stateCount);
  for (let i = 0; i < values.length; i += 1) {
    const state = stateOfCounty[i];
    if (state >= 0) {
      sums[state] += values[i];
      counts[state] += 1;
    }
  }
  return sums.map((sum, i) => (counts[i] > 0 ? sum / counts[i] : Number.NaN));
}

/**
 * A grid of regular hexagons, `columns` across and `rows` up, pointy side
 * up, each a unit from its middle to a corner. Neighbours share their
 * corners exactly: every corner is a whole number of half widths across and
 * half units up, so both hexagons compute the same coordinates.
 */
export function createHexGeometry(
  columns: number,
  rows: number,
): RegionGeometry {
  const count = columns * rows;
  const coordinates = new Float64Array(count * 12);
  const ringStarts = new Uint32Array(count + 1);
  const polygonStarts = new Uint32Array(count + 1);
  const regionStarts = new Uint32Array(count + 1);
  const halfWidth = Math.sqrt(3) / 2;
  // Counterclockwise from the lower right, in half widths and half units
  const corners = [1, -1, 1, 1, 0, 2, -1, 1, -1, -1, 0, -2];
  let i = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      // eslint-disable-next-line no-bitwise
      const across = 2 * column + (row & 1);
      const up = 3 * row;
      for (let c = 0; c < 6; c += 1) {
        coordinates[i * 12 + c * 2] = (across + corners[c * 2]) * halfWidth;
        coordinates[i * 12 + c * 2 + 1] = (up + corners[c * 2 + 1]) * 0.5;
      }
      i += 1;
      ringStarts[i] = i * 6;
      polygonStarts[i] = i;
      regionStarts[i] = i;
    }
  }
  return { coordinates, ringStarts, polygonStarts, regionStarts };
}

/**
 * A million hexagons over a field of waves and drifting storms, every value
 * recomputed ten times a second. Zoomed out, hexagons too small to see merge
 * into cells of about a pixel, averaged, so the plot draws about as many
 * squares as it has pixels; zoom in and the hexagons resolve.
 */
export function createHexFieldSource(
  columns = 1000,
  rows = 1000,
): LiveChoroplethSource {
  const width = columns * Math.sqrt(3);
  const height = rows * 1.5;
  // Where each column's hexagons are across, in even and odd rows, and each
  // row up, from 0 to 1
  const us = Float64Array.from(
    { length: columns * 2 },
    (_unused, i) =>
      ((2 * (i % columns) + Math.floor(i / columns)) * Math.sqrt(3)) /
      2 /
      width,
  );
  const vs = Float64Array.from({ length: rows }, (_unused, row) =>
    Math.min(1, (row * 1.5) / height),
  );
  const STORMS = 3;
  // Every term is a product of a part along u and a part along v, so each
  // part is worked out once per column or row, not once per hexagon
  const alongU = Array.from(
    { length: STORMS + 1 },
    () => new Float64Array(columns * 2),
  );
  const alongV = Array.from(
    { length: STORMS + 1 },
    () => new Float64Array(rows),
  );
  const field = (values: Float64Array, time: number): void => {
    for (let s = 0; s <= STORMS; s += 1) {
      const centerU = 0.5 + 0.3 * Math.cos(time * 0.02 + s * 2.1);
      const centerV = 0.5 + 0.3 * Math.sin(time * 0.027 + s * 2.1);
      const u = alongU[s];
      const v = alongV[s];
      for (let i = 0; i < u.length; i += 1) {
        u[i] =
          s === STORMS
            ? 0.6 * Math.sin(us[i] * 18 + time * 0.05)
            : 1.6 * Math.exp(-((us[i] - centerU) ** 2) * 60);
      }
      for (let row = 0; row < rows; row += 1) {
        v[row] =
          s === STORMS
            ? Math.cos(vs[row] * 14 - time * 0.04)
            : Math.exp(-((vs[row] - centerV) ** 2) * 60);
      }
    }
    for (let row = 0; row < rows; row += 1) {
      // eslint-disable-next-line no-bitwise
      const parity = (row & 1) * columns;
      for (let column = 0; column < columns; column += 1) {
        let value = 0;
        for (let s = 0; s <= STORMS; s += 1) {
          value += alongU[s][parity + column] * alongV[s][row];
        }
        values[row * columns + column] = value;
      }
    }
  };
  return new LiveChoroplethSource(
    [
      {
        id: "field",
        name: "Field",
        style: { valueRange: { min: -0.6, max: 1.8 } },
      },
    ],
    {
      title: `Hex field (${((columns * rows) / 1e6).toLocaleString()}M hexagons)`,
      intervalMs: 100,
      load: async () => {
        // Off the stack that made the source, so the page draws first
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
        const geometry = createHexGeometry(columns, rows);
        const values = new Float64Array(columns * rows);
        field(values, 0);
        return [{ id: "field", geometry, values }];
      },
      advance: (_id, values, tick) => {
        field(values, tick);
        return true;
      },
    },
  );
}
