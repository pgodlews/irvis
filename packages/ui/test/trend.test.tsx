import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { analyze, initialAnalysis } from '../src/measurements.ts';
import { TrendChart } from '../src/TrendChart.tsx';
import { ReadingHistory, TREND_COLOURS, TREND_SECONDS, trendRange } from '../src/trend.ts';

afterEach(cleanup);

const sample = (time: number, readings: Record<string, number>, source = 1) => ({
  time,
  source,
  readings: Object.entries(readings).map(([name, celsius]) => ({ name, celsius })),
});
const values = (history: ReadingHistory) =>
  Object.fromEntries(
    history.lines().map((l) => [l.name, l.values.map((v) => (Number.isNaN(v) ? null : v))]),
  );

describe('reading history', () => {
  it('lines up series that come and go, with gaps where a frame had none', () => {
    const history = new ReadingHistory();
    history.add(sample(0, { Max: 30 }));
    history.add(sample(40, { Max: 31, 'Point 1': 20 }));
    history.add(sample(80, { 'Point 1': 21 }));
    expect(history.times).toEqual([0, 40, 80]);
    expect(values(history)).toEqual({ Max: [30, 31, null], 'Point 1': [null, 20, 21] });
    expect(history.lines().map((l) => l.colour)).toEqual([TREND_COLOURS[0], TREND_COLOURS[1]]);
    expect(history.drawable()).toBe(true);
  });

  it('replaces a frame drawn again at the same time', () => {
    const history = new ReadingHistory();
    history.add(sample(0, { Max: 30 }));
    history.add(sample(40, { Max: 31 }));
    history.add(sample(40, { Max: 35, Min: 10 }));
    expect(values(history)).toEqual({ Max: [30, 35], Min: [null, 10] });
  });

  it('keeps one window, and drops a series once it has left it', () => {
    const history = new ReadingHistory();
    history.add(sample(0, { Old: 1, Max: 2 }));
    history.add(sample(30_000, { Max: 3 }));
    history.add(sample(TREND_SECONDS * 1000 + 1, { Max: 4 }));
    expect(history.times).toEqual([30_000, TREND_SECONDS * 1000 + 1]);
    expect(values(history)).toEqual({ Max: [3, 4] });
  });

  it('starts again for a new source, a seek back or a long gap', () => {
    const history = new ReadingHistory();
    history.add(sample(100, { Max: 1 }));
    history.add(sample(200, { Max: 2 }));
    history.add(sample(300, { Max: 3 }, 2));
    expect(history.times).toEqual([300]);
    history.add(sample(400, { Max: 4 }, 2));
    history.add(sample(350, { Max: 5 }, 2));
    expect(history.times).toEqual([350]);
    history.add(sample(350 + TREND_SECONDS * 1000 + 1, { Max: 6 }, 2));
    expect(history.times).toEqual([350 + TREND_SECONDS * 1000 + 1]);
    expect(history.drawable()).toBe(false);
  });

  it('scales the temperature axis to the readings, at least 1 K tall', () => {
    expect(trendRange([])).toBeNull();
    const line = (values: number[]) => ({ name: 'a', colour: '', values });
    expect(trendRange([line([20, Number.NaN, 25]), line([18])])).toEqual({ min: 18, max: 25 });
    expect(trendRange([line([20, 20.2])])).toEqual({ min: 19.6, max: 20.6 });
  });
});

describe('readings for the chart', () => {
  it('gives every tracked value and measurement a named reading in °C', () => {
    const image = {
      width: 3,
      height: 1,
      celsius: Float64Array.from([10, 20, 30]),
      uncertain: null,
    };
    const { readings } = analyze(image, {
      ...initialAnalysis,
      unit: 'F',
      tracking: { min: true, max: true, centre: true },
      objects: [
        { id: 1, kind: 'Point', x: 0, y: 0, x2: 0, y2: 0 },
        { id: 2, kind: 'Line', x: 0, y: 0, x2: 100, y2: 0 },
      ],
    });
    expect(readings).toEqual([
      { name: 'Min', celsius: 10 },
      { name: 'Max', celsius: 30 },
      { name: 'Centre', celsius: expect.any(Number) as number },
      { name: 'Point 1', celsius: expect.any(Number) as number },
      { name: 'Line 2 max', celsius: 30 },
      { name: 'Line 2 min', celsius: 10 },
    ]);
  });
});

describe('temperature chart', () => {
  it('appears once a reading has two frames', async () => {
    const history = new ReadingHistory();
    render(<TrendChart history={history} unit="C" />);
    const chart = screen.getByRole('img', { hidden: true });
    expect(chart.hidden).toBe(true);
    act(() => history.add(sample(0, { Max: 30 })));
    expect(chart.hidden).toBe(true);
    act(() => history.add(sample(40, { Max: 31 })));
    await waitFor(() => expect(chart.hidden).toBe(false));
  });
});
