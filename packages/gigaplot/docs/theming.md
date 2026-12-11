# Theming

Everything a plot draws comes from a `PlotTheme`: colors, fonts, line widths,
tick and legend metrics, and the margins around the data area. Nothing visual is
hard coded in the renderers or the axis painter.

## Defaults match Deephaven

With no configuration, a plot matches the charts from `@deephaven/components`.

1. `defaultPlotTheme` is the `@deephaven/components` dark theme with its CSS
   variables resolved, so a plot looks right even on a page without Deephaven
   styles.
2. If the Deephaven chart CSS variables are in scope for the plot container,
   they take precedence. These are the same variables `@deephaven/chart` reads,
   so the light theme and custom themes apply too.
3. The `theme` prop (or `PlotView` option) is applied last, as overrides.

| Theme property           | CSS variable                      |
| ------------------------ | --------------------------------- |
| `backgroundColor`        | `--dh-color-chart-bg`             |
| `plotBackgroundColor`    | `--dh-color-chart-plot-bg`        |
| `gridColor`              | `--dh-color-chart-grid`           |
| `axisColor`              | `--dh-color-chart-axis-line`      |
| `tickLabelColor`         | `--dh-color-chart-axis-line-zero` |
| `legendTextColor`        | `--dh-color-chart-legend-fg`      |
| `axisTitleColor`         | `--dh-color-chart-title`          |
| `colorway`               | `--dh-color-chart-colorway`       |
| `ohlcIncreasingColor`    | `--dh-color-chart-ohlc-increase`  |
| `ohlcDecreasingColor`    | `--dh-color-chart-ohlc-decrease`  |
| `tooltipBackgroundColor` | `--dh-color-tooltip-bg`           |
| `tooltipTextColor`       | `--dh-color-tooltip-fg`           |
| `tooltipBorderColor`     | `--dh-color-chart-axis-line`      |
| `regionBorderColor`      | `--dh-color-chart-plot-bg`        |
| `regionMissingColor`     | `--dh-color-chart-grid`           |
| `pieBorderColor`         | `--dh-color-chart-bg`             |

Deephaven has no chart specific tooltip colors, so tooltips use the same ones
as every other Deephaven tooltip. Nor has it choropleth colors: regions are
outlined in the plot's background, so they look cut apart, and regions with no
value are filled like the grid. Pie slices are outlined in the background
behind the pie, for the same reason. It has no continuous color scale either, so
`colorScale` is Plasma, the default of plotly express and so of `dx`.

`--dh-color-chart-colorway` is a whitespace separated list of colors, as in
`@deephaven/components`. Any CSS color works, including `color-mix()`.

## Following theme switches

A plot re-reads its CSS theme whenever the page's styles change: a `<style>` or
stylesheet `<link>` is added, removed, or edited anywhere in the document, or a
`class`, `style`, `data-theme`, or `data-color-scheme` attribute changes on
`<html>` or `<body>`. That covers the `ThemeProvider` from
`@deephaven/components`, which swaps `<style>` elements when the theme changes.
All plots share one set of observers, and a plot whose resolved theme did not
change does nothing.

Changes the observers cannot see, such as a class toggled on some ancestor of
the plot, need a call to `PlotView.refreshTheme()`. Pass
`followCssTheme={false}` to stop following the page entirely.

## Overriding

`theme` takes a `PlotThemeOverrides`: any subset of `PlotTheme`, where `margin`
may also be partial.

```tsx
const COMPACT: PlotThemeOverrides = {
  fontSize: 9,
  margin: { left: 26, bottom: 14 },
};

<Plot source={source} theme={COMPACT} />;
```

Keep the object identity stable between renders. Each new object makes the plot
read the CSS variables again.

Leave colors out of overrides to keep following the page theme, and set them to
pin a color regardless of theme. A color set on a series through
`SeriesStyle.color` always beats the colorway.

Without React:

```ts
const view = new PlotView(container, source, { theme: COMPACT });
view.setTheme({ ...COMPACT, gridColor: "transparent" });
view.addEventListener("themechanged", ({ theme }) => console.log(theme));
```

## Theme properties

