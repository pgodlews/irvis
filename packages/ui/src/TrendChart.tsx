import { useEffect, useRef, useState } from 'react';
import type { TemperatureUnit } from '@irvis/core';
import { drawTrend, TREND_SECONDS, type ReadingHistory } from './trend.ts';

/**
 * The readings of the last minute as lines, redrawn at most once per animation
 * frame as frames arrive; hidden until a reading has two frames.
 */
export function TrendChart({ history, unit }: { history: ReadingHistory; unit: TemperatureUnit }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(history.drawable());
  useEffect(() => {
    let request = 0;
    let shown = history.drawable();
    const paint = () => {
      request = 0;
      const drawable = history.drawable();
      if (drawable !== shown) {
        shown = drawable;
        setVisible(drawable);
      }
      const element = canvas.current;
      const context = element?.getContext('2d');
      if (!element || !context || !drawable) return;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.round(element.clientWidth * ratio));
      const height = Math.max(1, Math.round(element.clientHeight * ratio));
      if (element.width !== width) element.width = width;
      if (element.height !== height) element.height = height;
      drawTrend(context, history, unit, ratio);
    };
    const schedule = () => {
      if (!request) request = requestAnimationFrame(paint);
    };
    history.onChange = schedule;
    schedule();
    return () => {
      history.onChange = undefined;
      if (request) cancelAnimationFrame(request);
    };
  }, [history, unit, visible]);
  return (
    <canvas
      ref={canvas}
      className="trend-chart"
      hidden={!visible}
      role="img"
      aria-label={`Readings of the last ${String(TREND_SECONDS)} seconds`}
    />
  );
}
