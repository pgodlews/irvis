import { BufferTarget, CanvasSource, Mp4OutputFormat, Output } from 'mediabunny';

/** Frames per second of a canvas recording. */
export const CANVAS_RECORDING_FPS = 30;

/**
 * Records what a canvas shows as an H.264 MP4: `capture()` after each drawing,
 * `stop()` for the file. The first capture fixes the size; the canvas must keep
 * it and have an even width and height.
 */
export interface CanvasRecorder {
  /**
   * Adds the canvas as it is now at `seconds` since the start, unless the
   * encoder is still busy with the previous frame or less than a frame's time
   * has passed; returns whether it was added.
   */
  capture(seconds: number): boolean;
  /** Finishes the file. */
  stop(): Promise<Uint8Array>;
  /** Drops the recording. */
  cancel(): Promise<void>;
}

export function canRecordCanvas(): boolean {
  return typeof VideoEncoder !== 'undefined';
}

export async function startCanvasRecording(canvas: HTMLCanvasElement): Promise<CanvasRecorder> {
  if (!canRecordCanvas()) throw new Error('Recording a video requires WebCodecs VideoEncoder.');
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  const video = new CanvasSource(canvas, { codec: 'avc', bitrate: 6_000_000 });
  output.addVideoTrack(video, { frameRate: CANVAS_RECORDING_FPS });
  await output.start();
  const frame = 1 / CANVAS_RECORDING_FPS;
  let busy: Promise<void> | null = null;
  let failure: Error | null = null;
  let last = -Infinity;
  return {
    capture(seconds) {
      if (busy || failure !== null || seconds - last < frame * 0.999) return false;
      // Frames sit on a 30 fps grid, so a dropped frame leaves a gap, not a drift.
      const timestamp = Math.round(seconds / frame) * frame;
      last = timestamp;
      busy = video
        .add(timestamp, frame)
        .catch((e: unknown) => {
          failure = e instanceof Error ? e : new Error('Encoding the video failed.', { cause: e });
        })
        .finally(() => {
          busy = null;
        });
      return true;
    },
    async stop() {
      await busy;
      if (failure !== null) {
        await output.cancel();
        throw failure;
      }
      video.close();
      await output.finalize();
      return new Uint8Array(output.target.buffer!);
    },
    async cancel() {
      await busy;
      await output.cancel();
    },
  };
}