| Property              | Default                    | Used for                                       |
| --------------------- | -------------------------- | ---------------------------------------------- |
| `backgroundColor`     | `#2d2a2e`                  | The whole plot, including the margins          |
| `plotBackgroundColor` | `#322f33`                  | The data area                                  |
| `gridColor`           | `#403e41`                  | Gridlines                                      |
| `gridLineWidth`       | `1`                        | Gridlines                                      |
| `axisColor`           | `#5b5a5c`                  | Border around the data area                    |
| `axisLineWidth`       | `1`                        | Border around the data area                    |
| `tickLabelColor`      | `#c0bfbf`                  | Tick labels, and labels beside gantt bars      |
| `tickLabelPadding`    | `6`                        | Gap between the data area and its tick labels, and between a gantt bar and its label |
| `legendTextColor`     | `#f0f0ee`                  | Legend labels                                  |
| `legendSwatchSize`    | `8`                        | Legend color squares                           |
| `legendItemGap`       | `16`                       | Space between legend entries                   |
| `legendHiddenOpacity` | `0.4`                      | Legend entries of hidden series                |
| `axisTitleColor`      | `#f0f0ee`                  | Axis titles                                    |
| `axisTitleFontSize`   | `12`                       | Axis titles                                    |
| `axisTitlePadding`    | `4`                        | Space on each side of an axis title            |
| `fontFamily`          | Fira Sans, then system UI  | Tick labels, legend, and axis titles           |
| `fontSize`            | `11`                       | Tick labels and legend                         |
| `colorway`            | Deephaven visual colors    | Series without an explicit color, by index     |
| `lineWidth`           | `1.5`                      | `line` and `area` series without an explicit `lineWidth` |
| `pointSize`           | `5`                        | `scatter` series without an explicit `pointSize` |
| `areaFillOpacity`     | `0.5`                      | `area` series without an explicit `fill`, which use their line color |
| `ganttBarHeight`      | `0.8`                      | Height of `gantt` bars without a `barHeight`, as a fraction of their row |
| `ganttMinBarWidth`    | `1`                        | Narrowest a `gantt` bar is drawn, in pixels    |
| `colorScale`          | Plasma                     | Colors of `choropleth` values without a `colorScale`, from lowest to highest |
| `regionBorderColor`   | `#322f33`                  | Outlines of `choropleth` regions without a `color` |
| `regionBorderWidth`   | `0.5`                      | Width of `choropleth` outlines without a `lineWidth`; zero draws none |
| `regionBorderMinSize` | `5`                        | Regions are outlined only while they average at least this many pixels across |
| `regionMissingColor`  | `#403e41`                  | `choropleth` regions with no value             |
| `colorBarWidth`       | `12`                       | Thickness of the color bar beside a plot of a `choropleth` |
| `pieBorderColor`      | `#2d2a2e`                  | Outline between the slices of a `pie`          |
| `pieBorderWidth`      | `1`                        | Width of the outline between slices; zero draws none |
| `piePadding`          | `16`                       | Space between a pie and the edges of its plot  |
| `pieHoverBorderWidth` | `2`                        | Outline of the hovered slice, in the tooltip's text color |
| `sankeyNodeWidth`     | `20`                       | Width of the nodes of a `sankey`               |
| `sankeyNodePadding`   | `20`                       | Space between the nodes in a column of a `sankey`, less where they would not fit |
| `sankeyLinkOpacity`   | `0.4`                      | Opacity of `sankey` links, in the color of the node they flow from |
| `sankeyHoverLinkOpacity` | `0.75`                  | Opacity of the hovered link, or of the links of the hovered node |
| `sankeyPadding`       | `16`                       | Space between a `sankey` and the edges of its plot |
| `sankeyHoverBorderWidth` | `2`                     | Outline of the hovered node, in the tooltip's text color |
| `tooltipBackgroundColor` | `#403e41`               | Tooltip box and hovered x axis label           |
| `tooltipTextColor`    | `#f0f0ee`                  | Tooltip box and hovered x axis label text      |
| `tooltipBorderColor`  | `#5b5a5c`                  | Tooltip box and hovered x axis label border    |
| `tooltipPadding`      | `6`                        | Space inside the tooltip box and hover labels  |
| `tooltipOffset`       | `12`                       | Gap between the cursor and the tooltip box     |
| `zoomBoxBorderColor`  | `#f0f0ee`                  | Outline of the box drawn by a shift drag to zoom |
| `zoomBoxFillColor`    | `rgba(240, 240, 238, 0.1)` | Fill of the box drawn by a shift drag to zoom  |
| `hoverMarkerSize`     | `8`                        | Markers on hovered points                      |
| `hoverGuideWidth`     | `1`                        | Guide lines from hovered points to the axes, and the outline of a hovered gantt bar or region |
| `hoverGuideDash`      | `[3, 3]`                   | Dash pattern of the hover guide lines          |
| `hoverDistance`       | `6`                        | How far past a scatter point's or gantt bar's edge, or a line's end, still hovers it |
| `margin`              | `16 / 16 / 32 / 56`        | Space around the data area (top/right/bottom/left) for tick labels |

Hovered y values labelled on the y axis are filled with their series' color,
with whichever of `backgroundColor` and `tooltipTextColor` contrasts more as
their text. Text on pie slices picks its color the same way, from each
slice's color.

A plot whose shape has an `xAxisLabel` or `yAxisLabel` draws it as an axis
title. The y title adds its width to the left margin, and the bottom margin
grows if needed to fit the x title below the tick labels.

## Helpers

- `createPlotTheme(...overrides)` merges overrides onto `defaultPlotTheme`.
- `createPlotThemeFromElement(element, overrides?)` resolves a theme the same
  way a plot does.
- `readPlotThemeFromElement(element)` returns only what the CSS variables set.
- `observeThemeChanges(listener)` is the shared observer plots use; it returns
  an unsubscribe function.
