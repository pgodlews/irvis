import { formatTemperature, type TemperatureUnit } from '@irvis/core';
import type { Reading } from './measurements.ts';

/** How much of the past the temperature chart keeps. */
export const TREND_SECONDS = 60;

/** Series colours, distinct on the dark panel; a series keeps its colour while it is charted. */
export const TREND_COLOURS = [
  '#ff8a3d',
  '#4fc3f7',
  '#aed581',
  '#f48fb1',
  '#fff176',
  '#b39ddb',
  '#80cbc4',
  '#ffab91',
] as const;

/** The readings of one drawn frame: `time` in milliseconds, `source` the frame source's identity. */
export interface ReadingSample {
  time: number;
  source: number;
  readings: readonly Reading[];
}

export interface TrendSeries {
  name: string;
  colour: string;
  /** °C per time in `times`; NaN where the frame had no such reading. */
  values: number[];
}

/**
 * The readings of the last `TREND_SECONDS`, one entry per frame. A new source,
 * time going backwards (a seek) or a gap longer than the window starts again;
 * a frame drawn again at the same time (new settings, a paused image) replaces
 * the previous entry. A series whose readings have all left the window is dropped.
 */
export class ReadingHistory {
  readonly times: number[] = [];
  private readonly series = new Map<string, TrendSeries>();
  private source: number | null = null;
  private nextColour = 0;
  /** Called after every change. */
  onChange: (() => void) | undefined;

  add(sample: ReadingSample) {
    const last = this.times.at(-1);
    if (
      sample.source !== this.source ||
      (last !== undefined && (sample.time < last || sample.time - last > TREND_SECONDS * 1000))
    )
      this.clear();
    this.source = sample.source;
    if (this.times.at(-1) === sample.time) {
      this.times.pop();
      for (const series of this.series.values()) series.values.pop();
    }
    const index = this.times.length;
    this.times.push(sample.time);
    for (const { name, celsius } of sample.readings) {
      let series = this.series.get(name);
      if (!series) {
        series = {
          name,
          colour: TREND_COLOURS[this.nextColour++ % TREND_COLOURS.length]!,
          values: new Array<number>(index).fill(Number.NaN),
        };
        this.series.set(name, series);
      }
      // The same name twice in one frame keeps the first.
      if (series.values.length === index) series.values.push(celsius);
    }
    for (const series of this.series.values())
      if (series.values.length === index) series.values.push(Number.NaN);
    const cutoff = sample.time - TREND_SECONDS * 1000;
    let drop = 0;
    while (drop < this.times.length && this.times[drop]! < cutoff) drop++;
    if (drop) {
      this.times.splice(0, drop);
      for (const series of this.series.values()) series.values.splice(0, drop);
    }
    for (const [name, series] of this.series)
      if (!series.values.some(Number.isFinite)) this.series.delete(name);
    this.onChange?.();
  }

  clear() {
    this.times.length = 0;
    this.series.clear();
    this.nextColour = 0;
    this.source = null;
  }

  /** The charted series, in the order they first appeared. */
  lines(): TrendSeries[] {
    return [...this.series.values()];
  }

  /** Whether there is a line to draw: two frames and a reading. */
  drawable(): boolean {
    return this.times.length >= 2 && this.series.size > 0;
  }
}

/**
 * The temperature axis: the readings' lowest and highest values, at least
 * 1 K apart, centred when they are closer.
 */
export function trendRange(lines: readonly TrendSeries[]): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const line of lines)
    for (const value of line.values)
      if (Number.isFinite(value)) {
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
  if (min > max) return null;
  if (max - min < 1) {
    const middle = (min + max) / 2;
    return { min: middle - 0.5, max: middle + 0.5 };
  }
  return { min, max };
}

/** Draws the history on a 2D canvas whose size is already set, in device pixels at `ratio`. */
export function drawTrend(
  context: CanvasRenderingContext2D,
  history: ReadingHistory,
  unit: TemperatureUnit,
  ratio: number,
) {
  const { width, height } = context.canvas;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, width, height);
  const lines = history.lines();
  const range = trendRange(lines);
  const end = history.times.at(-1);
  if (!range || end === undefined) return;
  context.scale(ratio, ratio);
  const w = width / ratio;
  const h = height / ratio;
  const left = 52;
  const right = w - 6;
  const top = 18;
  const bottom = h - 16;
  const start = end - TREND_SECONDS * 1000;
  const x = (time: number) => left + ((time - start) / (end - start)) * (right - left);
  const y = (celsius: number) =>
    bottom - ((celsius - range.min) / (range.max - range.min)) * (bottom - top);
  context.font = '10px sans-serif';
  context.textBaseline = 'middle';
  context.lineWidth = 1;
  context.strokeStyle = '#ffffff1f';
  context.fillStyle = '#9a9ca5';
  context.textAlign = 'right';
  for (const celsius of [range.min, (range.min + range.max) / 2, range.max]) {
    context.beginPath();
    context.moveTo(left, Math.round(y(celsius)) + 0.5);
    context.lineTo(right, Math.round(y(celsius)) + 0.5);
    context.stroke();
    context.fillText(formatTemperature(celsius, unit), left - 6, y(celsius));
  }
  context.textBaseline = 'alphabetic';
  for (const [seconds, align] of [
    [TREND_SECONDS, 'left'],
    [TREND_SECONDS / 2, 'center'],
    [0, 'right'],
  ] as const) {
    context.textAlign = align;
    context.fillText(seconds ? `−${String(seconds)} s` : 'now', x(end - seconds * 1000), h - 3);
  }
  context.lineWidth = 1.5;
  context.lineJoin = 'round';
  for (const line of lines) {
    context.strokeStyle = line.colour;
    context.beginPath();
    let drawing = false;
    line.values.forEach((value, i) => {
      if (!Number.isFinite(value)) {
        drawing = false;
        return;
      }
      const px = x(history.times[i]!);
      if (drawing) context.lineTo(px, y(value));
      else context.moveTo(px, y(value));
      drawing = true;
    });
    context.stroke();
  }
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  let legend = left;
  for (const line of lines) {
    if (legend > right - 20) break;
    context.fillStyle = line.colour;
    context.fillRect(legend, 6, 8, 3);
    context.fillText(line.name, legend + 11, 8);
    legend += 11 + context.measureText(line.name).width + 12;
  }
}
