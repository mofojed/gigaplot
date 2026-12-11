import { PlotEventEmitter } from '../model/PlotEventEmitter';
import {
  createLegendClickEvent,
  type PlotLegendClickEvent,
} from '../view/legendInteraction';
import {
  listenForLegendClicks,
  type PlotLegendClickHandler,
} from './legendClicks';

class FakeView extends PlotEventEmitter<{
  legendclick: PlotLegendClickEvent;
  legenddoubleclick: PlotLegendClickEvent;
}> {
  toggleSeries = jest.fn();

  isolateSeries = jest.fn();

  /** Emits a click, and applies the default unless it was prevented. */
  click(id: string, isDouble = false): PlotLegendClickEvent {
    const event = createLegendClickEvent(id, id, new Set());
    this.emit(isDouble ? 'legenddoubleclick' : 'legendclick', event);
    if (!event.defaultPrevented) {
      if (isDouble) {
        this.isolateSeries(id);
      } else {
        this.toggleSeries(id);
      }
    }
    return event;
  }
}

function flush(): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, 0);
  });
}

it('applies the default unless the handler returns false', () => {
  const view = new FakeView();
  let result: boolean | undefined;
  const handler: PlotLegendClickHandler = () => result;
  listenForLegendClicks(view, () => ({ onLegendClick: handler }));

  view.click('a');
  expect(view.toggleSeries).toHaveBeenCalledTimes(1);

  result = false;
  expect(view.click('a').defaultPrevented).toBe(true);
  expect(view.toggleSeries).toHaveBeenCalledTimes(1);
});

it('holds the default until a promise settles, and skips it for false', async () => {
  const view = new FakeView();
  let resolve: (value: boolean | undefined) => void = () => undefined;
  listenForLegendClicks(view, () => ({
    onLegendClick: () =>
      new Promise<boolean | undefined>(r => {
        resolve = r;
      }),
  }));

  view.click('a');
  expect(view.toggleSeries).not.toHaveBeenCalled();
  resolve(undefined);
  await flush();
  expect(view.toggleSeries).toHaveBeenCalledWith('a');

  view.click('b');
  resolve(false);
  await flush();
  expect(view.toggleSeries).toHaveBeenCalledTimes(1);
});

it('drops a held click once a double click follows it', async () => {
  const view = new FakeView();
  let resolve: (value: boolean | undefined) => void = () => undefined;
  listenForLegendClicks(view, () => ({
    onLegendClick: () =>
      new Promise<boolean | undefined>(r => {
        resolve = r;
      }),
  }));

  view.click('a');
  view.click('a', true);
  expect(view.isolateSeries).toHaveBeenCalledWith('a');
  resolve(undefined);
  await flush();
  expect(view.toggleSeries).not.toHaveBeenCalled();
});

it('applies clicks still held on other entries, and again on the same one', async () => {
  const view = new FakeView();
  const resolves: ((value: boolean | undefined) => void)[] = [];
  listenForLegendClicks(view, () => ({
    onLegendClick: () =>
      new Promise<boolean | undefined>(r => {
        resolves.push(r);
      }),
  }));

  view.click('a');
  view.click('b');
  view.click('a');
  resolves.forEach(resolve => resolve(undefined));
  await flush();
  expect(view.toggleSeries.mock.calls).toEqual([['a'], ['b'], ['a']]);
});

it('drops held clicks once it stops listening', async () => {
  const view = new FakeView();
  let resolve: (value: boolean | undefined) => void = () => undefined;
  const stop = listenForLegendClicks(view, () => ({
    onLegendClick: () =>
      new Promise<boolean | undefined>(r => {
        resolve = r;
      }),
  }));

  view.click('a');
  stop();
  resolve(undefined);
  await flush();
  expect(view.toggleSeries).not.toHaveBeenCalled();
});
