import { describe, expect, it } from 'vitest';
import { cameraProfiles, type ThermalFrame } from '@irvis/core';
import { orientPhoto } from '../src/photos.ts';
import {
  DEFAULT_SURFACE_CAMERA,
  lookAt,
  multiply,
  surfaceEye,
  surfaceGrid,
  surfaceTarget,
  viewProjection,
  type Matrix,
  type SurfaceFrame,
} from '../src/surface.ts';

const W = 4;
const H = 3;
/** Pixel i holds i °C and the colour (i, 2i, 3i, 255), so every value tells where it came from. */
function frame(orientation = { rotation: 0, mirrorX: false, mirrorY: false }): SurfaceFrame {
  const celsius = Float64Array.from({ length: W * H }, (_, i) => i);
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) rgba.set([i, 2 * i, 3 * i, 255], i * 4);
  return {
    width: W,
    height: H,
    celsius,
    rgba,
    range: { minCelsius: 0, maxCelsius: W * H - 1 },
    orientation,
  };
}

function transform(m: Matrix, p: [number, number, number]) {
  const out = [0, 0, 0, 0];
  for (let row = 0; row < 4; row++)
    out[row] = m[row]! * p[0] + m[4 + row]! * p[1] + m[8 + row]! * p[2] + m[12 + row]!;
  return out.map((v, i) => (i < 3 ? v / out[3]! : v));
}

describe('3D surface grid', () => {
  it('maps temperatures to heights within the colour range, clamped, and 0 without a temperature', () => {
    const f = frame();
    f.range = { minCelsius: 2, maxCelsius: 6 };
    f.celsius[1] = Number.NaN;
    const { heights } = surfaceGrid(f);
    expect(heights[0]).toBe(0); // below the range
    expect(heights[1]).toBe(0); // no temperature
    expect(heights[4]).toBeCloseTo(0.5, 6);
    expect(heights[11]).toBe(1); // above the range
  });

  it('turns the frame as photos and the flat view turn it', () => {
    const conversion = cameraProfiles[0]!.conversions[0]!.conversion;
    const photo: ThermalFrame = {
      width: W,
      height: H,
      timestamp: 0,
      raw: Uint16Array.from({ length: W * H }, (_, i) => i),
      conversion,
      cameraState: { origin: 'assumed', values: {} },
      uncertain: null,
    };
    for (const rotation of [0, 90, 180, 270])
      for (const mirrorX of [false, true])
        for (const mirrorY of [false, true]) {
          const grid = surfaceGrid(frame({ rotation, mirrorX, mirrorY }));
          const turned = orientPhoto(photo, rotation, mirrorX, mirrorY);
          expect([grid.width, grid.height]).toEqual([turned.width, turned.height]);
          const fromHeights = Array.from(grid.heights, (h) => Math.round(h * (W * H - 1)));
          expect(fromHeights).toEqual(Array.from(turned.raw));
          const fromColours = Array.from({ length: W * H }, (_, i) => grid.rgba[i * 4]);
          expect(fromColours).toEqual(Array.from(turned.raw));
          expect(grid.rgba[(W * H - 1) * 4 + 3]).toBe(255);
        }
  });
});

describe('3D surface camera', () => {
  it('looks at its target from its eye with an orthonormal view', () => {
    const view = lookAt([1, -2, 3], [0, 0, 0.1]);
    const rows = [0, 1, 2].map((r) => [view[r]!, view[4 + r]!, view[8 + r]!]);
    for (const [i, a] of rows.entries())
      for (const [j, b] of rows.entries())
        expect(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!).toBeCloseTo(i === j ? 1 : 0, 6);
    // The eye goes to the origin of view space.
    for (const v of transform(view, [1, -2, 3]).slice(0, 3)) expect(v).toBeCloseTo(0, 5);
  });

  it('projects the target to the middle of the canvas and keeps depth between 0 and 1', () => {
    const camera = DEFAULT_SURFACE_CAMERA;
    const matrix = viewProjection(camera, 1.5);
    const [x, y, z] = transform(matrix, surfaceTarget(camera));
    expect(x).toBeCloseTo(0, 5);
    expect(y).toBeCloseTo(0, 5);
    expect(z).toBeGreaterThan(0);
    expect(z).toBeLessThan(1);
    // The grid's corners stay in view, and the near edge is closer than the far one.
    const near = transform(matrix, [0, -1, 0]);
    const far = transform(matrix, [0, 1, 0]);
    for (const p of [near, far, transform(matrix, [-1, 0, 0]), transform(matrix, [1, 0, 0])]) {
      expect(Math.abs(p[0]!)).toBeLessThan(1);
      expect(Math.abs(p[1]!)).toBeLessThan(1);
    }
    expect(near[2]).toBeLessThan(far[2]!);
  });

  it('puts the eye at its distance, above the grid, and in front of the bottom edge at azimuth 0', () => {
    const eye = surfaceEye({ ...DEFAULT_SURFACE_CAMERA, azimuth: 0 });
    expect(Math.hypot(...eye)).toBeCloseTo(DEFAULT_SURFACE_CAMERA.distance, 6);
    expect(eye[0]).toBeCloseTo(0, 9);
    expect(eye[1]).toBeLessThan(0);
    expect(eye[2]).toBeGreaterThan(0);
  });

  it('multiplies column-major matrices', () => {
    const translate = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 3, 4, 1]);
    const scale = new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1]);
    // Scale first, then translate.
    expect(transform(multiply(translate, scale), [1, 1, 1]).slice(0, 3)).toEqual([4, 5, 6]);
  });
});
