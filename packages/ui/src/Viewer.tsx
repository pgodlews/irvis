import { CameraControls } from './CameraControls.tsx';
import { recordedView } from './recorded-view.ts';
import { exportMp4 } from '@irvis/media';
import { RecordingControls } from './RecordingControls.tsx';
import type { HostFiles } from './files.ts';
import type { ByteSource, RecordingPlayer } from '@irvis/core';
import { PhotoGallery } from './PhotoGallery.tsx';
import { photoCorrection } from './photos.ts';
import { AnalysisControls } from './AnalysisControls.tsx';
import { initialAnalysis, type Measurement } from './measurements.ts';
import {
  DRAG_PIXELS,
  findHandle,
  handlePixel,
  imagePixel,
  moveHandle,
  toPercent,
  type Handle,
} from './pointer.ts';
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  PALETTES,
  IrvisReader,
  memoryByteSource,
  unitSymbol,
  rangeProblems,
  findVideoMode,
  type CameraBackend,
  type CameraProfile,
  type CameraStateSnapshot,
  type CameraSession,
  type RawFrame,
  type VideoMode,
  type SnapshotOptions,
} from '@irvis/core';
import { Icon } from './Icon.tsx';
import { FrameRenderer, type DisplayMode, type ViewSettings } from './render.ts';

const DISPLAY_MODES: readonly (readonly [DisplayMode, string])[] = [
  ['live', 'Temperature'],
  ['difference', 'Difference'],
  ['peak', 'Peak hold'],
];
import type { SurfaceFrame } from './surface.ts';
import { SurfaceView, type SurfaceSource } from './SurfaceView.tsx';
import { FlatView } from './FlatView.tsx';
import { CONTOUR_STEPS } from './surface.ts';
import { TrendChart } from './TrendChart.tsx';
import { ReadingHistory } from './trend.ts';

