import type { Adjustments, DetailRegion, DetailRequest } from './types';

export const DETAIL_DEBOUNCE = 180;
/** Bounded busy retries; after these the user gets an explicit Retry control. */
export const BUSY_RETRIES = 3;
const BUSY_DELAY = 400;

/** Identity of a detail representation: photo, Before/Edited and its edits. */
export interface DetailKey { id: string; before: boolean; adjustments: Adjustments }
export interface DetailRect { x: number; y: number; width: number; height: number }
export interface DetailState {
  requestKey: string | null; region: DetailRegion | null; loading: boolean; error: string | null; retryable: boolean;
}
type Fetcher = (id: string, body: DetailRequest, signal?: AbortSignal) => Promise<DetailRegion>;
const keyOf = (key: DetailKey) => `${key.id}|${key.before}|${JSON.stringify(key.adjustments)}`;

/**
 * Serialises detail region requests: at most one fetch in flight, coalescing
 * pan/edit/resize bursts into the latest rectangle.
 */
export class DetailController {
  private state: DetailState = { requestKey: null, region: null, loading: false, error: null, retryable: false };
  private timer?: ReturnType<typeof setTimeout>;
  private pending: { key: DetailKey; rect: DetailRect } | null = null;
  private readyAt = 0;
  private inFlight = false;
  private abort?: AbortController;
  private activeKey: string | null = null;
  private last: { key: DetailKey; rect: DetailRect } | null = null;
  private busyAttempts = 0;
  private epoch = 0;
  private listeners = new Set<() => void>();
  constructor(private readonly fetcher: Fetcher) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private emit(patch: Partial<DetailState>) { this.state = { ...this.state, ...patch }; this.listeners.forEach(listener => listener()); }

  request(key: DetailKey, rect: DetailRect) {
    const identity = keyOf(key);
    // Every desired rectangle is a revision, including pans within one photo.
    // Do not abort pan fetches: drain their slot before fetching the latest pan.
    this.epoch++;
    if (this.activeKey !== null && this.activeKey !== identity) {
      this.abort?.abort();
      this.abort = undefined;
    }
    this.emit({ requestKey: `${identity}|${rect.x},${rect.y},${rect.width},${rect.height}`, region: null, error: null, retryable: false, loading: true });
    this.activeKey = identity;
    this.busyAttempts = 0;
    this.pending = { key, rect };
    this.readyAt = Date.now() + DETAIL_DEBOUNCE;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.run(); }, DETAIL_DEBOUNCE);
  }

  /** Explicit user retry after bounded busy attempts were exhausted. */
  retry() {
    if (!this.last) return;
    this.busyAttempts = 0;
    this.pending = this.last;
    this.readyAt = Date.now();
    this.emit({ error: null, retryable: false });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.run(); }, 0);
  }

  /** Leaving inspection: abort, forget the queue and stop showing any region. */
  cancel() {
    this.epoch++;
    clearTimeout(this.timer);
    this.abort?.abort();
    this.abort = undefined;
    this.pending = null;
    this.last = null;
    this.activeKey = null;
    this.busyAttempts = 0;
    this.emit({ requestKey: null, region: null, loading: false, error: null, retryable: false });
  }

  private async run() {
    if (this.inFlight || !this.pending) return;
    const { key, rect } = this.pending;
    this.last = this.pending;
    this.pending = null;
    this.inFlight = true;
    const epoch = ++this.epoch;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.emit({ loading: true, error: null, retryable: false });
    try {
      const region = await this.fetcher(key.id, { adjustments: key.adjustments, before: key.before, ...rect }, signal);
      if (epoch === this.epoch) { this.busyAttempts = 0; this.emit({ region, loading: false }); }
    } catch (error) {
      if (signal.aborted || epoch !== this.epoch) return;
      const message = error instanceof Error ? error.message : 'Detail unavailable.';
      const busy = !!error && typeof error === 'object' && 'status' in error && (error as { status?: number }).status === 409;
      if (busy && this.busyAttempts < BUSY_RETRIES) {
        this.busyAttempts++;
        this.pending ??= { key, rect };
        this.readyAt = Date.now() + BUSY_DELAY;
        return;
      }
      this.emit({ loading: false, error: message, retryable: true });
    } finally {
      this.inFlight = false;
      // Draining the fetch slot must not shorten the latest pan/edit deadline.
      // If its timer already fired while occupied, only the remaining wait is zero.
      if (this.pending) { clearTimeout(this.timer); this.timer = setTimeout(() => { void this.run(); }, Math.max(0, this.readyAt - Date.now())); }
    }
  }
}
