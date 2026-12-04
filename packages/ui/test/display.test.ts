import { afterEach, describe, expect, it, vi } from 'vitest';
import { cameraProfiles, type ThermalFrame } from '@irvis/core';
import {
  DIFFERENCE_MIN_SPAN,
  FrameRenderer,
  displayValues,
  formatDifference,
  type ViewSettings,
} from '../src/render.ts';
import { contourLevels, type SurfaceFrame } from '../src/surface.ts';
import { initialAnalysis } from '../src/measurements.ts';

const values = (a: Float64Array) => Array.from(a, (v) => (Number.isNaN(v) ? 'NaN' : v));

describe('display values', () => {
  it('passes the temperatures through for Temperature and keeps no state', () => {
    const image = { celsius: Float64Array.from([1, 2]), uncertain: null };
    const shown = displayValues('live', image, 'k', { key: 'k', values: new Float64Array(2) });
    expect(shown.celsius).toBe(image.celsius);
    expect(shown.state).toBeNull();
  });

  it('shows the change since the first frame, without a value where either is uncertain', () => {
    const first = displayValues(
      'difference',
      { celsius: Float64Array.from([20, 21, 22]), uncertain: Uint8Array.from([0, 0, 1]) },
      'a',
      null,
    );
    expect(values(first.celsius)).toEqual([0, 0, 'NaN']);
    expect(Array.from(first.uncertain!)).toEqual([0, 0, 1]);
    const next = displayValues(
      'difference',
      { celsius: Float64Array.from([23, 20.5, 25]), uncertain: Uint8Array.from([0, 1, 0]) },
      'a',
      first.state,
    );
    expect(values(next.celsius)).toEqual([3, 'NaN', 'NaN']);
    expect(Array.from(next.uncertain!)).toEqual([0, 1, 1]);
    // A new key takes a new reference.
    const again = displayValues(
      'difference',
      { celsius: Float64Array.from([23, 20.5, 25]), uncertain: null },
      'b',
      next.state,
    );
    expect(values(again.celsius)).toEqual([0, 0, 0]);
    expect(again.uncertain).toBeNull();
  });

  it('keeps each pixel at its highest certain temperature', () => {
    let state: { key: string; values: Float64Array } | null = null;
    const frames: [number[], number[]][] = [
      [
        [20, 30, 40],
        [0, 0, 1],
      ],
      [
        [25, 10, 50],
        [0, 0, 0],
      ],
      [
        [22, 35, 99],
        [0, 0, 1],
      ],
    ];
    let shown: ReturnType<typeof displayValues> | null = null;
    for (const [celsius, uncertain] of frames) {
      shown = displayValues(
        'peak',
        { celsius: Float64Array.from(celsius), uncertain: Uint8Array.from(uncertain) },
        'p',
        state,
      );
      state = shown.state;
    }
    // The uncertain 40 and 99 never count; 50 does.
    expect(values(shown!.celsius)).toEqual([25, 35, 50]);
    expect(shown!.uncertain).toBeNull();
  });

  it('writes a difference with its sign in the display unit', () => {
    expect(formatDifference(1.25, 'C')).toBe('+1.3 °C');
    expect(formatDifference(-1.5, 'F')).toBe('−2.7 °F');
    expect(formatDifference(-0.01, 'K')).toBe('0.0 K');
  });

  it('puts contour levels of a difference at whole steps of change in every unit', () => {
    const range = { minCelsius: -2, maxCelsius: 2 };
    expect(contourLevels(range, 1, 'C', true)).toEqual({ offset: -2, scale: 4 });
    expect(contourLevels(range, 1, 'K', true)).toEqual({ offset: -2, scale: 4 });
    const f = contourLevels(range, 1, 'F', true);
    expect(f.offset).toBeCloseTo(-3.6, 9);
    expect(f.scale).toBeCloseTo(7.2, 9);
  });
});

