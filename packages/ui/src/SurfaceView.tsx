import { useEffect, useRef, useState } from 'react';
import { memoryByteSource, type ByteSource, type TemperatureUnit } from '@irvis/core';
import { canRecordCanvas, startCanvasRecording, type CanvasRecorder } from '@irvis/media';
import {
  CONTOUR_STEPS,
  DEFAULT_SURFACE_CAMERA,
  LINE_HISTORY,
  SURFACE_DISTANCE,
  SURFACE_ELEVATION,
  SurfaceRenderer,
  SurfaceUnavailable,
  contourLevels,
  historyGrid,
  historyLine,
  lineProfile,
  surfaceGrid,
  type SurfaceCamera,
  type SurfaceFrame,
  type SurfaceGrid,
} from './surface.ts';

/**
 * Hands the 3D view the frames the flat view draws: `connect(sink)` starts
 * sending them to `sink` and returns the frame already drawn, if any;
 * `connect(null)` stops. A `null` frame means there are no readings to show.
 */
export type SurfaceSource = (
  sink: ((frame: SurfaceFrame | null) => void) | null,
) => SurfaceFrame | null;

/** What the surface shows: the frame, or the selected line's temperatures over time. */
export type SurfaceShape = 'image' | 'line';

export const NO_LINE = 'Add a line in Measurements to see its temperatures over time.';
export const WAITING_FOR_FRAMES = 'Waiting for more frames of the line.';

const clamp = (value: number, range: { min: number; max: number }) =>
  Math.min(range.max, Math.max(range.min, value));
const SYMBOL: Record<TemperatureUnit, string> = { C: '°C', F: '°F', K: 'K' };

/** `irvis-3d-<date>-<time>.mp4` in local time, for a recorded 3D video. */
export function surfaceVideoName(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `irvis-3d-${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}.mp4`;
}

interface Controls {
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<Uint8Array | null>;
}

/**
 * The 3D view: the frame, or a line's temperatures over time, as a surface
 * whose height is the temperature within the colour range, coloured as the
 * flat view shows it. It only displays; readings, measurements, photos and
 * recordings stay with the flat view.
 */
