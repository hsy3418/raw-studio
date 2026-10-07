import { useLayoutEffect, useRef } from 'react';
import type { BrushMask } from './types';

/** Display-only worker. One in-flight job + one replaceable latest snapshot.
 * Cancellation is acknowledged before the latest job is admitted. No raster
 * or simplified geometry is ever fed back into editing, persistence or export.
 */
export function BrushOverlay({ mask, width, height, onError }: {
  mask: BrushMask; width: number; height: number; onError: (message: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const submit = useRef((_mask: BrushMask) => {});
  const report = useRef(onError); report.current = onError;
  useLayoutEffect(() => {
    const node = canvas.current!;
    const w = Math.max(1, Math.round(width / Math.max(width, height) * 640));
    const h = Math.max(1, Math.round(height / Math.max(width, height) * 640));
    node.width = w; node.height = h;
    let worker: Worker | undefined;
    let disposed = false, sequence = 0, active = 0, cancelling = false;
    let pending: BrushMask | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctx = node.getContext('2d');
    const clear = () => ctx?.clearRect(0, 0, w, h);
    function fail() {
      if (disposed) return;
      disposed = true; pending = null; clearTimeout(timer); worker?.terminate(); clear();
      report.current('Overlay unavailable. Toggle Show mask overlay off and on to retry. Painting and export are unaffected.');
    }
    function drain() {
      if (disposed || active || !pending) return;
      const mask = pending; pending = null; active = ++sequence; cancelling = false;
      timer = setTimeout(fail, 10000);
      try { worker!.postMessage({ id: active, mask, width, height }); } catch { fail(); }
    }
    try {
      if (!ctx) throw new Error('Canvas unavailable');
      worker = new Worker(new URL('./brush-overlay.worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = fail; worker.onmessageerror = fail;
      worker.onmessage = ({ data }) => {
        if (disposed || data.id !== active) return;
        clearTimeout(timer);
        if (data.error) { fail(); return; }
        if (!cancelling && !data.cancelled) {
          try {
            if (data.width !== w || data.height !== h || !(data.pixels instanceof ArrayBuffer) || data.pixels.byteLength !== w * h * 4) throw new Error('Invalid overlay');
            ctx.putImageData(new ImageData(new Uint8ClampedArray(data.pixels), w, h), 0, 0);
          } catch { fail(); return; }
        }
        active = 0; drain();
      };
      submit.current = mask => {
        if (disposed) return;
        clear(); // Never leave a cancelled draft visible while a replacement runs.
        pending = mask;
        if (active && !cancelling) {
          cancelling = true;
          try { worker!.postMessage({ cancel: active }); } catch { fail(); }
        }
        drain();
      };
    } catch { fail(); }
    return () => { disposed = true; pending = null; submit.current = () => {}; clearTimeout(timer); worker?.terminate(); clear(); };
  }, [width, height]);
  useLayoutEffect(() => { submit.current(mask); }, [mask, width, height]);
  return <foreignObject width={width} height={height} pointerEvents="none"><canvas ref={canvas} data-testid="brush-overlay" style={{ width: '100%', height: '100%', display: 'block' }} /></foreignObject>;
}
