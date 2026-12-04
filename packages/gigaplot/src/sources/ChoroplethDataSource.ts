import {
  choroplethSeriesData,
  getSeriesBounds,
  getValueRange,
  type AxisValueFormatter,
  type ChoroplethSeriesData,
  type PlotRange,
  type SeriesStyle,
} from '../model/PlotTypes';
import type { RegionGeometry } from '../model/regionGeometry';
import {
  StaticDataSource,
  type StaticDataSourceOptions,
} from './StaticDataSource';

export interface ChoroplethSeriesDefinition {
  id: string;
  name: string;
  style?: SeriesStyle;
  geometry: RegionGeometry;
  /** A value per region, in order. Regions without one have no color. */
  values?: ArrayLike<number>;
  /** See {@link SeriesDescriptor.xAxis}. */
  xAxis?: string;
  /** See {@link SeriesDescriptor.yAxis}. */
  yAxis?: string;
  /** Formats values in tooltips and on the color bar. */
  valueFormatter?: AxisValueFormatter;
}

function rangesEqual(a: PlotRange | undefined, b: PlotRange | undefined) {
  return a === b || (a?.min === b?.min && a?.max === b?.max);
}

/**
 * A source of `choropleth` series whose values change, such as a map of live
 * readings. Outlines are set once, and {@link setValues} updates values in
 * place, so a plot holding every region only uploads the new values, and
 * one zoomed out recolors the same simplified outlines.
 *
 * Plots start with an `aspectRatio` of 1, as a map is drawn, unless the
 * options give another. Each series' `valueRange` follows its values.
 */
export class ChoroplethDataSource extends StaticDataSource {
  constructor(
    series: ChoroplethSeriesDefinition[],
    options: StaticDataSourceOptions = {}
  ) {
    super(
      series.map(({ geometry, values, ...descriptor }) => ({
        ...descriptor,
        type: 'choropleth' as const,
        data: choroplethSeriesData(geometry, values),
      })),
      { aspectRatio: 1, ...options }
    );
  }

  private getChoroplethData(seriesId: string): ChoroplethSeriesData {
    const data = this.seriesData.get(seriesId);
    if (data?.value == null || data.geometry == null) {
      throw new Error(`Unknown choropleth series ${seriesId}`);
    }
    return data as ChoroplethSeriesData;
  }

  /** The values of a series, which are read only: set them with {@link setValues}. */
  getValues(seriesId: string): Float64Array {
    return this.getChoroplethData(seriesId).value;
  }

  /**
   * Sets the values of a run of regions of a series, from `offset`. Values
   * past its last region are ignored.
   */
  setValues(seriesId: string, values: ArrayLike<number>, offset = 0): void {
    const data = this.getChoroplethData(seriesId);
    const start = Math.max(0, Math.floor(offset));
    const count = Math.min(values.length, data.length - start);
    if (count <= 0) {
      return;
    }
    let changed: Float64Array;
    if (values instanceof Float64Array) {
      changed = values.slice(0, count);
    } else {
      changed = new Float64Array(count);
      for (let i = 0; i < count; i += 1) {
        changed[i] = values[i];
      }
    }
    data.value.set(changed, start);
    const descriptor = this.descriptors.find(each => each.id === seriesId);
    const valueRange = getValueRange(data.value, data.length);
    if (descriptor != null && !rangesEqual(descriptor.valueRange, valueRange)) {
      descriptor.valueRange = valueRange;
      this.fireShapeChanged(this.buildShape());
    }
    this.fireDataChanged([
      {
        type: 'update',
        seriesId,
        offset: start,
        data: {
          x: data.x.subarray(start, start + count),
          y: data.y.subarray(start, start + count),
          value: changed,
          length: count,
        },
      },
    ]);
  }

  /** Replaces a series' regions, and its values, which default to none. */
  setGeometry(
    seriesId: string,
    geometry: RegionGeometry,
    values?: ArrayLike<number>
  ): void {
    this.getChoroplethData(seriesId);
    const data = choroplethSeriesData(geometry, values);
    this.seriesData.set(seriesId, data);
    const descriptor = this.descriptors.find(each => each.id === seriesId);
    if (descriptor != null) {
      descriptor.bounds = getSeriesBounds(data, 'choropleth');
      descriptor.valueRange = getValueRange(data.value, data.length);
    }
    this.fireShapeChanged(this.buildShape());
    this.fireDataChanged([{ type: 'replace', seriesId, data }]);
  }
}

export default ChoroplethDataSource;
