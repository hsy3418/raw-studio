import type { LocalMask, LocalMasks, Point, GradientMask, BrushMask, BrushStroke } from './types';

export const MAX_LOCAL_MASKS = 8;
export const BRUSH_CAPACITY_MESSAGE = "Stroke not added: this photo allows 64 brush geometry points and 32 strokes total. Use Undo or Delete mask to free capacity, or use a gradient for broad coverage.";
export function brushUsage(items: LocalMask[]) {
  const strokes = items.flatMap(item => item.kind === 'brush' ? item.strokes : []);
  return { strokes: strokes.length, points: strokes.reduce((sum, stroke) => sum + stroke.points.length, 0) };
}
const fail = (message: string): never => { throw new Error(message); };
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('Invalid local adjustment object.');
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || keys.some(key => !Object.hasOwn(result, key))) return fail('Unexpected local adjustment fields.');
  return result;
}
function number(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return fail(`Use a finite number from ${min} to ${max}.`);
  return value;
}
export function maskName(value: unknown): string {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cs}]/u.test(value)) return fail('Mask names cannot contain control characters or invalid Unicode.');
  const name = value.trim();
  if (!name || Array.from(name).length > 80) return fail('Use a mask name of 1–80 characters.');
  return name;
}
export function validEndpoints(start: Point, end: Point): boolean {
  return [start.x, start.y, end.x, end.y].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)
    && (end.x - start.x) ** 2 + (end.y - start.y) ** 2 >= 1e-6;
}
function validEllipse(start: Point, end: Point): boolean {
  return end.x - start.x >= .001 && end.y - start.y >= .001;
}
export function validateLocalMasks(value: unknown): LocalMasks {
  const group = object(value, ['version', 'items']);
  if (group.version !== 1 || !Array.isArray(group.items) || group.items.length > MAX_LOCAL_MASKS) return fail('Use version 1 and at most eight masks.');
  const ids = new Set<string>();
  const items = group.items.map(value => {
    const radial = !!value && typeof value === 'object' && (value as { kind?: unknown }).kind === 'radial';
    const brush = !!value && typeof value === 'object' && (value as { kind?: unknown }).kind === 'brush';
    const item = object(value, ['id', 'name', 'kind', 'enabled', 'inverted', 'exposure', ...(brush ? ['strokes'] : ['start', 'end']), ...(radial ? ['feather'] : [])]);
    if (typeof item.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(item.id) || ids.has(item.id.toLowerCase())) return fail('Each mask needs a unique UUID.');
    ids.add(item.id.toLowerCase());
    if ((!brush && !radial && item.kind !== 'linear') || typeof item.enabled !== 'boolean' || typeof item.inverted !== 'boolean') return fail('Invalid local mask flags.');
    const point = (value: unknown): Point => { const p = object(value, ['x', 'y']); return { x: number(p.x, 0, 1), y: number(p.y, 0, 1) }; };
    if (brush) {
      if (!Array.isArray(item.strokes) || item.strokes.length > 32) return fail('Use at most 32 brush strokes.');
      const strokes: BrushStroke[] = item.strokes.map(value => {
        const s = object(value, ['operation', 'radius', 'feather', 'points']);
        if (s.operation !== 'add' && s.operation !== 'erase') return fail('Invalid brush operation.');
        if (!Array.isArray(s.points) || !s.points.length || s.points.length > 64) return fail('Use 1–64 points per stroke.');
        const points = s.points.map(value => { const p = object(value, ['x', 'y']); const x = number(p.x, 0, 1000000), y = number(p.y, 0, 1000000); if (!Number.isInteger(x) || !Number.isInteger(y)) return fail('Brush points must be integer millionths.'); return { x, y }; });
        return { operation: s.operation, radius: number(s.radius, .001, .1), feather: number(s.feather, 0, 1), points };
      });
      return { id: item.id, name: maskName(item.name), kind: 'brush' as const, enabled: item.enabled, inverted: item.inverted, exposure: number(item.exposure, -4, 4), strokes };
    }
    const start = point(item.start), end = point(item.end);
    if (!validEndpoints(start, end) || (radial && !validEllipse(start, end))) return fail(radial ? 'Ellipse width and height must each be at least 0.1%.' : 'Gradient endpoints must be at least 0.1% apart.');
    const base = { id: item.id, name: maskName(item.name), enabled: item.enabled, inverted: item.inverted, start, end, exposure: number(item.exposure, -4, 4) };
    return radial ? { ...base, kind: 'radial' as const, feather: number(item.feather, 0, 1) } : { ...base, kind: 'linear' as const };
  });
  const usage = brushUsage(items);
  if (usage.strokes > 32 || usage.points > 64) return fail(BRUSH_CAPACITY_MESSAGE);
  return { version: 1, items };
}

