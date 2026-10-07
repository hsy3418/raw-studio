import { brushWeight } from './local-masks';
import type { BrushMask } from './types';

type Request = { id: number; mask: BrushMask; width: number; height: number };
// Worker-only display sampling. Yield between bounded chunks so cancellation
// can discard an obsolete generation without waiting for a full 640-edge field.
let job: { request: Request; width: number; height: number; pixels: Uint8ClampedArray; offset: number } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
self.onmessage = ({ data }: MessageEvent<Request | { cancel: number }>) => {
  if ('cancel' in data) {
    if (job?.request.id === data.cancel) { clearTimeout(timer); job = null; }
    self.postMessage({ id: data.cancel, cancelled: true });
    return;
  }
  clearTimeout(timer);
  const width = Math.max(1, Math.round(data.width / Math.max(data.width, data.height) * 640));
  const height = Math.max(1, Math.round(data.height / Math.max(data.width, data.height) * 640));
  job = { request: data, width, height, pixels: new Uint8ClampedArray(width * height * 4), offset: 0 };
  timer = setTimeout(pump, 0);
};
function pump() {
  const current = job; if (!current) return;
  const { request, width, height, pixels } = current;
  try {
    const end = Math.min(width * height, current.offset + 4096);
    for (let p = current.offset; p < end; p++) {
      const x = p % width, y = Math.floor(p / width), i = p * 4;
      pixels[i] = 255; pixels[i + 1] = 69; pixels[i + 2] = 120;
      pixels[i + 3] = Math.round(255 * .45 * brushWeight(request.mask, { x: (x + .5) / width, y: (y + .5) / height }, request.width, request.height));
    }
    current.offset = end;
    if (end < width * height) timer = setTimeout(pump, 0);
    else {
      job = null;
      self.postMessage({ id: request.id, width, height, pixels: pixels.buffer }, { transfer: [pixels.buffer] });
    }
  } catch {
    job = null; self.postMessage({ id: request.id, error: true });
  }
}
