import {
  getSeriesBounds,
  sankeySeriesData,
  type AxisValueFormatter,
  type SankeySeriesData,
  type SeriesStyle,
} from '../model/PlotTypes';
import {
  StaticDataSource,
  type StaticDataSourceOptions,
} from './StaticDataSource';

export interface SankeySeriesDefinition {
  id: string;
  name: string;
  style?: SeriesStyle;
  /** The node each link flows from. */
  sources?: readonly string[];
  /** The node each link flows to, in the order of `sources`. */
  targets?: readonly string[];
  /** The value of each link, in the order of `sources`. */
  values?: ArrayLike<number>;
  /** Formats values in tooltips. */
  valueFormatter?: AxisValueFormatter;
}

/** The links of a `sankey` series: both ends and the value of each. */
export interface SankeyLinks {
  sources: string[];
  targets: string[];
  values: Float64Array;
}

/**
 * A source of `sankey` series whose links change, such as the totals of a
 * live table. {@link setLinks} replaces a diagram's links, which lays it out
 * again with each node keeping its color.
 */
export class SankeyDataSource extends StaticDataSource {
  constructor(
    series: SankeySeriesDefinition[],
    options: StaticDataSourceOptions = {}
  ) {
    super(
      series.map(
        ({ sources = [], targets = [], values = [], ...descriptor }) => ({
          ...descriptor,
          type: 'sankey' as const,
          data: sankeySeriesData(sources, targets, values),
        })
      ),
      options
    );
  }

  private getSankeyData(seriesId: string): SankeySeriesData {
    const data = this.seriesData.get(seriesId);
    if (data?.labels == null || data.targets == null) {
      throw new Error(`Unknown sankey series ${seriesId}`);
    }
    return data as SankeySeriesData;
  }

  /** The links of a series, which are read only. */
  getLinks(seriesId: string): SankeyLinks {
    const data = this.getSankeyData(seriesId);
    return {
      sources: data.labels.slice(0, data.length),
      targets: data.targets.slice(0, data.length),
      values: data.y.subarray(0, data.length),
    };
  }

  /** Replaces a series' links: the node each flows from and to, and its value. */
  setLinks(
    seriesId: string,
    sources: readonly string[],
    targets: readonly string[],
    values: ArrayLike<number>
  ): void {
    this.getSankeyData(seriesId);
    const data = sankeySeriesData(sources, targets, values);
    this.seriesData.set(seriesId, data);
    const descriptor = this.descriptors.find(each => each.id === seriesId);
    if (descriptor != null) {
      descriptor.bounds = getSeriesBounds(data, 'sankey');
    }
    this.fireDataChanged([{ type: 'replace', seriesId, data }]);
  }
}

export default SankeyDataSource;
