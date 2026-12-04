import { describe, expect, it } from 'vitest';
import { paintIsotherms, renderPalette } from '@irvis/core';
import { GREY, PAINTED, PALETTE, flatGrid, paletteTable, pixelClasses } from '../src/flat.ts';
import { surfaceGrid, type SurfaceFrame } from '../src/surface.ts';

function frame(celsius: number[], width = celsius.length, height = 1): SurfaceFrame {
  const values = Float64Array.from(celsius);
  const range = { minCelsius: 0, maxCelsius: 10 };
  return {
    width,
    height,
    celsius: values,
    rgba: renderPalette(values, range, 'iron'),
    range,
    orientation: { rotation: 0, mirrorX: false, mirrorY: false },
    palette: 'iron',
    measurements: [],
    selected: null,
  };
}

describe('sharp view pixels', () => {
  it('smooths what the palette coloured and keeps what the flat view painted', () => {
    const f = frame([1, 5, 9, Number.NaN, 4, 6]);
    // The isotherm above 8 °C, a pixel greyed by a highlight, an uncertain pixel.
    paintIsotherms(f.rgba, f.celsius, null, [{ kind: 'above', celsius: 8, color: [255, 0, 0] }]);
    f.rgba.set(renderPalette(Float64Array.of(4), f.range, 'white-hot'), 4 * 4);
    f.rgba.set([255, 0, 255, 255], 5 * 4);
    expect(Array.from(pixelClasses(f))).toEqual([
      PALETTE,
      PALETTE,
      PAINTED,
      PAINTED,
      GREY,
      PAINTED,
    ]);
  });

  it('turns the classes with the frame', () => {
    const f = frame([1, 2, 3, 4, 5, 6], 3, 2);
    f.rgba.set([255, 0, 255, 255], 0);
    f.orientation = { rotation: 90, mirrorX: false, mirrorY: false };
    const grid = flatGrid(f);
    const turned = surfaceGrid(f, Uint8Array.from([PAINTED, 0, 0, 0, 0, 0]));
    expect([grid.width, grid.height]).toEqual([2, 3]);
    expect(Array.from(grid.extra)).toEqual(Array.from(turned.extra!));
    expect(grid.extra.indexOf(PAINTED)).toBe(1); // top right after a quarter turn
  });

  it('looks up the palette and White Hot as the flat view colours them', () => {
    const table = paletteTable('inferno');
    const values = Float64Array.from([0, 2.5, 9.99, 10]);
    const range = { minCelsius: 0, maxCelsius: 10 };
    const coloured = renderPalette(values, range, 'inferno');
    const grey = renderPalette(values, range, 'white-hot');
    values.forEach((v, i) => {
      const index = Math.min(255, Math.floor((v / 10) * 256));
      expect(Array.from(table.subarray(index * 4, index * 4 + 4))).toEqual(
        Array.from(coloured.subarray(i * 4, i * 4 + 4)),
      );
      expect(Array.from(table.subarray((256 + index) * 4, (256 + index) * 4 + 4))).toEqual(
        Array.from(grey.subarray(i * 4, i * 4 + 4)),
      );
    });
  });
});