export function SurfaceView({
  source,
  unit,
  saveAs,
}: {
  source: SurfaceSource;
  unit: TemperatureUnit;
  /** Saves a recorded video; without it Record video is unavailable. */
  saveAs?: ((name: string, source: ByteSource) => Promise<void>) | undefined;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [camera, setCamera] = useState<SurfaceCamera>(DEFAULT_SURFACE_CAMERA);
  const [contour, setContour] = useState<number>(0);
  const [shape, setShape] = useState<SurfaceShape>('image');
  const [message, setMessage] = useState('');
  const [note, setNote] = useState('');
  const [recording, setRecording] = useState<'off' | 'starting' | 'on' | 'saving'>('off');
  const [recordError, setRecordError] = useState('');
  const options = useRef({ camera, contour, shape, unit });
  const redraw = useRef<() => void>(() => {});
  const controls = useRef<Controls | null>(null);
  useEffect(() => {
    options.current = { camera, contour, shape, unit };
    redraw.current();
  }, [camera, contour, shape, unit]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let renderer: SurfaceRenderer | null = null;
    let frame: SurfaceFrame | null = null;
    let history: { key: string; rows: Float64Array[]; version: number } | null = null;
    let uploaded: unknown = null;
    let request = 0;
    let closed = false;
    let shownNote = '';
    let recorder: { canvas: HTMLCanvasElement; video: CanvasRecorder; start: number } | null = null;
    const show = (text: string) => {
      if (text === shownNote) return;
      shownNote = text;
      setNote(text);
    };
    const record = (frame: SurfaceFrame | null) => {
      const line = frame && historyLine(frame);
      if (!frame || !line) {
        history = null;
        return;
      }
      if (history?.key !== line.key) history = { key: line.key, rows: [], version: 0 };
      history.rows.push(lineProfile(frame, line));
      if (history.rows.length > LINE_HISTORY) history.rows.shift();
      history.version++;
    };
    const paint = () => {
      request = 0;
      if (!renderer) return;
      const { camera, contour, shape, unit } = options.current;
      let grid: SurfaceGrid | null = null;
      let identity: unknown = null;
      if (shape === 'line') {
        if (!frame || !history) show(NO_LINE);
        else if (history.rows.length < 2) show(WAITING_FOR_FRAMES);
        else {
          show('');
          identity = `${history.key}#${history.version}`;
          if (identity !== uploaded) grid = historyGrid(history.rows, frame.range, frame.palette);
        }
      } else if (frame) {
        show('');
        identity = frame;
        if (identity !== uploaded) grid = surfaceGrid(frame);
      }
      if (identity === null) renderer.clear();
      else {
        if (grid) {
          renderer.update(grid);
          uploaded = identity;
        }
        const range = renderer.range();
        renderer.render(
          camera,
          contour && range ? contourLevels(range, contour, unit, frame?.difference ?? false) : null,
        );
      }
      if (recorder) {
        // Right after drawing, while the WebGPU canvas still holds this frame.
        const context = recorder.canvas.getContext('2d');
        if (context) {
          context.fillStyle = '#07080a';
          context.fillRect(0, 0, recorder.canvas.width, recorder.canvas.height);
          context.drawImage(element, 0, 0, recorder.canvas.width, recorder.canvas.height);
          recorder.video.capture((performance.now() - recorder.start) / 1000);
        }
        // A video needs frames while nothing changes too.
        schedule();
      }
    };
    const schedule = () => {
      if (!request) request = requestAnimationFrame(paint);
    };
    redraw.current = schedule;
    const resize = () => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      element.width = Math.max(1, Math.round(element.clientWidth * ratio));
      element.height = Math.max(1, Math.round(element.clientHeight * ratio));
      schedule();
    };
    frame = source((next) => {
      frame = next;
      record(next);
      schedule();
    });
    record(frame);
    controls.current = {
      async startRecording() {
        // H.264 needs an even size; the first frame fixes it.
        const target = document.createElement('canvas');
        target.width = Math.max(2, element.width & ~1);
        target.height = Math.max(2, element.height & ~1);
        const video = await startCanvasRecording(target);
        if (closed) {
          await video.cancel();
          return;
        }
        recorder = { canvas: target, video, start: performance.now() };
        schedule();
      },
      async stopRecording() {
        const current = recorder;
        recorder = null;
        return current ? current.video.stop() : null;
      },
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize);
    observer?.observe(element);
    SurfaceRenderer.create(element, (lost) => {
      if (!closed) setMessage(lost);
    })
      .then((created) => {
        if (closed) {
          created.destroy();
          return;
        }
        renderer = created;
        resize();
      })
      .catch((e: unknown) => {
        if (!closed)
          setMessage(
            e instanceof SurfaceUnavailable
              ? e.message
              : `The 3D view could not start: ${e instanceof Error ? e.message : String(e)}`,
          );
      });
    return () => {
      closed = true;
      source(null);
      redraw.current = () => {};
      controls.current = null;
      if (recorder) void recorder.video.cancel();
      recorder = null;
      observer?.disconnect();
      if (request) cancelAnimationFrame(request);
      renderer?.destroy();
    };
  }, [source]);
  // A wheel listener that may cancel scrolling must not be passive, which React's is.
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      setCamera((c) => ({
        ...c,
        distance: clamp(c.distance * Math.exp(event.deltaY * 0.001), SURFACE_DISTANCE),
      }));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const turn = (dx: number, dy: number) =>
    setCamera((c) => ({
      ...c,
      azimuth: c.azimuth - dx,
      elevation: clamp(c.elevation + dy, SURFACE_ELEVATION),
    }));
  const keys: Record<string, () => void> = {
    ArrowLeft: () => turn(-0.1, 0),
    ArrowRight: () => turn(0.1, 0),
    ArrowUp: () => turn(0, 0.1),
    ArrowDown: () => turn(0, -0.1),
    '+': () => setCamera((c) => ({ ...c, distance: clamp(c.distance / 1.1, SURFACE_DISTANCE) })),
    '-': () => setCamera((c) => ({ ...c, distance: clamp(c.distance * 1.1, SURFACE_DISTANCE) })),
  };
  async function toggleRecording() {
    setRecordError('');
    if (recording === 'off') {
      setRecording('starting');
      try {
        await controls.current?.startRecording();
        setRecording('on');
      } catch (e) {
        setRecording('off');
        setRecordError(`Recording failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }
    if (recording !== 'on') return;
    setRecording('saving');
    try {
      const bytes = await controls.current?.stopRecording();
      if (bytes && saveAs) await saveAs(surfaceVideoName(new Date()), memoryByteSource(bytes));
    } catch (e) {
      setRecordError(`Recording failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRecording('off');
    }
  }
  const canRecord = !!saveAs && canRecordCanvas();
  return (
    <div className="surface-view">
      {message ? (
        <p className="surface-message" role="status">
          {message}
        </p>
      ) : (
        <canvas
          ref={canvas}
          className="surface-canvas"
          aria-label="3D thermal surface"
          tabIndex={0}
          onPointerDown={(e) => {
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const from = drag.current;
            if (!from || from.id !== e.pointerId) return;
            turn((e.clientX - from.x) * 0.01, (e.clientY - from.y) * 0.01);
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
          }}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onKeyDown={(e) => {
            const key = keys[e.key];
            if (!key) return;
            e.preventDefault();
            key();
          }}
        />
      )}
      {!message && note && (
        <p className="surface-message surface-note" role="status">
          {note}
        </p>
      )}
      {!message && (
        <div className="surface-controls">
          <div className="segmented" role="group" aria-label="Surface">
            {(
              [
                ['image', 'Image'],
                ['line', 'Line over time'],
              ] as const
            ).map(([value, label]) => (
              <button key={value} aria-pressed={shape === value} onClick={() => setShape(value)}>
                {label}
              </button>
            ))}
          </div>
          <label>
            Height
            <input
              type="range"
              aria-label="Surface height"
              min="0.05"
              max="1"
              step="0.05"
              value={camera.height}
              onChange={(e) => setCamera((c) => ({ ...c, height: Number(e.target.value) }))}
            />
          </label>
          <label>
            Contours
            <select
              aria-label="Contours"
              value={contour}
              onChange={(e) => setContour(Number(e.target.value))}
            >
              {CONTOUR_STEPS.map((step) => (
                <option key={step} value={step}>
                  {step ? `Every ${step} ${SYMBOL[unit]}` : 'Off'}
                </option>
              ))}
            </select>
          </label>
          <span>Drag to turn, scroll to zoom</span>
          <button
            onClick={() => setCamera((c) => ({ ...DEFAULT_SURFACE_CAMERA, height: c.height }))}
          >
            Reset view
          </button>
          <button
            className={recording === 'on' ? 'surface-recording' : undefined}
            disabled={!canRecord || recording === 'starting' || recording === 'saving'}
            title={canRecord ? undefined : 'Recording a video needs WebCodecs and file saving.'}
            onClick={() => void toggleRecording()}
          >
            {recording === 'on'
              ? 'Stop and save video'
              : recording === 'saving'
                ? 'Saving video…'
                : 'Record video'}
          </button>
          {recordError && (
            <p className="surface-error" role="alert">
              {recordError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
