import { afterEach, describe, expect, it, vi } from 'vitest';
import { canRecordCanvas, startCanvasRecording } from '../src/index.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('canvas recording', () => {
  it('needs WebCodecs and says so before it opens anything', async () => {
    vi.stubGlobal('VideoEncoder', undefined);
    expect(canRecordCanvas()).toBe(false);
    await expect(startCanvasRecording({} as HTMLCanvasElement)).rejects.toThrow(
      'Recording a video requires WebCodecs VideoEncoder.',
    );
    vi.stubGlobal('VideoEncoder', class {});
    expect(canRecordCanvas()).toBe(true);
  });
});
