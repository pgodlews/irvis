import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SurfaceFrame, SurfaceGrid } from '../src/surface.ts';

/** A renderer that records what it was asked to draw, as WebGPU is missing in jsdom. */
const drawn = vi.hoisted(() => ({
  grids: [] as { width: number; height: number }[],
  contours: [] as ({ offset: number; scale: number } | null)[],
  cleared: 0,
}));
vi.mock('../src/surface.ts', async (original) => {
  const actual = await original<typeof import('../src/surface.ts')>();
  let range: SurfaceGrid['range'] | null = null;
  return {
    ...actual,
    SurfaceRenderer: {
      create: () =>
        Promise.resolve({
          update(grid: SurfaceGrid) {
            drawn.grids.push({ width: grid.width, height: grid.height });
            range = grid.range;
          },
          range: () => range,
          render(_: unknown, contours: { offset: number; scale: number } | null) {
            drawn.contours.push(contours);
          },
          clear() {
            drawn.cleared++;
          },
          destroy() {},
        }),
    },
  };
});
const { NO_LINE, WAITING_FOR_FRAMES, SurfaceView } = await import('../src/SurfaceView.tsx');

afterEach(() => {
  cleanup();
  drawn.grids.length = 0;
  drawn.contours.length = 0;
  drawn.cleared = 0;
});

function frame(measurements: SurfaceFrame['measurements'] = []): SurfaceFrame {
  return {
    width: 4,
    height: 3,
    celsius: Float64Array.from({ length: 12 }, (_, i) => 20 + i),
    rgba: new Uint8ClampedArray(48),
    range: { minCelsius: 20, maxCelsius: 31 },
    orientation: { rotation: 0, mirrorX: false, mirrorY: false },
    palette: 'iron',
    measurements,
    selected: null,
  };
}

function mount(first: SurfaceFrame, contour = 0) {
  let sink: ((frame: SurfaceFrame | null) => void) | null = null;
  const source = (next: typeof sink) => {
    sink = next;
    return next ? first : null;
  };
  const view = (step: number) => (
    <SurfaceView source={source} contour={step} unit="C" saveAs={async () => {}} />
  );
  const { rerender } = render(view(contour));
  const send = (next: SurfaceFrame | null) => act(() => sink?.(next));
  return Object.assign(send, { contour: (step: number) => rerender(view(step)) });
}

describe('3D view controls', () => {
  it('draws contour lines at the chosen step in the display unit', async () => {
    const view = mount(frame());
    await waitFor(() => expect(drawn.contours.length).toBeGreaterThan(0));
    expect(drawn.contours.at(-1)).toBeNull();
    view.contour(0.5);
    await waitFor(() => expect(drawn.contours.at(-1)).toEqual({ offset: 40, scale: 22 }));
  });

  it('shows a line over time once the line has two frames, and says why it waits', async () => {
    const line = { id: 3, kind: 'Line' as const, x: 0, y: 0, x2: 100, y2: 0 };
    const send = mount(frame());
    await waitFor(() => expect(drawn.grids.length).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Line over time' }));
    expect(await screen.findByText(NO_LINE)).toBeTruthy();
    send(frame([line]));
    expect(await screen.findByText(WAITING_FOR_FRAMES)).toBeTruthy();
    send(frame([line]));
    await waitFor(() => expect(drawn.grids.at(-1)).toEqual({ width: 4, height: 2 }));
    expect(screen.queryByText(WAITING_FOR_FRAMES)).toBeNull();
    // Back to the image surface.
    fireEvent.click(screen.getByRole('button', { name: 'Image' }));
    await waitFor(() => expect(drawn.grids.at(-1)).toEqual({ width: 4, height: 3 }));
  });

  it('offers a video only where WebCodecs can encode it', async () => {
    mount(frame());
    const record = await screen.findByRole('button', { name: 'Record video' });
    expect((record as HTMLButtonElement).disabled).toBe(typeof VideoEncoder === 'undefined');
  });
});
