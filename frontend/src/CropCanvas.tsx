import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { resizeCrop, type CropHandle } from './frame';
import type { Crop, Frame } from './types';

interface Drag { pointerId: number; x: number; y: number; width: number; height: number; crop: Crop; draft: Crop; handle: CropHandle }
const corners = { nw: 'northwest', ne: 'northeast', sw: 'southwest', se: 'southeast' } as const;
export function CropCanvas({ frame, src, filename, ratio, constraint, guides, onChange }: {
  frame: Frame; src: string; filename: string; ratio: number; constraint?: number; guides: string; onChange: (frame: Frame) => void;
}) {
  const drag = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<Crop | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const frameKey = JSON.stringify(frame);
  useLayoutEffect(() => {
    const active = drag.current;
    drag.current = null;
    setDraft(null);
    if (active && canvas.current?.hasPointerCapture(active.pointerId)) canvas.current.releasePointerCapture(active.pointerId);
  }, [frameKey]);
  const crop = draft ?? frame.crop;
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current || !(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLElement>('[data-crop-handle]');
    if (!target) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    event.preventDefault(); target.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, width: rect.width, height: rect.height, crop: frame.crop, draft: frame.crop, handle: target.dataset.cropHandle as CropHandle };
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointerId !== event.pointerId) return;
    d.draft = resizeCrop(d.crop, d.handle, (event.clientX - d.x) / d.width, (event.clientY - d.y) / d.height, constraint);
    setDraft(d.draft);
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointerId !== event.pointerId) return;
    const finalCrop = resizeCrop(d.crop, d.handle, (event.clientX - d.x) / d.width, (event.clientY - d.y) / d.height, constraint);
    drag.current = null; setDraft(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    onChange({ ...frame, crop: finalCrop });
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null; setDraft(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function keyboard(event: KeyboardEvent<HTMLElement>, handle: CropHandle) {
    const step = event.shiftKey ? .001 : .01;
    const offsets: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const offset = offsets[event.key];
    if (!offset || drag.current) return;
    event.preventDefault(); event.stopPropagation();
    onChange({ ...frame, crop: resizeCrop(frame.crop, handle, ...offset, constraint) });
  }
  return <div ref={canvas} className="crop-canvas" role="group" aria-label="Crop canvas" style={{ aspectRatio: ratio, maxWidth: `${60 * ratio}dvh` }} onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel} onLostPointerCapture={cancel}>
    <img src={src} alt={`Uncropped frame preview of ${filename}`} draggable={false} />
    <div data-testid="crop-selection" data-crop-handle="move" data-guides={guides} role="group" aria-label="Move crop selection" tabIndex={0} className="crop-selection" onKeyDown={event => keyboard(event, 'move')} style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` }}>
      <span className="crop-guides" aria-hidden="true" />
      {Object.entries(corners).map(([corner, name]) => <button key={corner} type="button" tabIndex={0} data-crop-handle={corner} data-testid={`crop-handle-${corner}`} aria-label={`Resize crop ${name}`} className={`crop-handle crop-handle-${corner}`} onKeyDown={event => keyboard(event, corner as CropHandle)} />)}
    </div>
  </div>;
}
