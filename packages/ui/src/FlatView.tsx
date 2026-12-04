import { useEffect, useRef } from 'react';
import type { TemperatureUnit } from '@irvis/core';
import { FlatRenderer, SharpUnavailable, flatGrid } from './flat.ts';
import { contourLevels, type SurfaceFrame } from './surface.ts';
import type { SurfaceSource } from './SurfaceView.tsx';

/**
 * The flat view drawn sharp with WebGPU: the frame interpolated to the canvas's
 * device pixels, in the same place and size as the image canvas, which stays
 * on top, transparent, for pointer input. `onUnavailable` reports why it cannot
 * draw, after which the viewer shows the image canvas again.
 */
export function FlatView({
  source,
  contour,
  unit,
  onUnavailable,
}: {
  source: SurfaceSource;
  /** Contour step in degrees of `unit`; 0 for none. */
  contour: number;
  unit: TemperatureUnit;
  onUnavailable: (message: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const options = useRef({ contour, unit });
  const redraw = useRef<() => void>(() => {});
  const failed = useRef(onUnavailable);
  failed.current = onUnavailable;
  useEffect(() => {
    options.current = { contour, unit };
    redraw.current();
  }, [contour, unit]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let renderer: FlatRenderer | null = null;
    let frame: SurfaceFrame | null = null;
    let uploaded: SurfaceFrame | null = null;
    let aspect = 0;
    let request = 0;
    let closed = false;
    const fit = () => {
      // The drawing buffer has the image's shape, so object-fit: contain puts it
      // where the image canvas shows the image, at the screen's resolution.
      if (!aspect) return;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const box = { width: element.clientWidth, height: element.clientHeight };
      const width = Math.min(box.width, box.height * aspect);
      const w = Math.max(1, Math.round(width * ratio));
      const h = Math.max(1, Math.round((width / aspect) * ratio));
      if (element.width !== w) element.width = w;
      if (element.height !== h) element.height = h;
    };
    const paint = () => {
      request = 0;
      if (!renderer || !frame) return;
      if (frame !== uploaded) {
        const grid = flatGrid(frame);
        renderer.update(grid, frame.palette);
        uploaded = frame;
        if (grid.width / grid.height !== aspect) {
          aspect = grid.width / grid.height;
          fit();
        }
      }
      const { contour, unit } = options.current;
      renderer.render(
        contour ? contourLevels(frame.range, contour, unit, frame.difference ?? false) : null,
      );
    };
    const schedule = () => {
      if (!request) request = requestAnimationFrame(paint);
    };
    redraw.current = schedule;
    frame = source((next) => {
      frame = next;
      schedule();
    });
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            fit();
            schedule();
          });
    observer?.observe(element);
    FlatRenderer.create(element, (lost) => {
      if (!closed) failed.current(lost);
    })
      .then((created) => {
        if (closed) {
          created.destroy();
          return;
        }
        renderer = created;
        schedule();
      })
      .catch((e: unknown) => {
        if (!closed)
          failed.current(
            e instanceof SharpUnavailable
              ? e.message
              : `Sharp could not start: ${e instanceof Error ? e.message : String(e)}`,
          );
      });
    return () => {
      closed = true;
      source(null);
      redraw.current = () => {};
      observer?.disconnect();
      if (request) cancelAnimationFrame(request);
      renderer?.destroy();
    };
  }, [source]);
  return <canvas ref={canvas} className="flat-sharp" aria-hidden="true" />;
}