export interface ViewerProps {
  /** The host's libraries and how it saves a copy for the user. */
  files: HostFiles;
  openRecording?: (source: ByteSource) => Promise<RecordingPlayer>;
  backend: CameraBackend;
  profile: CameraProfile;
  /** The backend's id of the camera that Start opens; empty disables Start. */
  device: string;
  /** The video mode that Start opens; empty disables Start. */
  modeId: string;
  /** Shown before Start instead of the profile name, so the app can offer its profile choice there. */
  profilePicker?: ReactNode;
  /** Only supply when the backend actually implements command dispatch. */
  captureError?: string;
  command?: (id: string, value?: number) => Promise<void>;
}
export function Viewer({
  backend,
  profile,
  device,
  modeId,
  profilePicker,
  command,
  files,
  openRecording,
  captureError = '',
}: ViewerProps) {
  const photoLibrary = files.photos;
  const recordingStorage = files.recordings;
  const [session, setSession] = useState<CameraSession | null>(null);
  const [commandSession, setCommandSession] = useState(0);
  const [cameraState, setCameraState] = useState<CameraStateSnapshot>();
  const [hasFrame, setHasFrame] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [orientationLock, setOrientationLock] = useState(false);
  const [rangeMode, setRangeMode] = useState('auto');
  const [lower, setLower] = useState('20');
  const [upper, setUpper] = useState('40');
  const [zoom, setZoom] = useState('1');
  const [settings, setSettings] = useState<ViewSettings>({
    palette: 'iron',
    range: null,
    locked: false,
    rotation: 0,
    mirrorX: false,
    mirrorY: false,
    smooth: false,
    uncertain: false,
    gain: 'high',
    analysis: initialAnalysis,
    display: { mode: 'live', generation: 0 },
  });
  const playbackCorrectionOverride = useRef(false);
  const playbackRef = useRef<RecordingPlayer | null>(null);
  const rendererRef = useRef<FrameRenderer | null>(null);
  const [view3d, setView3d] = useState(false);
  const [contour, setContour] = useState(0);
  const [sharpError, setSharpError] = useState('');
  const overlay = useRef<HTMLCanvasElement>(null);
  const readingHistory = useRef(new ReadingHistory()).current;
  const surfaceSink = useRef<((frame: SurfaceFrame | null) => void) | null>(null);
  // Stable, so the 3D view keeps its graphics device across renders.
  const surfaceSource = useRef<SurfaceSource>((sink) => {
    surfaceSink.current = sink;
    return rendererRef.current?.surfaceFrame() ?? null;
  }).current;
  const [savingPhoto, setSavingPhoto] = useState(false);
  const [galleryFilter, setGalleryFilter] = useState('all');
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryRevision, setGalleryRevision] = useState(0);
  const [photoStatus, setPhotoStatus] = useState('');
  const [saveError, setSaveError] = useState('');
  const [analysisRevision, setAnalysisRevision] = useState(0);
  // One counter for objects added with the buttons and on the image; a new source starts at 1.
  const nextObjectId = useRef(1);
  useEffect(() => {
    nextObjectId.current = 1;
  }, [analysisRevision]);
  function newObjectId(objects: Measurement[]) {
    const id = Math.max(nextObjectId.current, ...objects.map((o) => o.id + 1));
    nextObjectId.current = id + 1;
    return id;
  }
  /**
   * The one pointer measuring on the image: dragging a handle (from `start`,
   * keeping the `offset` between the handle and the pointer), or a finger or
   * pen that adds a point if it lifts without moving.
   */
  const gesture = useRef<
    | {
        kind: 'drag';
        pointerId: number;
        start: { x: number; y: number };
        moving: boolean;
        handle: Handle;
        image: { width: number; height: number };
        offset: { x: number; y: number };
      }
    | { kind: 'tap'; pointerId: number; start: { x: number; y: number } }
    | null
  >(null);
  // The object whose handle the mouse is over; the cursor falls back once it is deleted.
  const [overHandle, setOverHandle] = useState<number | null>(null);
  async function capturePhoto() {
    if (!photoLibrary || !rendererRef.current) return;
    setSavingPhoto(true);
    setPhotoError('');
    setPhotoStatus('');
    setSaveError('');
    try {
      const bytes = await rendererRef.current.capturePhoto();
      const createdAt = Date.now();
      const id = crypto.randomUUID();
      const name = `irvis-${new Date(createdAt).toISOString().replaceAll(':', '-')}-${id.slice(0, 8)}.png`;
      await photoLibrary.save({ id, name, createdAt, bytes });
      setGalleryRevision((value) => value + 1);
      setGalleryOpen(true);
      setPhotoStatus(`Saved ${name}`);
    } catch (e) {
      setSaveError(String(e));
    } finally {
      setSavingPhoto(false);
    }
  }
  const [triggered, setTriggered] = useState(false);
  const [photoName, setPhotoName] = useState('');
  const [photoError, setPhotoError] = useState('');
  const photoGeneration = useRef(0);
  const readouts = useRef<HTMLOutputElement>(null);
  const audio = useRef<AudioContext | null>(null);
  // Adapter capture errors belong to the camera, not a loaded photo.
  // Local errors (including photo rendering failures) still apply to the current view.
  const failure = error || (photoName ? '' : captureError);
  const sounding = settings.analysis!.alarm && triggered && (!!session || !!photoName) && !failure;
  useEffect(() => {
    if (!sounding || !audio.current) return;
    const context = audio.current;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    gain.gain.value = 0.05;
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    return () => {
      oscillator.stop();
      oscillator.disconnect();
      gain.disconnect();
    };
  }, [sounding]);
  useEffect(
    () => () => {
      playbackRef.current?.close();
      photoGeneration.current++;
      void audio.current?.close();
    },
    [],
  );
  async function openPhoto(file: Pick<File, 'name' | 'arrayBuffer'>) {
    const token = ++photoGeneration.current;
    setPhotoError('');
    try {
      const reader = await IrvisReader.open(
        memoryByteSource(new Uint8Array(await file.arrayBuffer())),
      );
      if (reader.frames.length !== 1)
        throw new Error('Choose a photo containing one thermal frame.');
      const { frame } = await reader.readFrame(0);
      if (token !== photoGeneration.current) return;
      await stop();
      playbackRef.current?.close();
      playbackRef.current = null;
      if (token !== photoGeneration.current) return;
      latest.current = {
        frame: { kind: 'thermal', frame },
        captureMetadata: {
          profile: reader.header.profile,
          fps: reader.header.fps,
          path: reader.header.path,
        },
        generation: generation.current,
        mode: profile.videoModes.find((m) => m.layout)!,
      };
      setSettings((s) => ({
        ...s,
        rotation: 0,
        mirrorX: false,
        mirrorY: false,
        analysis: {
          ...s.analysis!,
          objects: [],
          selected: null,
          correction: photoCorrection(reader.header.viewState),
          alarm: false,
        },
      }));
      setAnalysisRevision((value) => value + 1);
      setPhotoName(file.name);
      setHasFrame(true);
      setError('');
    } catch (e) {
      if (token === photoGeneration.current) setPhotoError(String(e));
    }
  }
  const canvas = useRef<HTMLCanvasElement>(null),
    scale = useRef<HTMLCanvasElement>(null);
  const bounds = useRef<HTMLOutputElement>(null),
    warning = useRef<HTMLParagraphElement>(null);
  const current = useRef(settings);
  const latest = useRef<{
    frame: RawFrame;
    mode: VideoMode;
    generation: number;
    receivedAt?: number;
    captureMetadata?: Pick<SnapshotOptions, 'profile' | 'fps' | 'path'>;
  } | null>(null);
  const active = useRef<CameraSession | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    current.current = settings;
  }, [settings]);
  useEffect(() => {
    return () => {
      generation.current++;
      void active.current?.close().catch(() => {});
      active.current = null;
    };
  }, [backend]);
  useEffect(() => {
    if (!canvas.current || !scale.current || !bounds.current || !warning.current) return;
    const renderer = new FrameRenderer(
      canvas.current,
      scale.current,
      bounds.current,
      warning.current,
      readouts.current ?? undefined,
      (active) => setTriggered(active && latest.current?.generation === generation.current),
    );
    rendererRef.current = renderer;
    renderer.onSurface = (frame) => surfaceSink.current?.(frame);
    renderer.onReadings = (sample) => readingHistory.add(sample);
    let previousFrame = latest.current;
    let previousSettings = current.current;
    let request = 0;
    const draw = () => {
      const value = latest.current;
      if (value && (value !== previousFrame || previousSettings !== current.current)) {
        // Set while Sharp shows the image, which then needs the marks on their own.
        renderer.overlay = overlay.current;
        try {
          renderer.draw(value.frame, profile, value.mode, {
            ...current.current,
            alarmGeneration: value.generation,
            ...(value.receivedAt === undefined ? {} : { receivedAt: value.receivedAt }),
            ...(value.captureMetadata ? { captureMetadata: value.captureMetadata } : {}),
          });
        } catch (e) {
          setTriggered(false);
          if (readouts.current) readouts.current.textContent = 'Readings unavailable';
          setError(String(e));
        }
        previousFrame = value;
        previousSettings = current.current;
      }
      request = requestAnimationFrame(draw);
    };
    request = requestAnimationFrame(draw);
    return () => {
      rendererRef.current = null;
      cancelAnimationFrame(request);
    };
  }, [profile]);
  useEffect(() => {
    if (!session) return;
    const token = generation.current;
    let received = false;
    return session.frames.subscribe((frame) => {
      if (token !== generation.current) return;
      if (frame.kind === 'yuyv') {
        const snapshot = frame.cameraState;
        setCameraState((previous) =>
          JSON.stringify(previous) === JSON.stringify(snapshot) ? previous : snapshot,
        );
      }
      if (!received) {
        received = true;
        setHasFrame(true);
      }
      latest.current = {
        frame,
        mode: session.mode,
        generation: token,
        receivedAt: performance.now(),
      };
    });
  }, [session]);
  async function connect() {
    setCommandSession((value) => value + 1);
    setCameraState(undefined);
    playbackRef.current?.close();
    playbackRef.current = null;
    photoGeneration.current++;
    setPhotoName('');
    setPhotoError('');
    setTriggered(false);
    const token = ++generation.current;
    setBusy(true);
    setError('');
    setHasFrame(false);
    setConfirmed(false);
    if (backend.id === 'browser') setSettings((s) => ({ ...s, gain: 'high' }));
    try {
      const opened = await backend.open({ deviceId: device, profile, modeId });
      if (token !== generation.current) {
        await opened.close();
        return;
      }
      active.current = opened;
      setSession(opened);
    } catch (e) {
      if (token === generation.current) setError(String(e));
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }
  async function stop() {
    setCommandSession((value) => value + 1);
    setCameraState(undefined);
    playbackRef.current?.pause();
    generation.current++;
    setTriggered(false);
    if (photoName) {
      setSettings((s) => ({ ...s, analysis: { ...s.analysis!, alarm: false } }));
      if (latest.current) latest.current = { ...latest.current, generation: generation.current };
    }
    setBusy(false);
    const opened = active.current;
    active.current = null;
    setSession(null);
    try {
      await opened?.close();
    } catch (e) {
      setError(String(e));
    }
  }
  const range = { minCelsius: Number(lower), maxCelsius: Number(upper) };
  const invalid = lower.trim() === '' || upper.trim() === '' || rangeProblems(range).length > 0;
  const update = (patch: Partial<ViewSettings>) => setSettings((s) => ({ ...s, ...patch }));
  const viewMode = session?.mode ?? findVideoMode(profile, modeId);
  // The camera's picture without temperatures; a photo or recording opened over it has them.
  const imageView = viewMode?.layout === null && !photoName;
  // The 3D view needs temperatures, so an image-only mode always shows flat.
  const showSurface = view3d && !imageView && hasFrame;
  const displayMode = settings.display?.mode ?? 'live';
  const showSharp = !!settings.sharp && !showSurface && !imageView && hasFrame;
  const gpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
  // The profile's camera commands are for its own modes; another may be another camera's.
  const controls = !imageView || !viewMode || profile.videoModes.includes(viewMode);
  /** The unrotated image pixel at a client position, when the canvas shows temperatures. */
  function pointedPixel(x: number, y: number, clamp: boolean) {
    const image = rendererRef.current?.recordingFrame()?.frame;
    const element = canvas.current;
    if (imageView || !image || !element) return null;
    const at = imagePixel({ x, y }, element.getBoundingClientRect(), image, settings, clamp);
    return at && { at, image: { width: image.width, height: image.height } };
  }
  function handleAt(pointed: NonNullable<ReturnType<typeof pointedPixel>>) {
    const analysis = settings.analysis!;
    // About ten screen pixels around a handle grab it, at any zoom.
    const radius = Math.max(1.5, 10 / pointed.at.scale);
    return findHandle(analysis.objects, analysis.selected, pointed.image, pointed.at, radius);
  }
  function addPoint(pointed: NonNullable<ReturnType<typeof pointedPixel>>) {
    const id = newObjectId(settings.analysis!.objects);
    const x = toPercent(pointed.at.x, pointed.image.width),
      y = toPercent(pointed.at.y, pointed.image.height);
    const point: Measurement = { id, kind: 'Point', x, y, x2: x, y2: y };
    setSettings((s) => ({
      ...s,
      analysis: { ...s.analysis!, objects: [...s.analysis!.objects, point], selected: id },
    }));
    return id;
  }
  // A finger on a handle must drag it rather than scroll the page. Only a
  // non-passive touchstart can decide that per touch; React's is passive.
  const grabsHandle = useRef<(x: number, y: number) => boolean>(() => false);
  useEffect(() => {
    grabsHandle.current = (x, y) => {
      const pointed = pointedPixel(x, y, false);
      return !!pointed && !!handleAt(pointed);
    };
  });
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const touchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (event.touches.length === 1 && touch && grabsHandle.current(touch.clientX, touch.clientY))
        event.preventDefault();
    };
    element.addEventListener('touchstart', touchStart, { passive: false });
    return () => element.removeEventListener('touchstart', touchStart);
  }, []);
  function pointerDown(event: ReactPointerEvent<HTMLCanvasElement>) {
    // One pointer at a time; a second finger is left to the browser. The same
    // pointer pressed again means its release was lost: start afresh.
    if (gesture.current && gesture.current.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (event.button !== 0) return;
    const pointed = pointedPixel(event.clientX, event.clientY, false);
    if (!pointed) return;
    const start = { x: event.clientX, y: event.clientY };
    let handle = handleAt(pointed);
    if (!handle && (event.pointerType === 'touch' || event.pointerType === 'pen')) {
      // A finger or pen may be starting to scroll: add the point when it lifts.
      gesture.current = { kind: 'tap', pointerId: event.pointerId, start };
      return;
    }
    event.preventDefault();
    let offset = { x: 0, y: 0 };
    if (handle) {
      const id = handle.id;
      const object = settings.analysis!.objects.find((o) => o.id === id)!;
      const spot = handlePixel(object, handle, pointed.image);
      offset = { x: spot.x - pointed.at.x, y: spot.y - pointed.at.y };
      setSettings((s) => ({ ...s, analysis: { ...s.analysis!, selected: id } }));
    } else handle = { id: addPoint(pointed), keys: ['x', 'y'] };
    gesture.current = {
      kind: 'drag',
      pointerId: event.pointerId,
      start,
      moving: false,
      handle,
      image: pointed.image,
      offset,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }
  function pointerMove(event: ReactPointerEvent<HTMLCanvasElement>) {
    const current = gesture.current;
    if (!current) {
      if (event.pointerType === 'touch') return;
      const pointed = pointedPixel(event.clientX, event.clientY, false);
      const over = (pointed && handleAt(pointed)?.id) ?? null;
      if (over !== overHandle) setOverHandle(over);
      return;
    }
    if (event.pointerId !== current.pointerId) return;
    // Below a few screen pixels a press is a click, which must not nudge anything.
    const moved =
      Math.hypot(event.clientX - current.start.x, event.clientY - current.start.y) >= DRAG_PIXELS;
    if (current.kind === 'tap') {
      if (moved) gesture.current = null;
      return;
    }
    if (!current.moving && !moved) return;
    current.moving = true;
    const pointed = pointedPixel(event.clientX, event.clientY, true);
    if (!pointed) return;
    const { image, offset } = current;
    const at = {
      x: Math.min(image.width - 1, Math.max(0, pointed.at.x + offset.x)),
      y: Math.min(image.height - 1, Math.max(0, pointed.at.y + offset.y)),
    };
    setSettings((s) => ({
      ...s,
      analysis: {
        ...s.analysis!,
        objects: moveHandle(s.analysis!.objects, current.handle, image, at),
      },
    }));
  }
  function pointerEnd(event: ReactPointerEvent<HTMLCanvasElement>) {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointerId) return;
    gesture.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (current.kind === 'tap' && event.type === 'pointerup') {
      const pointed = pointedPixel(event.clientX, event.clientY, false);
      if (pointed) addPoint(pointed);
    }
  }
  const gains = profile.state.find((f) => f.id === 'gain');
  const gainOptions = gains?.kind === 'enum' ? gains.values : ['high', 'low'];
  return (
    <section aria-label="Thermal viewer" className="viewer">
      <div className="viewer-topbar">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h2>
            {photoName ? 'Photo analysis' : 'Live view'}{' '}
            <span className={`status-badge ${session && hasFrame && !failure ? 'is-live' : ''}`}>
              <i />
              {failure
                ? 'Capture error'
                : busy
                  ? 'Connecting'
                  : session
                    ? hasFrame
                      ? backend.id === 'replay'
                        ? 'Demo running'
                        : 'Live'
                      : 'Waiting for frames'
                    : hasFrame
                      ? 'Paused'
                      : 'Ready'}
            </span>
          </h2>
        </div>
        <div className="transport">
          {backend.id === 'replay' ? (
            <span className="source-note">Synthetic scene · no camera needed</span>
          ) : (
            !profilePicker && <span className="source-note">{profile.name}</span>
          )}
          {profilePicker}
          <button
            className="primary-button"
            disabled={busy || !!session || !device || !modeId}
            onClick={() => void connect()}
          >
            <Icon name="play" />
            Start
          </button>
          <button
            className="stop-button"
            disabled={!busy && !session && !photoName}
            onClick={() => void stop()}
          >
            <Icon name="stop" />
            Stop
          </button>
        </div>
      </div>
      <div className="workspace-grid">
        <div className="preview-column">
          <div className="preview-card">
            <div className="preview-meta">
              <span>
                {backend.id === 'replay' ? 'DEMO' : imageView ? 'IMAGE ONLY' : 'THERMAL'}
                <span className="meta-divider">/</span>
                {imageView && viewMode
                  ? `${viewMode.width} × ${viewMode.height}`
                  : `${profile.sensor.width} × ${profile.sensor.height}`}
              </span>
              <span>
                {settings.sharp ? 'Sharp' : settings.smooth ? 'Smooth' : 'Clear'} ·{' '}
                {settings.rotation}°
              </span>
            </div>
            <div className={`view-stage ${hasFrame ? 'has-frame' : ''}`}>
              <div
                className="image-layers"
                hidden={showSurface}
                style={{
                  width: `${Number(zoom) * 100}%`,
                  height: `${Number(zoom) * 100}%`,
                  maxWidth: Number(zoom) > 1 ? 'none' : '100%',
                }}
              >
                {showSharp && (
                  <FlatView
                    source={surfaceSource}
                    contour={contour}
                    unit={settings.analysis!.unit}
                    onUnavailable={(message) => {
                      setSharpError(message);
                      update({ sharp: false });
                    }}
                  />
                )}
                {showSharp && <canvas ref={overlay} className="image-marks" aria-hidden="true" />}
                <canvas
                  ref={canvas}
                  aria-label="Thermal image"
                  onPointerDown={pointerDown}
                  onPointerMove={pointerMove}
                  onPointerUp={pointerEnd}
                  onPointerCancel={pointerEnd}
                  onLostPointerCapture={pointerEnd}
                  onPointerLeave={() => setOverHandle(null)}
                  hidden={showSurface}
                  style={{
                    // Under Sharp it only takes the pointer; the layers below show the image.
                    ...(showSharp ? { opacity: 0 } : {}),
                    ...(imageView || !hasFrame
                      ? {}
                      : {
                          cursor: settings.analysis!.objects.some((o) => o.id === overHandle)
                            ? 'move'
                            : 'crosshair',
                          // Scrolling and pinch zoom stay; a double tap adds points, not zoom.
                          touchAction: 'manipulation',
                        }),
                  }}
                />
              </div>
              {showSurface && (
                <SurfaceView
                  source={surfaceSource}
                  contour={contour}
                  unit={settings.analysis!.unit}
                  saveAs={files.saveAs}
                />
              )}
              {!hasFrame && (
                <div className="empty-view">
                  <span className="empty-icon">
                    <Icon name="image" />
                  </span>
                  <h3>
                    {busy || session ? 'Waiting for the first frame' : 'A different way to see'}
                  </h3>
                  <p>
                    {backend.id === 'replay'
                      ? 'Explore the thermal viewer with a synthetic scene.'
                      : imageView
                        ? 'This video mode has no temperature data: Start shows the camera’s image only.'
                        : 'Connect your camera and start a thermal view.'}
                  </p>
                  <span>{busy || session ? 'Capture is starting…' : 'Press Start to begin'}</span>
                </div>
              )}
            </div>
            {/* Hidden, not removed: the renderer holds these elements from its mount. */}
            <div className="scale-strip" hidden={imageView}>
              <canvas ref={scale} aria-label="Temperature scale" className="temperature-scale" />
              <div className="scale-caption">
                <output ref={bounds} aria-label="Colour bounds">
                  Waiting for frames
                </output>
                <span>
                  {displayMode === 'difference'
                    ? 'Difference · auto range'
                    : `${displayMode === 'peak' ? 'Peak hold · ' : ''}${
                        settings.locked
                          ? 'Locked scale'
                          : rangeMode === 'manual'
                            ? 'Manual range'
                            : 'Auto range'
                      }`}{' '}
                  · {unitSymbol(settings.analysis!.unit)}
                </span>
              </div>
            </div>
          </div>
          {saveError && (
            <p className="notice error-notice" role="alert">
              Photo capture failed: {saveError}
            </p>
          )}
          {photoError && (
            <p className="notice error-notice" role="alert">
              Photo import failed: {photoError}
            </p>
          )}
          {failure && (
            <p className="notice error-notice" role="alert">
              {failure}
            </p>
          )}
          {sharpError && (
            <p className="notice error-notice" role="alert">
              {sharpError}
            </p>
          )}
          <p ref={warning} className="notice" role="status" />
          <div className="preview-toolbar">
            <label className="zoom-control">
              Scale
              <select
                aria-label="Scale"
                value={zoom}
                disabled={showSurface}
                onChange={(e) => setZoom(e.target.value)}
              >
                <option value="0.5">50%</option>
                <option value="1">Fit</option>
                <option value="2">200%</option>
              </select>
            </label>
            <div className="segmented" role="group" aria-label="Rendering">
              {(['Clear', 'Smooth', 'Sharp'] as const).map((value) => (
                <button
                  key={value}
                  aria-pressed={
                    value === 'Sharp'
                      ? !!settings.sharp
                      : !settings.sharp && settings.smooth === (value === 'Smooth')
                  }
                  disabled={value === 'Sharp' && (!gpu || imageView)}
                  title={
                    value === 'Sharp' && !gpu
                      ? 'Sharp needs WebGPU, which this browser does not have.'
                      : undefined
                  }
                  onClick={() => {
                    setSharpError('');
                    update(
                      value === 'Sharp'
                        ? { sharp: true, smooth: false }
                        : { sharp: false, smooth: value === 'Smooth' },
                    );
                  }}
                >
                  {value}
                </button>
              ))}
            </div>
            {!imageView && (
              <div className="segmented" role="group" aria-label="View">
                {(['Flat', '3D'] as const).map((value) => (
                  <button
                    key={value}
                    aria-pressed={view3d === (value === '3D')}
                    onClick={() => setView3d(value === '3D')}
                  >
                    {value}
                  </button>
                ))}
              </div>
            )}
            {!imageView && (
              <label className="zoom-control">
                Contours
                <select
                  aria-label="Contours"
                  value={contour}
                  disabled={!showSurface && !showSharp}
                  title={
                    !showSurface && !showSharp
                      ? 'Contour lines are drawn in Sharp and 3D.'
                      : undefined
                  }
                  onChange={(e) => setContour(Number(e.target.value))}
                >
                  {CONTOUR_STEPS.map((step) => (
                    <option key={step} value={step}>
                      {step
                        ? `Every ${String(step)} ${unitSymbol(settings.analysis!.unit)}`
                        : 'Off'}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!imageView && (
              <div className="segmented" role="group" aria-label="Show">
                {DISPLAY_MODES.map(([value, label]) => (
                  <button
                    key={value}
                    aria-pressed={displayMode === value}
                    onClick={() =>
                      setSettings((s) => ({
                        ...s,
                        display: {
                          mode: value,
                          generation: (s.display?.generation ?? 0) + 1,
                        },
                      }))
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {!imageView && displayMode !== 'live' && (
              <button
                className="display-reset"
                onClick={() =>
                  setSettings((s) => ({
                    ...s,
                    display: {
                      mode: displayMode,
                      generation: (s.display?.generation ?? 0) + 1,
                    },
                  }))
                }
              >
                {displayMode === 'difference' ? 'New reference' : 'Reset peaks'}
              </button>
            )}
            {!imageView && (
              <label className="switch-label">
                <input
                  type="checkbox"
                  checked={settings.uncertain}
                  onChange={(e) => update({ uncertain: e.target.checked })}
                />
                <span>Uncertain pixels</span>
              </label>
            )}
          </div>
          {/* Hidden, not removed: the renderer holds the readings output from its mount. */}
          <section className="panel-card" aria-label="Readings" hidden={imageView}>
            <div className="panel-heading">
              <h3>Readings</h3>
              {!imageView && (
                <div className="chip-group" role="group" aria-label="Tracking shortcuts">
                  {(['min', 'max', 'centre'] as const).map((key) => (
                    <button
                      key={key}
                      className="chip"
                      aria-pressed={settings.analysis!.tracking[key]}
                      onClick={() =>
                        update({
                          analysis: {
                            ...settings.analysis!,
                            tracking: {
                              ...settings.analysis!.tracking,
                              [key]: !settings.analysis!.tracking[key],
                            },
                          },
                        })
                      }
                    >
                      Track {key}
                    </button>
                  ))}
                </div>
              )}
              {!imageView && (
                <p
                  role="status"
                  className={`status-pill ${
                    !settings.analysis!.alarm ? '' : triggered ? 'is-alert' : 'is-armed'
                  }`}
                >
                  {!settings.analysis!.alarm
                    ? 'Alarm disabled'
                    : triggered
                      ? 'Alarm triggered'
                      : 'Alarm enabled — below threshold'}
                </p>
              )}
            </div>
            <output
              ref={readouts}
              className="readings"
              aria-label="Measurement readings"
              hidden={imageView}
            />
            {!imageView && <TrendChart history={readingHistory} unit={settings.analysis!.unit} />}
            {!imageView &&
              !Object.values(settings.analysis!.tracking).some(Boolean) &&
              settings.analysis!.objects.length === 0 && (
                <p className="panel-help">
                  Turn on a tracking shortcut or add a measurement to see readings.
                </p>
              )}
          </section>
          <section className="panel-card" aria-label="Photos">
            <div className="panel-heading">
              <h3>Photos</h3>
              <div className="segmented" role="group" aria-label="Gallery filter">
                {(
                  [
                    ['all', 'All'],
                    ['photos', 'Photos'],
                    ['videos', 'Videos'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    aria-pressed={galleryFilter === value}
                    onClick={() => {
                      setGalleryFilter(value);
                      setGalleryOpen(true);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="action-row" role="group" aria-label="Tools">
              <button
                disabled={
                  !photoLibrary ||
                  !hasFrame ||
                  !!failure ||
                  savingPhoto ||
                  imageView ||
                  displayMode !== 'live'
                }
                title={
                  displayMode === 'live'
                    ? undefined
                    : 'A photo keeps temperatures; choose Temperature under Show to capture one.'
                }
                onClick={() => void capturePhoto()}
              >
                <Icon name="photo" />
                {savingPhoto ? 'Saving photo…' : 'Capture photo'}
              </button>
              <label className="file-button">
                <input
                  type="file"
                  accept=".png,.irvis"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void openPhoto(file);
                    e.target.value = '';
                  }}
                />
                <Icon name="open" />
                Open thermal photo
              </label>
              <button
                disabled={!photoLibrary}
                aria-expanded={galleryOpen}
                onClick={() => setGalleryOpen((value) => !value)}
              >
                <Icon name="gallery" />
                Gallery
              </button>
            </div>
            {photoName && (
              <p className="panel-help">
                {photoName} · New measurements use stored temperatures. Captured overlays are not
                editable objects.
              </p>
            )}
            {!photoLibrary && (
              <p className="panel-help">Photo storage is unavailable in this host.</p>
            )}
            {photoStatus && (
              <p className="panel-help" role="status">
                {photoStatus}
              </p>
            )}
            {galleryOpen && galleryFilter !== 'videos' && photoLibrary && (
              <PhotoGallery
                library={photoLibrary}
                saveAs={files.saveAs}
                revision={galleryRevision}
                onOpen={(photo) =>
                  void openPhoto({
                    name: photo.name,
                    arrayBuffer: () => Promise.resolve(photo.bytes.slice().buffer),
                  })
                }
              />
            )}
          </section>
          <RecordingControls
            {...(openRecording ? { openRecording } : {})}
            showFiles={galleryFilter !== 'photos'}
            {...(recordingStorage ? { storage: recordingStorage } : {})}
            saveAs={files.saveAs}
            profile={profile}
            live={!!session && hasFrame && !imageView}
            failure={failure}
            frame={() => rendererRef.current?.recordingFrame() ?? null}
            onExport={async (file, factor, smooth, recorded) => {
              const canvas = document.createElement('canvas');
              const exported = document.createElement('canvas');
              const renderer = new FrameRenderer(
                canvas,
                document.createElement('canvas'),
                document.createElement('output'),
                document.createElement('p'),
                document.createElement('output'),
              );
              const sidecar = (await recordingStorage?.list())?.find((item) =>
                ['.audio-v2.pcm', '.audio-v1.webm'].some(
                  (suffix) => item.name === file.name.replace(/\.irvis$/, suffix),
                ),
              );
              const audio = sidecar
                ? new Blob(
                    [(await sidecar.source.read(0, await sidecar.source.size())).slice().buffer],
                    {
                      type: sidecar.name.endsWith('.pcm')
                        ? 'application/x-irvis-audio'
                        : 'audio/webm',
                    },
                  )
                : undefined;
              const bytes = await exportMp4(
                file.source,
                exported,
                (frame, view) => {
                  const config = recorded
                    ? recordedView(view, current.current)
                    : structuredClone(current.current);
                  renderer.draw(
                    { kind: 'thermal', frame },
                    profile,
                    profile.videoModes.find((m) => m.layout)!,
                    config,
                  );
                  exported.width = canvas.width * factor;
                  exported.height = canvas.height * factor;
                  const context = exported.getContext('2d')!;
                  context.imageSmoothingEnabled = smooth;
                  context.drawImage(canvas, 0, 0, exported.width, exported.height);
                },
                audio,
              );
              // Only on request, and not kept by the app: the user chooses where it goes.
              await files.saveAs(file.name.replace(/\.irvis$/, '.mp4'), memoryByteSource(bytes));
            }}
            onPlayback={async (player) => {
              await stop();
              playbackRef.current?.close();
              playbackRef.current = player;
              photoGeneration.current++;
              setPhotoName('Recording');
              setError('');
              playbackCorrectionOverride.current = false;
              const correction = photoCorrection(player.reader.header.viewState);
              let recordedCorrection = JSON.stringify(correction);
              setAnalysisRevision((value) => value + 1);
              player.recordedViewState.subscribe((view) => {
                if (playbackRef.current !== player || playbackCorrectionOverride.current) return;
                const correction = photoCorrection(view);
                const signature = JSON.stringify(correction);
                if (signature === recordedCorrection) return;
                recordedCorrection = signature;
                setSettings((s) => ({ ...s, analysis: { ...s.analysis!, correction } }));
              });
              setSettings((s) => ({
                ...s,
                rotation: 0,
                mirrorX: false,
                mirrorY: false,
                analysis: { ...s.analysis!, correction, objects: [], selected: null, alarm: false },
              }));
              player.frames.subscribe((frame) => {
                if (playbackRef.current !== player) return;
                latest.current = {
                  frame: { kind: 'thermal', frame },
                  mode: profile.videoModes.find((m) => m.layout)!,
                  generation: generation.current,
                  captureMetadata: {
                    profile: player.reader.header.profile,
                    fps: player.reader.header.fps,
                    path: player.reader.header.path,
                  },
                };
                setHasFrame(true);
              });
            }}
          />
        </div>
        <aside className="settings-panel" aria-label="View settings">
          {imageView && (
            <section className="settings-section">
              <h3>Image only</h3>
              <p className="setting-help">
                This video mode carries no temperature data, so measurements, palettes, temperature
                ranges, photos and recordings are unavailable. Choose a mode without “image only” in
                Video mode to see temperatures.
              </p>
            </section>
          )}
          {!imageView && (
            <AnalysisControls
              key={analysisRevision}
              value={settings.analysis!}
              newId={newObjectId}
              onChange={(analysis) => {
                if (playbackRef.current && analysis.correction !== settings.analysis!.correction)
                  playbackCorrectionOverride.current = true;
                if (
                  analysis.alarm &&
                  !settings.analysis!.alarm &&
                  typeof AudioContext !== 'undefined'
                ) {
                  audio.current ??= new AudioContext();
                  void audio.current.resume().catch(() => {});
                }
                if (
                  analysis.alarm !== settings.analysis!.alarm ||
                  analysis.threshold !== settings.analysis!.threshold
                )
                  setTriggered(false);
                update({ analysis });
              }}
            />
          )}

          {!imageView && (
            <>
              <section className="settings-section">
                <div className="section-heading">
                  <h3>Palette</h3>
                  <span>{PALETTES.find((p) => p.id === settings.palette)?.name}</span>
                </div>
                <div className="palette-grid" role="group" aria-label="Palette">
                  {PALETTES.map((p) => (
                    <button
                      className="palette-choice"
                      key={p.id}
                      aria-pressed={settings.palette === p.id}
                      onClick={() => update({ palette: p.id })}
                    >
                      <span
                        className="palette-swatch"
                        style={{
                          background: `linear-gradient(90deg, ${p.stops.map((s) => `rgb(${s.color.join(' ')}) ${(s.index / 255) * 100}%`).join(', ')})`,
                        }}
                      />
                      <span>{p.name}</span>
                    </button>
                  ))}
                </div>
              </section>
              <section className="settings-section">
                <div className="section-heading">
                  <h3>Temperature range</h3>
                  <span>°C</span>
                </div>
                <div className="segmented full-width" role="group" aria-label="Range mode">
                  {['auto', 'manual'].map((value) => (
                    <button
                      key={value}
                      aria-pressed={rangeMode === value}
                      onClick={() => {
                        setRangeMode(value);
                        if (value === 'auto') update({ range: null });
                        else if (!invalid) update({ range });
                      }}
                    >
                      {value === 'auto' ? 'Automatic' : 'Manual'}
                    </button>
                  ))}
                </div>
                {rangeMode === 'manual' ? (
                  <div className="manual-range">
                    <label>
                      Lower bound (°C)
                      <input
                        type="number"
                        value={lower}
                        onChange={(e) => setLower(e.target.value)}
                      />
                    </label>
                    <label>
                      Upper bound (°C)
                      <input
                        type="number"
                        value={upper}
                        onChange={(e) => setUpper(e.target.value)}
                      />
                    </label>
                    <button
                      className="apply-button"
                      disabled={invalid}
                      onClick={() => update({ range })}
                    >
                      Apply bounds
                    </button>
                    {invalid && (
                      <p role="alert">
                        Lower bound must be below upper bound; both must be finite.
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="setting-help">Colours follow the scene’s temperature range.</p>
                )}
                <label className="switch-label">
                  <input
                    type="checkbox"
                    checked={settings.locked}
                    onChange={(e) => update({ locked: e.target.checked })}
                  />
                  <span>Lock scale</span>
                </label>
              </section>
            </>
          )}
          <section className="settings-section">
            <div className="section-heading">
              <h3>Orientation</h3>
              <Icon name="rotate" />
            </div>
            <div className="segmented full-width" role="group" aria-label="Rotation">
              {[0, 90, 180, 270].map((r) => (
                <button
                  key={r}
                  disabled={orientationLock}
                  aria-pressed={settings.rotation === r}
                  onClick={() => update({ rotation: r })}
                >
                  {r}°
                </button>
              ))}
            </div>
            <div className="orientation-toggles">
              {(['mirrorX', 'mirrorY'] as const).map((key, i) => (
                <label className="switch-label" key={key}>
                  <input
                    type="checkbox"
                    checked={settings[key]}
                    onChange={(e) => update({ [key]: e.target.checked })}
                  />
                  <span>{['Mirror horizontally', 'Mirror vertically'][i]}</span>
                </label>
              ))}
              <label className="switch-label">
                <input
                  type="checkbox"
                  checked={orientationLock}
                  onChange={(e) => setOrientationLock(e.target.checked)}
                />
                <span>Lock orientation</span>
              </label>
            </div>
          </section>
          {backend.id === 'browser' && !imageView && (
            <section className="settings-section camera-state">
              <h3>Camera state</h3>
              <p className="setting-help">
                {confirmed
                  ? 'Camera mode declared by user.'
                  : 'camera mode unknown, readings assume high gain'}
              </p>
              <p className="setting-help">
                Factory settings are assumed. This does not send a command to the camera.
              </p>
              <label>
                Declared gain
                <select
                  aria-label="Declared gain"
                  value={settings.gain}
                  onChange={(e) => {
                    update({ gain: e.target.value });
                    setConfirmed(true);
                  }}
                >
                  {gainOptions.map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </select>
              </label>
              <button className="apply-button" onClick={() => setConfirmed(true)}>
                Confirm camera mode and factory settings
              </button>
            </section>
          )}
          {controls && (
            <CameraControls
              key={backend.id + profile.id + commandSession}
              profile={profile}
              browser={backend.id === 'browser'}
              cameraState={cameraState}
              frames={session?.frames}
              mode={session?.mode}
              resetHostCorrection={() => {
                setSettings((s) => ({ ...s, analysis: { ...s.analysis!, correction: null } }));
                setAnalysisRevision((value) => value + 1);
              }}
              command={
                session && backend.capabilities.deviceControl
                  ? (command ?? session.command)
                  : undefined
              }
            />
          )}
        </aside>
      </div>
    </section>
  );
}