describe('FrameRenderer display modes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('colours the change or the peaks, with their own range, while readings stay live', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const bounds = document.createElement('output');
    const renderer = new FrameRenderer(
      document.createElement('canvas'),
      document.createElement('canvas'),
      bounds,
      document.createElement('p'),
    );
    let surface: SurfaceFrame | null = null;
    renderer.onSurface = (frame) => (surface = frame);
    const frame = (raw: number[]): ThermalFrame => ({
      width: 3,
      height: 1,
      timestamp: 0,
      raw: Uint16Array.from(raw),
      conversion: { kind: 'linear', scale: 1, offset: 0 },
      uncertain: null,
      cameraState: { origin: 'assumed', values: {} },
    });
    const profile = cameraProfiles[0]!;
    const settings: ViewSettings = {
      palette: 'iron',
      range: null,
      locked: false,
      rotation: 0,
      mirrorX: false,
      mirrorY: false,
      smooth: false,
      uncertain: false,
      gain: 'high',
      display: { mode: 'difference', generation: 1 },
    };
    const draw = (raw: number[], s: ViewSettings = settings) =>
      renderer.draw({ kind: 'thermal', frame: frame(raw) }, profile, profile.videoModes[0]!, s);

    draw([20, 30, 40]);
    expect(values(surface!.celsius)).toEqual([0, 0, 0]);
    expect(bounds.textContent).toBe(
      `${formatDifference(-DIFFERENCE_MIN_SPAN, 'C')} — ${formatDifference(DIFFERENCE_MIN_SPAN, 'C')}`,
    );
    draw([21, 27.66, 40]);
    expect(values(surface!.celsius)).toEqual([1, -3, 0]); // raw is whole numbers
    expect(surface!.range).toEqual({ minCelsius: -3, maxCelsius: 3 });
    expect(surface!.difference).toBe(true);
    expect(bounds.textContent).toBe('−3.0 °C — +3.0 °C');
    // The temperatures' own range is kept for Temperature.
    expect(renderer.range).toEqual({ minCelsius: 20, maxCelsius: 40 });
    // A new generation takes a new reference.
    draw([21, 27, 40], { ...settings, display: { mode: 'difference', generation: 2 } });
    expect(values(surface!.celsius)).toEqual([0, 0, 0]);

    const peak = { ...settings, display: { mode: 'peak' as const, generation: 3 } };
    draw([20, 30, 40], peak);
    draw([50, 10, 30], peak);
    expect(values(surface!.celsius)).toEqual([50, 30, 40]);
    expect(surface!.range).toEqual({ minCelsius: 30, maxCelsius: 50 });
    expect(surface!.difference).toBe(false);
    expect(bounds.textContent).toBe('30.0 °C — 50.0 °C');

    draw([50, 10, 30], { ...settings, display: { mode: 'live', generation: 4 } });
    expect(values(surface!.celsius)).toEqual([50, 10, 30]);
  });
});

describe('FrameRenderer marks overlay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('draws the marks and labels alone on the overlay, turned like the image', () => {
    const calls = new Map<HTMLCanvasElement, string[]>();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      const log = calls.get(this) ?? [];
      calls.set(this, log);
      const record =
        (name: string) =>
        (...args: unknown[]) => {
          log.push(`${name}:${args.filter((a) => typeof a !== 'object').join(',')}`);
          return name === 'measureText' ? { width: 20 } : undefined;
        };
      return new Proxy(
        { canvas: this },
        {
          get: (target, key) =>
            key === 'canvas' ? target.canvas : typeof key === 'string' ? record(key) : undefined,
          set: () => true,
        },
      ) as unknown as CanvasRenderingContext2D;
    } as never);
    vi.stubGlobal('ImageData', class {});
    const image = document.createElement('canvas');
    const overlay = document.createElement('canvas');
    const renderer = new FrameRenderer(
      image,
      document.createElement('canvas'),
      document.createElement('output'),
      document.createElement('p'),
    );
    renderer.overlay = overlay;
    const profile = cameraProfiles[0]!;
    renderer.draw(
      {
        kind: 'thermal',
        frame: {
          width: 4,
          height: 2,
          timestamp: 0,
          raw: Uint16Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
          conversion: { kind: 'linear', scale: 1, offset: 0 },
          uncertain: null,
          cameraState: { origin: 'assumed', values: {} },
        },
      },
      profile,
      profile.videoModes[0]!,
      {
        palette: 'iron',
        range: null,
        locked: false,
        rotation: 90,
        mirrorX: false,
        mirrorY: false,
        smooth: false,
        uncertain: false,
        gain: 'high',
        analysis: { ...initialAnalysis, tracking: { min: false, max: true, centre: false } },
      },
    );
    expect([overlay.width, overlay.height]).toEqual([image.width, image.height]);
    const drawn = calls.get(overlay)!;
    // The marks canvas, turned a quarter, then the label of the maximum.
    expect(drawn).toContain(`rotate:${String(Math.PI / 2)}`);
    expect(drawn.filter((c) => c.startsWith('drawImage'))).toHaveLength(1);
    expect(drawn.some((c) => c.startsWith('fillText:8.0 °C'))).toBe(true);
    expect(drawn.some((c) => c.startsWith('putImageData'))).toBe(false);
  });
});