export function brushWeight(mask: BrushMask, point: Point, width: number, height: number): number {
  const scale = Math.max(width, height), w = width / scale, h = height / scale;
  const x = point.x * w, y = point.y * h;
  let weight = 0;
  for (const stroke of mask.strokes) {
    let coverage = 0;
    for (let i = 0; i < Math.max(1, stroke.points.length - 1); i++) {
      const a = stroke.points[i], b = stroke.points[i + 1] ?? a;
      const ax = a.x / 1e6 * w, ay = a.y / 1e6 * h, dx = b.x / 1e6 * w - ax, dy = b.y / 1e6 * h - ay;
      const length = dx * dx + dy * dy, t = length ? clamp(((x - ax) * dx + (y - ay) * dy) / length) : 0;
      const distance = Math.hypot(x - ax - t * dx, y - ay - t * dy);
      // Do not multiply radius by feather: a valid subnormal can underflow.
      // Only the open transition band needs division; edges remain exact.
      const gap = (stroke.radius - distance) / stroke.radius;
      const segment = stroke.feather === 0 ? Number(distance <= stroke.radius)
        : gap <= 0 ? 0 : gap >= stroke.feather ? 1 : gap / stroke.feather;
      coverage = Math.max(coverage, segment);
    }
    weight = stroke.operation === 'erase' ? weight * (1 - coverage) : Math.max(weight, coverage);
  }
  return mask.inverted && mask.strokes.length ? 1 - weight : weight;
}

const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));
export type GradientHandle = 'start' | 'end' | 'translate';
export function moveLinearMask(mask: GradientMask, handle: GradientHandle, point: Point): GradientMask {
  const copy = { ...mask, start: { ...mask.start }, end: { ...mask.end } };
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return copy;
  if (handle === 'translate') {
    const dx = clamp(point.x, -Math.min(mask.start.x, mask.end.x), 1 - Math.max(mask.start.x, mask.end.x));
    const dy = clamp(point.y, -Math.min(mask.start.y, mask.end.y), 1 - Math.max(mask.start.y, mask.end.y));
    copy.start = { x: clamp(mask.start.x + dx), y: clamp(mask.start.y + dy) };
    copy.end = { x: clamp(mask.end.x + dx), y: clamp(mask.end.y + dy) };
  } else copy[handle] = { x: clamp(point.x), y: clamp(point.y) };
  return validEndpoints(copy.start, copy.end) && (copy.kind !== 'radial' || validEllipse(copy.start, copy.end)) ? copy : { ...mask, start: { ...mask.start }, end: { ...mask.end } };
}
export function linearMaskWeight(mask: LocalMask, point: Point, width: number, height: number): number {
  if (mask.kind === 'brush') return brushWeight(mask, point, width, height);
  if (mask.kind === 'radial') {
    const rx = (mask.end.x - mask.start.x) / 2, ry = (mask.end.y - mask.start.y) / 2;
    const radius = Math.hypot((point.x - mask.start.x - rx) / rx, (point.y - mask.start.y - ry) / ry);
    const weight = mask.feather === 0 ? Number(radius < 1) : clamp((1 - radius) / mask.feather);
    return mask.inverted ? 1 - weight : weight;
  }
  const scale = Math.max(width, height), w = width / scale, h = height / scale;
  const dx = (mask.end.x - mask.start.x) * w, dy = (mask.end.y - mask.start.y) * h;
  const t = clamp(((point.x - mask.start.x) * w * dx + (point.y - mask.start.y) * h * dy) / (dx * dx + dy * dy));
  return mask.inverted ? 1 - t : t;
}
export function localExposure(items: LocalMask[], point: Point, width: number, height: number): number {
  return clamp(items.reduce((sum, mask) => sum + (mask.enabled && mask.exposure !== 0 ? mask.exposure * linearMaskWeight(mask, point, width, height) : 0), 0), -8, 8);
}
/** SVG uses source-pixel user units, never objectBoundingBox's square metric. */
export function gradientGeometry(mask: GradientMask, width: number, height: number) {
  const start = { x: mask.start.x * width, y: mask.start.y * height }, end = { x: mask.end.x * width, y: mask.end.y * height };
  const dx = end.x - start.x, dy = end.y - start.y;
  const length = Math.hypot(dx, dy), extent = Math.hypot(width, height);
  const perpendicular = { x: -dy / length * extent, y: dx / length * extent };
  const boundaries = [start, end].map(p => [{ x: p.x - perpendicular.x, y: p.y - perpendicular.y }, { x: p.x + perpendicular.x, y: p.y + perpendicular.y }]);
  return { start, end, boundaries };
}

export function createRadialMask(items: LocalMask[]): LocalMask & { kind: 'radial' } {
  let n = 1;
  while (items.some(item => item.name === `Radial mask ${n}`)) n++;
  return { id: crypto.randomUUID(), name: `Radial mask ${n}`, kind: 'radial', enabled: true, inverted: false, start: { x: .25, y: .25 }, end: { x: .75, y: .75 }, exposure: 1, feather: .5 };
}

export function createLinearMask(items: LocalMask[]): GradientMask {
  let n = 1;
  while (items.some(item => item.name === `Linear mask ${n}`)) n++;
  return { id: crypto.randomUUID(), name: `Linear mask ${n}`, kind: 'linear', enabled: true, inverted: false, start: { x: .5, y: .65 }, end: { x: .5, y: .35 }, exposure: -1 };
}
