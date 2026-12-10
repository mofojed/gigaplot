# gigaplot

A plotting library built from the ground up around swappable GPU renderers and
data sources that are not tied to Deephaven.

WebGPU is the primary renderer. A Canvas 2D renderer ships as the fallback for
platforms where WebGPU is unavailable. Scatter, line, area, OHLC,
candlestick, gantt, and choropleth series are supported in 2D, scatter and
line series in 3D, pie series in pie charts, and sankey series in Sankey
diagrams. 2D
axes can be logarithmic, exponential, a power, or Mercator, or skip ranges such
as the nights and weekends of a business calendar.

## Install

gigaplot is not published to npm yet. Until it is, build it from a clone of
[the repository](https://github.com/mofojed/gigaplot) and install the packed
tarball:

```bash
npm install                    # from the repository root
npm run build -w gigaplot
npm pack -w gigaplot           # writes gigaplot-<version>.tgz
npm install --save /path/to/gigaplot-<version>.tgz   # from your app
```

Once it is published, `npm install --save gigaplot` will do.

## Usage

```tsx
import { Plot, StaticDataSource, seriesDataFromArrays } from "gigaplot";

const source = new StaticDataSource([
  {
    id: "sine",
    name: "Sine",
    type: "line",
    data: seriesDataFromArrays([0, 1, 2, 3], [0, 1, 0, -1]),
  },
]);

function MyPlot() {
  return <Plot source={source} rendererPreference={["webgpu", "canvas"]} />;
}
```

The renderer preference is a fallback chain. The first renderer that is both
registered and supported on the current platform, and that can draw every series
type in the plot, is used. Omit `rendererPreference` to use the registration
order of the registry, which defaults to WebGPU then Canvas.

### 3D plots

`Plot3D` draws `scatter3d` and `line3d` series, whose data carries a `z`
column, in a box the camera orbits. Drag to rotate, scroll to zoom, and double
click to reset. It reads the same `PlotDataSource` as `Plot`, but 3D series are
never downsampled.

```tsx
import { Plot3D, StaticDataSource, seriesData3DFromArrays } from "gigaplot";

const source = new StaticDataSource([
  {
    id: "spiral",
    name: "Spiral",
    type: "line3d",
    data: seriesData3DFromArrays([1, 0, -1, 0], [0, 1, 0, -1], [0, 1, 2, 3]),
  },
]);

<Plot3D
  source={source}
  camera={{ azimuth: -60, elevation: 25 }}
  pointScaling="perspective"
  depthFade={0.5}
/>;
```

`pointScaling="perspective"` draws nearer points bigger, `depthFade` fades
farther data, and `showAxes={false}` hides the box, which together make a star
field. `Plot3DView` is the framework free equivalent of `PlotView`.

### Choropleth maps

`choropleth` series color regions, such as countries, by a value each, with a
color bar beside the plot. `regionGeometryFromGeoJSON` reads the outlines, and
`ChoroplethDataSource` serves them, starts the plot at an aspect ratio of 1 so
the map keeps its shape, and recolors them in place as values change:

```tsx
import {
  ChoroplethDataSource,
  Plot,
  createMercatorScale,
  regionGeometryFromGeoJSON,
} from "gigaplot";

const { geometry, ids } = regionGeometryFromGeoJSON(countries, {
  idKey: "properties.ISO_A3",
  nameKey: "NAME",
  unwrapLongitude: true,
});
const source = new ChoroplethDataSource(
  [
    {
      id: "gdp",
      name: "GDP",
      geometry,
      values: ids.map((id) => gdp[id]),
      style: { colorScale: ["#0d0887", "#f0f921"] },
    },
  ],
  { yScale: createMercatorScale() },
);

<Plot source={source} />;

// Uploads only the values
source.setValues("gdp", ids.map((id) => latestGdp[id]));
```

Maps too detailed to draw whole are simplified to the zoom, and regions too
small to see merge into averaged cells of about a pixel. See
[docs/downsampling.md](docs/downsampling.md).

### Pie charts

`PiePlot` draws `pie` series, whose data carries a `labels` column beside the
values in `y`. Rows sharing a label are one slice. Each series is a pie of its
own, side by side, sharing a legend, and slices of the same label share a
color. `PieDataSource` serves them, and `setSlices` replaces a pie's slices,
such as the totals of a live table:

```tsx
import { PieDataSource, PiePlot } from "gigaplot";

const source = new PieDataSource([
  {
    id: "volume",
    name: "Volume",
    labels: ["NYSE", "Nasdaq", "CBOE"],
    values: [420, 380, 160],
    style: { sliceColors: { CBOE: "#f85e85" } },
  },
]);

<PiePlot
  source={source}
  hole={0.5}
  textInfo={["label", "percent"]}
  legendPosition="right"
/>;

// Each label keeps its color as slices change size and place
source.setSlices("volume", ["NYSE", "Nasdaq", "CBOE", "LSE"], [400, 410, 150, 90]);
```

Slices are ordered largest first unless `sort={false}`, and run `clockwise`
from 12 o'clock unless `direction` and `rotation` say otherwise. `textInfo`
picks what is written on slices with room for it: `label`, `value`, and
`percent`. Hovering a slice outlines it and lists its value and share. Pies
are never downsampled, and are drawn with Canvas 2D, as a pie is at most a
few hundred arcs. `PieView` is the framework free equivalent of `PlotView`.

### Sankey diagrams

`SankeyPlot` draws `sankey` series, a link per row: `labels` names the node it
flows from, `targets` the node it flows to, and `y` its value. Rows sharing
both ends are one link. Each series is a diagram of its own, side by side.
`SankeyDataSource` serves them, and `setLinks` replaces a diagram's links,
such as the totals of a live table:

```tsx
import { SankeyDataSource, SankeyPlot } from "gigaplot";

const source = new SankeyDataSource([
  {
    id: "orders",
    name: "Orders",
    sources: ["Web", "Mobile", "NYSE", "Nasdaq"],
    targets: ["NYSE", "Nasdaq", "Filled", "Filled"],
    values: [120, 140, 110, 130],
    style: { nodeColors: { Filled: "#9bdb6c" } },
  },
]);

<SankeyPlot source={source} nodeAlign="left" />;

// Each node keeps its color as the diagram is laid out again
source.setLinks("orders", ["Web", "NYSE"], ["NYSE", "Filled"], [90, 80]);
```

Nodes are placed in columns along the longest path to them, each as tall as
the larger of its flows in and out, and ordered to keep links level, much as
d3-sankey does. While a live diagram's links stay the same and only their
values change, nodes keep their order, so they do not jump about as it ticks.
`nodeAlign` picks the column of nodes at the ends: `justify`,
the default, `left`, `right`, or `center`. Links take the color of the node
they flow from, and links that would close a loop are left out. Hovering a
node brings out every link through it and lists its flows in and out, and
hovering a link lists its value. Node width and padding and link opacity are
theme fields. Like pies, Sankey diagrams are never downsampled and are drawn
with Canvas 2D; `SankeyView` is the framework free equivalent of `PlotView`.

### Scales

Give an axis a scale to make it logarithmic, exponential, a power, or
Mercator, or to
remove ranges from it, such as the nights, weekends, and holidays between
market sessions, so a line of prices runs straight from each close into the
next open:

```tsx
import {
  Plot,
  createBusinessCalendarScale,
  createLogScale,
  linearScale,
} from "gigaplot";

const nyse = createBusinessCalendarScale({
  timeZone: "America/New_York",
  sessions: [["09:30", "16:00"]],
  holidays: ["2026-01-19"],
});

<Plot source={source} xScale={nyse} yScale={createLogScale(10)} />;
```

A source can give its axes scales in its shape, and a plot replaces them with
the `xScale` and `yScale` props, such as `linearScale` to show clock time. See
[docs/scales.md](docs/scales.md).

### Animated updates

Pass `animation` to move what is drawn to its new place when the source's
data changes, rather than jump there. Every plot takes it:

```tsx
<Plot source={source} animation />
<Plot source={source} animation={{ duration: 600 }} />
<Plot3D source={source} animation />
<PiePlot source={source} animation />
<SankeyPlot source={source} animation />
```

Points, bars, and areas are paired by index, and move every column they are
drawn from, so a candle's open, high, low, and close all move, a gantt bar's
start and end, and a choropleth region's color, as long as its regions stay
the same. Pie slices are paired by label, and Sankey nodes and links by name:
what is new grows from nothing, and what is gone shrinks away. Points added
appear in place, data that arrives mid flight sends things on from where they
are at speed, and while a 2D plot follows its data the axes ease to their new
ranges too. Zooming, panning, and resizing never animate. Series of more than
`maxPoints`, 100,000 by default, jump, since every frame uploads the whole
series. Animation is off by default. See
[docs/architecture.md](docs/architecture.md#animated-updates).

### Theming

Plots match the `@deephaven/components` theme by default, reading the same
`--dh-color-chart-*` CSS variables as other Deephaven charts and following theme
switches. Pass a partial `theme` to override any color, font, or size:

```tsx
<Plot source={source} theme={{ fontSize: 9, margin: { left: 30 } }} />
```

See [docs/theming.md](docs/theming.md).

### Without React

`Plot` is a thin wrapper over `PlotView`, which has no framework dependency:

```ts
import { PlotView } from "gigaplot";

const view = new PlotView(containerElement, source);
await view.initialize();
// ...
view.destroy();
```

### Custom data sources

Implement `PlotDataSource` to plot anything. Only the shape is required up
front; point data is pulled per viewport so a source can push filtering and
downsampling to wherever the data lives.

```ts
import { AbstractPlotDataSource } from "gigaplot";

class MyDataSource extends AbstractPlotDataSource {
  async getShape() {
    return { series: [{ id: "a", name: "A", type: "line" as const }] };
  }

  async requestSeriesData({ viewport, pixelSize }) {
    const data = await fetchPoints(viewport, pixelSize.width);
    return { data, complete: false };
  }
}
```

See [docs/data-sources.md](docs/data-sources.md) for the full contract,
including how to emit incremental updates.

## Documentation

- [Architecture](docs/architecture.md) — how the model, view, and renderers fit
  together
- [Data sources](docs/data-sources.md) — implementing a source and emitting
  deltas
- [Downsampling](docs/downsampling.md) — the request contract and the bundled
  downsamplers
- [Scales](docs/scales.md) — log, exponential, and power axes, and axes with
  ranges removed, such as a market's nights and weekends
- [Theming](docs/theming.md) — matching the Deephaven theme by default, and
  overriding any part of it

## Demo app

`gigaplot-demo` is a standalone app for iterating on plots without a
Deephaven server:

```bash
npm start
```
