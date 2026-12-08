import {
  getSeriesBounds,
  pieSeriesData,
  type AxisValueFormatter,
  type PieSeriesData,
  type SeriesStyle,
} from '../model/PlotTypes';
import {
  StaticDataSource,
  type StaticDataSourceOptions,
} from './StaticDataSource';

export interface PieSeriesDefinition {
  id: string;
  name: string;
  style?: SeriesStyle;
  /** The label of each row. Rows sharing a label are one slice. */
  labels?: readonly string[];
  /** The value of each row, in the order of `labels`. */
  values?: ArrayLike<number>;
  /** Formats values on slices and in tooltips. */
  valueFormatter?: AxisValueFormatter;
}

/**
 * A source of `pie` series whose slices change, such as the totals of a
 * live table. {@link setSlices} replaces a pie's slices, which redraws it
 * with each label keeping its color.
 */
export class PieDataSource extends StaticDataSource {
  constructor(
    series: PieSeriesDefinition[],
    options: StaticDataSourceOptions = {}
  ) {
    super(
      series.map(({ labels = [], values = [], ...descriptor }) => ({
        ...descriptor,
        type: 'pie' as const,
        data: pieSeriesData(labels, values),
      })),
      options
    );
  }

  private getPieData(seriesId: string): PieSeriesData {
    const data = this.seriesData.get(seriesId);
    if (data?.labels == null) {
      throw new Error(`Unknown pie series ${seriesId}`);
    }
    return data as PieSeriesData;
  }

  /** The labels and values of a series' rows, which are read only. */
  getSlices(seriesId: string): { labels: string[]; values: Float64Array } {
    const data = this.getPieData(seriesId);
    return {
      labels: data.labels.slice(0, data.length),
      values: data.y.subarray(0, data.length),
    };
  }

  /** Replaces a series' rows: a label and a value each. */
  setSlices(
    seriesId: string,
    labels: readonly string[],
    values: ArrayLike<number>
  ): void {
    this.getPieData(seriesId);
    const data = pieSeriesData(labels, values);
    this.seriesData.set(seriesId, data);
    const descriptor = this.descriptors.find(each => each.id === seriesId);
    if (descriptor != null) {
      descriptor.bounds = getSeriesBounds(data, 'pie');
    }
    this.fireDataChanged([{ type: 'replace', seriesId, data }]);
  }
}

export default PieDataSource;
