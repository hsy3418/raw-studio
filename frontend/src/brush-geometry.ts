import type { Point } from './types';

/** Finite previous-valid-endpoint construction. See docs/BRUSH-MASKS.md and
 * fixtures/brush-geometry/CONTRACT.md for the two-way received-polyline proof.
 * Never apply this to already persisted strokes. Rendering is unchanged. */
export const QUANTUM = 1_000_000;
const bitsView = new DataView(new ArrayBuffer(8));
export function quantizeCoordinate(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError('outside source');
  if (value === 0) return 0;
  bitsView.setFloat64(0, value, false);
  const bits = bitsView.getBigUint64(0, false);
  const exponent = Number((bits >> 52n) & 2047n);
  const mantissa = (bits & ((1n << 52n) - 1n)) | (exponent ? (1n << 52n) : 0n);
  const power = exponent ? exponent - 1023 - 52 : -1074;
  const numerator = mantissa * 1000000n;
  if (power >= 0) return Number(numerator << BigInt(power));
  const denominator = 1n << BigInt(-power);
  return Number((2n * numerator + denominator) / (2n * denominator));
}
function decimalRatio(value: number): [bigint, bigint] {
  const [coefficient, exp = '0'] = value.toString().split('e');
  const [whole, frac = ''] = coefficient.split('.');
  let n = BigInt(whole + frac), d = 1n;
  const power = Number(exp) - frac.length;
  if (power >= 0) n *= 10n ** BigInt(power);
  else d = 10n ** BigInt(-power);
  return [n, d];
}
interface Options {
  width: number; height: number; radius?: number; maxPending?: number;
  committedVertices?: number; committedStrokes?: number; operation?: 'add' | 'erase';
}
interface Vertex extends Point { mx: bigint; my: bigint; index: number }
export class StrokeSimplifier {
  readonly width: number; readonly height: number; readonly radius: number;
  readonly operation: 'add' | 'erase'; readonly maxPending: number; readonly capacity: number;
  readonly epsilonPx: number; readonly quantizationBoundPx: number;
  private readonly en2: bigint; private readonly ed2: bigint;
  private output: Vertex[] = []; private pending: Vertex[] = []; private last: Vertex | null = null;
  rejected: boolean; reason: string | null; private done = false;
  readonly stats = { received: 0, duplicates: 0, candidateTests: 0, distanceTests: 0,
    maxTestsPerSample: 0, maxPending: 0, maxOutput: 0, maxLivePointRecords: 0,
    forcedEmits: 0, violationEmits: 0, rejectedAt: null as number | null };
  constructor({ width, height, radius = .025, maxPending = 128,
    committedVertices = 0, committedStrokes = 0, operation = 'add' }: Options) {
    if (![width, height].every(n => Number.isInteger(n) && n >= 1 && n <= 100000)) throw new RangeError('source dimensions');
    if (!Number.isFinite(radius) || radius < .001 || radius > .1) throw new RangeError('radius');
    // 64 is retained only for the independent comparison fixtures; UI uses 128.
    if (![64, 128].includes(maxPending)) throw new RangeError('pending bound');
    if (!Number.isInteger(committedVertices) || committedVertices < 0 || committedVertices > 64 ||
      !Number.isInteger(committedStrokes) || committedStrokes < 0 || committedStrokes > 32) throw new RangeError('committed budget');
    if (!['add', 'erase'].includes(operation)) throw new RangeError('operation');
    this.width = width; this.height = height; this.radius = radius;
    this.operation = operation; this.maxPending = maxPending; this.capacity = 64 - committedVertices;
    const [rn, rd] = decimalRatio(radius);
    const en = rn * BigInt(Math.max(width, height)) * 1000000n, ed = rd * 50n;
    this.en2 = en * en; this.ed2 = ed * ed;
    this.epsilonPx = radius * Math.max(width, height) / 50;
    this.quantizationBoundPx = Math.hypot(width, height) / 2000000;
    this.rejected = committedStrokes >= 32 || this.capacity === 0;
    this.reason = this.rejected ? 'no remaining aggregate capacity' : null;
    if (this.rejected) this.stats.rejectedAt = 0;
  }
  private reject(reason: string) {
    this.rejected = true; this.reason = reason;
    this.stats.rejectedAt ??= this.stats.received;
    this.output = []; this.pending = []; this.last = null;
  }
  private within(p: Vertex, a: Vertex, b: Vertex) {
    const dx = b.mx - a.mx, dy = b.my - a.my, px = p.mx - a.mx, py = p.my - a.my;
    const len2 = dx * dx + dy * dy, dot = px * dx + py * dy;
    let numerator: bigint, denominator = 1n;
    if (dot <= 0n || len2 === 0n) numerator = px * px + py * py;
    else if (dot >= len2) {
      const ex = p.mx - b.mx, ey = p.my - b.my;
      numerator = ex * ex + ey * ey;
    } else {
      const cross = px * dy - py * dx;
      numerator = cross * cross; denominator = len2;
    }
    return numerator * this.ed2 <= this.en2 * denominator;
  }
  private provisionalCount() { return this.rejected ? 0 : this.output.length + (this.pending.length ? 1 : 0); }
  display() {
    return { status: this.rejected ? 'rejected whole stroke' : 'draft',
      candidateVerticesIfReleasedNow: this.provisionalCount(),
      remainingAfterReleaseNow: this.capacity - this.provisionalCount(),
      pendingRawPoints: this.pending.length, capacity: this.capacity };
  }
  /** Bounded geometry for display if released now, without finishing the sampler. */
  snapshot(): Point[] {
    const points = this.output.map(({ x, y }) => ({ x, y }));
    const end = this.pending.at(-1);
    if (end) points.push({ x: end.x, y: end.y });
    return points;
  }
  push(point: Point) {
    if (this.done) throw new Error('finished stroke');
    this.stats.received++;
    let x: number, y: number;
    try { x = quantizeCoordinate(point.x); y = quantizeCoordinate(point.y); }
    catch { this.reject('outside source or nonfinite'); return; }
    // Terminal rejection still consumes every sample, without caching geometry.
    if (this.rejected) return;
    const p: Vertex = { x, y, mx: BigInt(x) * BigInt(this.width), my: BigInt(y) * BigInt(this.height), index: this.stats.received - 1 };
    if (this.last?.x === p.x && this.last.y === p.y) { this.stats.duplicates++; return; }
    this.last = p;
    if (!this.output.length) this.output.push(p);
    else {
      const anchor = this.output[this.output.length - 1];
      let valid = true;
      this.stats.candidateTests++;
      this.stats.distanceTests += this.pending.length;
      this.stats.maxTestsPerSample = Math.max(this.stats.maxTestsPerSample, this.pending.length);
      // No early exit: ALL pending vertices against the FINITE closed chord.
      for (const q of this.pending) if (!this.within(q, anchor, p)) valid = false;
      if (!valid) {
        this.output.push(this.pending[this.pending.length - 1]); this.pending = [];
        this.stats.violationEmits++;
      }
      this.pending.push(p);
      this.stats.maxPending = Math.max(this.stats.maxPending, this.pending.length);
      this.stats.maxLivePointRecords = Math.max(this.stats.maxLivePointRecords, this.output.length + this.pending.length);
      if (this.provisionalCount() > this.capacity) { this.reject('64-vertex aggregate capacity'); return; }
      if (this.pending.length === this.maxPending) {
        this.output.push(p); this.pending = []; this.stats.forcedEmits++;
      }
    }
    this.stats.maxOutput = Math.max(this.stats.maxOutput, this.output.length);
    this.stats.maxLivePointRecords = Math.max(this.stats.maxLivePointRecords, this.output.length + this.pending.length);
  }
  pushBatch(points: Iterable<Point>) { for (const p of points) this.push(p); }
  finish(release?: Point) {
    if (this.done) throw new Error('finished stroke');
    if (release !== undefined) this.push(release);
    if (!this.rejected && this.pending.length) { this.output.push(this.pending[this.pending.length - 1]); this.pending = []; }
    this.done = true;
    if (!this.rejected && !this.output.length) this.reject('empty stroke');
    this.stats.maxOutput = Math.max(this.stats.maxOutput, this.output.length);
    return { accepted: !this.rejected, reason: this.reason, operation: this.operation, radius: this.radius,
      points: this.snapshot(), retainedSampleIndices: this.output.map(p => p.index),
      epsilonPx: this.epsilonPx, quantizationBoundPx: this.quantizationBoundPx, stats: { ...this.stats } };
  }
}
export function simplify(points: Iterable<Point>, options: Options) {
  const s = new StrokeSimplifier(options); s.pushBatch(points); return s.finish();
}
