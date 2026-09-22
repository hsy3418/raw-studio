import type { Adjustments, DetailRegion, DetailRequest, Preview } from './types';

export type PaneIndex = 0 | 1;
type Identity = { id: string; generation: string; before: boolean; adjustments: Adjustments };
export type ComparisonRequest = Identity & ({ kind: 'preview' } | {
  kind: 'detail'; x: number; y: number; width: number; height: number;
  outputWidth: number; outputHeight: number; sourceWidth: number; sourceHeight: number;
  viewportWidth: number; viewportHeight: number; zoom: number;
});
export interface ComparisonPaneState {
  requestKey: string | null; preview: Preview | null; region: DetailRegion | null;
  loading: boolean; error: string | null;
}
interface Fetchers {
  preview: (id: string, adjustments: Adjustments, signal?: AbortSignal) => Promise<Preview>;
  detail: (id: string, request: DetailRequest, signal?: AbortSignal) => Promise<DetailRegion>;
}
type Work = { request: ComparisonRequest; key: string; revision: number; readyAt: number; attempts: number };
const empty = (): ComparisonPaneState => ({ requestKey: null, preview: null, region: null, loading: false, error: null });
export const comparisonRequestKey = (request: ComparisonRequest) => JSON.stringify(request);
export const COMPARISON_DEBOUNCE = 180;
const identityKey = ({ id, generation, before, adjustments, kind }: ComparisonRequest) => JSON.stringify({ id, generation, before, adjustments, kind });

/** One physical fetch slot for BOTH preview and detail. Aborts do not release it
 * until the promise settles: native work may outlive a browser cancellation. */
export class ComparisonController {
  private state: readonly [ComparisonPaneState, ComparisonPaneState] = [empty(), empty()];
  private pending: [Work | null, Work | null] = [null, null];
  private last: [Work | null, Work | null] = [null, null];
  private revision = [0, 0];
  private active: { pane: PaneIndex; abort: AbortController } | null = null;
  private next: PaneIndex = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private listeners = new Set<() => void>();
  constructor(private readonly fetchers: Fetchers) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private emit(pane: PaneIndex, patch: Partial<ComparisonPaneState>) {
    const state: [ComparisonPaneState, ComparisonPaneState] = [...this.state];
    state[pane] = { ...state[pane], ...patch }; this.state = state;
    this.listeners.forEach(listener => listener());
  }
  request(pane: PaneIndex, request: ComparisonRequest) {
    const key = comparisonRequestKey(request);
    if (this.state[pane].requestKey === key) return;
    if (this.active?.pane === pane && this.last[pane] && identityKey(this.last[pane]!.request) !== identityKey(request)) this.active.abort.abort();
    const work = { request: structuredClone(request), key, revision: ++this.revision[pane], readyAt: Date.now() + COMPARISON_DEBOUNCE, attempts: 0 };
    this.pending[pane] = this.last[pane] = work;
    this.emit(pane, { ...empty(), requestKey: key, loading: true });
    this.schedule();
  }
  /** Browser decode failures are revision-scoped, just like network failures. */
  rejectImage(pane: PaneIndex, key: string, message: string) {
    if (this.state[pane].requestKey !== key) return;
    this.emit(pane, { preview: null, region: null, loading: false, error: message });
  }
  retry(pane: PaneIndex) {
    const previous = this.last[pane];
    if (!previous || !this.state[pane].error) return;
    const work = { ...previous, revision: ++this.revision[pane], attempts: 0, readyAt: Date.now() };
    this.pending[pane] = this.last[pane] = work;
    this.emit(pane, { error: null, loading: true }); this.schedule();
  }
  cancel() {
    clearTimeout(this.timer);
    this.active?.abort.abort();
    this.pending = [null, null]; this.last = [null, null];
    for (const pane of [0, 1] as const) { this.revision[pane]++; this.emit(pane, empty()); }
  }
  private schedule() {
    clearTimeout(this.timer);
    if (this.active) return;
    const deadlines = this.pending.flatMap(work => work ? [work.readyAt] : []);
    if (deadlines.length) this.timer = setTimeout(() => { void this.run(); }, Math.max(0, Math.min(...deadlines) - Date.now()));
  }
  private async run() {
    if (this.active) return;
    const pane = ([this.next, (1 - this.next) as PaneIndex]).find(p => this.pending[p] && this.pending[p]!.readyAt <= Date.now());
    if (pane === undefined) { this.schedule(); return; }
    const work = this.pending[pane]!; this.pending[pane] = null;
    this.next = (1 - pane) as PaneIndex;
    const abort = new AbortController(); this.active = { pane, abort };
    try {
      const request = work.request;
      const result = request.kind === 'preview'
        ? await this.fetchers.preview(request.id, request.adjustments, abort.signal)
        : await this.fetchers.detail(request.id, { adjustments: request.adjustments, before: request.before,
          x: request.x, y: request.y, width: request.width, height: request.height }, abort.signal);
      if (work.revision !== this.revision[pane] || abort.signal.aborted) return;
      if (request.kind === 'detail') {
        const region = result as DetailRegion | null;
        const expected = { x: request.x, y: request.y, width: request.width, height: request.height,
          output_width: request.outputWidth, output_height: request.outputHeight,
          source_width: request.sourceWidth, source_height: request.sourceHeight };
        if (!region || typeof region.image !== 'string' || !/^data:image\/png;base64,.+/.test(region.image)
          || region.representation !== (request.before ? 'before' : 'edited')
          || !Object.entries(expected).every(([key, value]) => Number.isInteger(value) && region[key as keyof typeof expected] === value)
          || region.width < 1 || region.height < 1 || region.width > 1024 || region.height > 1024
          || region.x < 0 || region.y < 0 || region.x + region.width > region.output_width || region.y + region.height > region.output_height)
          throw new Error('Invalid full-resolution detail response. Please retry.');
        this.emit(pane, { region, loading: false });
      } else {
        const preview = result as Preview | null;
        if (!preview || typeof preview.image !== 'string' || !/^data:image\/(?:jpeg|png);base64,.+/.test(preview.image)
          || !Number.isInteger(preview.width) || preview.width < 1 || !Number.isInteger(preview.height) || preview.height < 1)
          throw new Error('Invalid reduced preview response. Please retry.');
        this.emit(pane, { preview, loading: false });
      }
    } catch (error) {
      if (work.revision !== this.revision[pane] || abort.signal.aborted) return;
      const busy = !!error && typeof error === 'object' && 'status' in error && error.status === 409;
      if (busy && work.attempts < 3) {
        this.pending[pane] = { ...work, attempts: work.attempts + 1, readyAt: Date.now() + 400 };
      } else this.emit(pane, { loading: false, error: error instanceof Error ? error.message : 'Image unavailable.' });
    } finally { this.active = null; this.schedule(); }
  }
}
