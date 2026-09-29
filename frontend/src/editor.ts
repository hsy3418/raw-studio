import { trashApi } from './trash-api';
import { pendingRemovals, retainRemoval, finishRemoval } from './trash-tracking';
import { api, DuplicateImport, ImportCheckIncomplete } from './api';
import { exportApi, exportUUID, validExportSettings, validateExportJob, validateRequestCancellation } from './export-api';
import type { ExportJob, ExportTarget, ExportSettings, ExportRequest } from './export-types';
import { exportNames, exportDimensions } from './export-settings';
import { transferFromAdjustments, type EditTarget, type EditTransfer } from './edit-transfer';
import type { ComparisonItem } from './comparison-types';
import type { ReviewPatch } from './types';
import { validateHDR } from './hdr';
import { validateFocus } from './focus';
import { validateNoise } from './noise';
import { recordToken, defaults, identityFrame, type Frame, type Adjustments, type Health, type NoiseJob, type NoiseRequest, type FocusJob, type FocusRequest, type HDRJob, type HDRRequest, type ImageRecord, type Preview } from './types';

export interface ImportResult { addedIds: string[]; failed: { filename: string; message: string }[]; duplicates?: { file: File; image: ImageRecord }[]; checkIncomplete?: { file: File; message: string }[] }
export type ImportCopyChoice = NonNullable<ImportResult['duplicates']>[number] | NonNullable<ImportResult['checkIncomplete']>[number];
export interface RemovalResult { removed: string[]; failed: { id: string; filename: string; message: string }[]; warnings?: { id: string; filename: string; message: string }[] }
export interface FolderBatch {
  status: 'running' | 'completed' | 'cancelled'; folderId: string; paths: readonly string[];
  total: number; completed: number; addedIds: string[]; errors: { path: string; message: string }[];
  currentPath: string | null; cancelling: boolean;
}
export interface ReviewBatch {
  running: boolean; total: number; succeeded: { id: string; filename: string }[];
  failed: { id: string; filename: string; message: string }[];
}
export interface EditResult extends EditTarget { status: 'succeeded' | 'unchanged' | 'failed' | 'uncertain' | 'skipped'; message?: string }
export interface EditBatch { running: boolean; total: number; current: string | null; cancelling: boolean; results: EditResult[] }
export interface EditorState {
  exportCapturing: boolean; exportTargets: readonly ExportTarget[] | null; exportJob: ExportJob | null; exportBusy: boolean; exportError: string | null; exportCancelling: boolean;
  writeIssues: { id: string; filename: string; kind: 'conflict' | 'uncertain'; message: string }[]; recovering: boolean;
  editBatch: EditBatch | null;
  reviewBatch: ReviewBatch | null;
  folderBatch: FolderBatch | null; folderRevisions: Readonly<Record<string, number>>;
  noiseJob: NoiseJob | null; noiseBusy: boolean; noiseError: string | null; noiseCancelling: boolean;
  focusJob: FocusJob | null; focusBusy: boolean; focusError: string | null; focusCancelling: boolean;
  hdrJob: HDRJob | null; hdrBusy: boolean; hdrError: string | null; hdrCancelling: boolean;
  images: ImageRecord[]; selectedId: string | null; adjustments: Adjustments | null;
  previewFrame: Frame | null;
  preview: Preview | null; previewBusy: boolean; previewError: string | null; previewBefore: boolean; thumbnails: Record<string, string>; loading: boolean; health: Health | null;
  error: string | null; saveStatus: string; canUndo: boolean; canRedo: boolean; switching: boolean; before: boolean; importing: string | null; exporting: boolean; deleting: boolean;
}
interface WriteIssue { kind: 'conflict' | 'uncertain'; message: string; attempted: Adjustments }
type SaveOutcome = 'saved' | 'paused' | 'failed';
interface Session { token: string; saveFailed?: boolean; blocked?: WriteIssue; generation?: string; persisted: Adjustments; present: Adjustments; past: Adjustments[]; future: Adjustments[]; version: number; savedVersion: number; saving?: Promise<SaveOutcome> }
function sessionSaveStatus(session: Session, savedLabel = 'Saved locally') {
  return session.blocked ? 'Save failed' : session.version !== session.savedVersion ? 'Unsaved changes' : savedLabel;
}
function rememberNoise(id: string | null) {
  try { if (id) sessionStorage.setItem('raw-studio.noise-job', id); else sessionStorage.removeItem('raw-studio.noise-job'); }
  catch { /* Tracking still works if storage is unavailable. */ }
}
function rememberFocus(id: string | null) {
  try { if (id) sessionStorage.setItem('raw-studio.focus-job', id); else sessionStorage.removeItem('raw-studio.focus-job'); }
  catch { /* The current page can still track the job without storage. */ }
}
const HDR_STORAGE_KEY = 'raw-studio.hdr-job';
function rememberHDR(id: string | null) {
  try { if (id) sessionStorage.setItem(HDR_STORAGE_KEY, id); else sessionStorage.removeItem(HDR_STORAGE_KEY); }
  catch { /* Storage may be unavailable; the current page still tracks the job. */ }
}
function rememberedHDR() {
  try { return sessionStorage.getItem(HDR_STORAGE_KEY); } catch { return null; }
}
const EXPORT_STORAGE_KEY = 'raw-studio.export-job';
interface ExportTracking { requestId: string; jobId: string | null }
function rememberExport(tracking: ExportTracking | null) {
  try { if (tracking) sessionStorage.setItem(EXPORT_STORAGE_KEY, JSON.stringify(tracking)); else sessionStorage.removeItem(EXPORT_STORAGE_KEY); return true; }
  catch { return false; }
}
function rememberedExport(): ExportTracking | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(EXPORT_STORAGE_KEY) ?? 'null');
    if (v && exportUUID(v.requestId) && (v.jobId === null || exportUUID(v.jobId))) return { requestId: v.requestId, jobId: v.jobId };
  } catch { /* Discard invalid or unavailable storage. */ }
  return null;
}
function sameExportEdits(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  return Object.keys(left).length === Object.keys(right).length && Object.keys(left).every(key => Object.hasOwn(right, key) && sameExportEdits(left[key], right[key]));
}
const message = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';
export class Editor {
  private state: EditorState = { exportCapturing: false, exportTargets: null, exportJob: null, exportBusy: false, exportError: null, exportCancelling: false, writeIssues: [], recovering: false, editBatch: null, reviewBatch: null, folderBatch: null, folderRevisions: {}, noiseJob: null, noiseBusy: false, noiseError: null, noiseCancelling: false, focusJob: null, focusBusy: false, focusError: null, focusCancelling: false, hdrJob: null, hdrBusy: false, hdrError: null, hdrCancelling: false, images: [], selectedId: null, adjustments: null, preview: null, previewFrame: null, previewBusy: false, previewError: null, previewBefore: false, thumbnails: {}, loading: true, health: null, error: null, saveStatus: 'No image selected', canUndo: false, canRedo: false, switching: false, before: false, importing: null, exporting: false, deleting: false };
  // Protect overlapping responses, not future authoritative catalog reads.
  private requestSequence = 0;
  private reviews = new Map<string, { review: ImageRecord['review']; token: string; generation: string | undefined; sequence: number; pending: boolean }>();
  private disposed = false;
  private catalogRemoving = false;
  private exportEpoch = 0;
  private exportTimer?: ReturnType<typeof setTimeout>;
  private exportAbort?: AbortController;
  private exportPoll: Promise<void> | null = null;
  private exportTracking: ExportTracking | null = null;
  private exportRequest: ExportRequest | null = null;
  private exportExpected: { output_name: string; width: number; height: number }[] | null = null;
  private exportCaptureEpoch = 0;
  private exportFrozen: ExportTarget[] | null = null;
  private exportScopeCurrent: (() => boolean) | null = null;
  private exportResume: (() => void) | null = null;
  private noiseEpoch = 0;
  private noiseTimer?: ReturnType<typeof setTimeout>;
  private noiseAbort?: AbortController;
  private focusEpoch = 0;
  private focusTimer?: ReturnType<typeof setTimeout>;
  private focusAbort?: AbortController;
  private hdrEpoch = 0;
  private hdrTimer?: ReturnType<typeof setTimeout>;
  private hdrAbort?: AbortController;
  private sessions = new Map<string, Session>();
  private saveTimer?: ReturnType<typeof setTimeout>;
  private previewTimer?: ReturnType<typeof setTimeout>;
  private listEpoch = 0;
  private selectionIntentionallyCleared = false;
  private folderOpenEpoch: number | null = null;
  private folderActivationAbort?: AbortController;
  private previewEpoch = 0;
  private previewPauses = 0;
  private previewAbort?: AbortController;
  private listeners = new Set<() => void>();
  private get stackBusy() { return this.catalogRemoving || this.state.exportCapturing || !!this.exportFrozen || this.state.exportBusy || this.state.recovering || !!this.state.editBatch?.running || this.state.noiseBusy || this.state.focusBusy || this.state.hdrBusy || this.state.folderBatch?.status === 'running'; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private mergeReview(image: ImageRecord, requestSequence?: number): ImageRecord {
    const known = this.reviews.get(image.id);
    if (!known) return image;
    if (known.generation !== image.source?.generation || known.token !== recordToken(image)) {
      this.reviews.delete(image.id);
      return image;
    }
    if (requestSequence !== undefined && requestSequence > known.sequence && !known.pending) {
      this.reviews.set(image.id, { ...known, review: image.review, sequence: requestSequence, pending: false });
      return image;
    }
    return known.review !== image.review ? { ...image, review: known.review } : image;
  }
  private emit(patch: Partial<EditorState>) {
    if (patch.images) patch = { ...patch, images: patch.images.map(image => this.mergeReview(image)) };
    this.state = { ...this.state, ...patch, writeIssues: [...this.sessions].flatMap(([id, session]) => session.blocked ? [{ id, filename: this.state.images.find(image => image.id === id)?.filename ?? id, kind: session.blocked.kind, message: session.blocked.message }] : []) }; this.listeners.forEach((listener) => listener());
  }

  constructor(private readonly initialSelectedId: string | null = null) {}

  private hasRetainedExport() { return !!(this.exportTracking || this.state.exportJob || rememberedExport()); }

  async captureExportTargets(ids: readonly string[], scopeCurrent: () => boolean = () => true): Promise<ExportTarget[] | null> {
    if (this.hasRetainedExport()) return null;
    if (this.disposed || this.stackBusy || this.state.loading || this.state.switching || this.state.importing || this.state.exporting || this.state.deleting || this.state.reviewBatch?.running) return null;
    if (!ids.length || ids.length > 200 || new Set(ids).size !== ids.length) {
      this.emit({ exportError: 'Select 1–200 current photographs.' }); return null;
    }
    const sources = ids.map(id => this.state.images.find(image => image.id === id));
    if (sources.some(image => !image)) { this.emit({ exportError: 'A photograph was removed. Select current photographs again.' }); return null; }
    const captured = sources.map(image => ({ image: structuredClone(image!), session: this.sessions.get(image!.id), live: structuredClone(this.sessions.get(image!.id)?.present ?? null) }));
    const epoch = ++this.exportCaptureEpoch;
    const current = () => !this.disposed && epoch === this.exportCaptureEpoch && scopeCurrent() && captured.every(({ image, session }) =>
      this.state.images.some(live => live.id === image.id && live.source?.generation === image.source?.generation && recordToken(live) === recordToken(image))
      && this.sessions.get(image.id) === session && (!session || session.generation === image.source?.generation && session.token === recordToken(image)));
    const activeId = this.state.selectedId;
    const active = this.sessions.get(activeId ?? '');
    const activeWriter = active?.saving;
    const interruptedSave = this.saveTimer !== undefined || !!activeWriter;
    const interruptedPreview = this.state.previewBusy;
    const writers = [...this.sessions.values()].flatMap(session => session.saving ? [session.saving] : []);
    this.emit({ exportCapturing: true, exportTargets: null, exportError: null });
    clearTimeout(this.saveTimer); this.saveTimer = undefined; this.invalidatePreview();
    let activeOutcome: SaveOutcome | undefined;
    this.exportResume = async () => {
      // Closing while an existing writer settles must not race its failure.
      const settled = activeWriter ? await activeWriter : activeOutcome;
      if (!activeId || !active || this.stackBusy || this.state.selectedId !== activeId || !this.sessionCurrent(activeId, active)) return;
      if (interruptedSave && settled !== 'failed' && !active.blocked && active.version !== active.savedVersion) {
        this.saveTimer = setTimeout(() => { this.saveTimer = undefined; if (this.sessionCurrent(activeId, active) && this.state.selectedId === activeId && !this.stackBusy && !active.blocked) void this.flush(); }, 700);
      }
      if (interruptedPreview && !this.stackBusy) void this.renderPreview();
    };
    try {
      await Promise.all(writers); activeOutcome = await activeWriter;
      const targets: ExportTarget[] = [];
      for (const { image, live } of captured) {
        if (!current()) throw new Error('The export selection or source changed. Select current photographs again.');
        const saved = await api.image(image.id);
        if (!current() || saved.id !== image.id || saved.source?.generation !== image.source?.generation || recordToken(saved) !== recordToken(image)) throw new Error('The export source was removed or replaced. Select current photographs again.');
        const savedAdjustments = structuredClone({ ...defaults(saved.kind), ...saved.adjustments });
        const currentAdjustments = live ?? structuredClone(savedAdjustments);
        targets.push({ image_id: image.id, expected_record_token: recordToken(saved), expected_generation: saved.source?.generation ?? null, filename: saved.filename, width: saved.width, height: saved.height,
          saved_adjustments: savedAdjustments, current_adjustments: currentAdjustments,
          current_unsaved: !sameExportEdits(currentAdjustments, savedAdjustments) });
      }
      this.exportFrozen = structuredClone(targets); this.exportScopeCurrent = current;
      this.emit({ exportCapturing: false, exportTargets: structuredClone(targets) });
      return targets;
    } catch (error) {
      if (!this.disposed && epoch === this.exportCaptureEpoch) { this.emit({ exportError: message(error) }); this.closeExportCapture(); }
      return null;
    }
  }
  closeExportCapture() {
    ++this.exportCaptureEpoch; this.exportFrozen = null; this.exportScopeCurrent = null;
    if (this.disposed) return;
    this.emit({ exportCapturing: false, exportTargets: null });
    if (!this.state.exportBusy) { const resume = this.exportResume; this.exportResume = null; resume?.(); }
  }

  async startExport(settings: ExportSettings, editSource: 'current' | 'saved'): Promise<boolean> {
    if (this.disposed || this.hasRetainedExport() || this.state.exportCapturing || this.state.exportBusy || !this.exportFrozen) return false;
    if (!this.exportScopeCurrent?.() || !validExportSettings(settings) || !['current', 'saved'].includes(editSource)) {
      this.emit({ exportError: 'The export settings, source or selection changed. Close and capture current photographs again.' }); return false;
    }
    try {
      const names = exportNames(this.exportFrozen.map(target => target.filename), settings.format);
      this.exportExpected = this.exportFrozen.map((target, n) => ({ output_name: names[n], ...exportDimensions(target.width, target.height, (editSource === 'saved' ? target.saved_adjustments : target.current_adjustments).frame, settings.resize) }));
    } catch (error) { this.emit({ exportError: `Export cannot be prepared: ${message(error)}` }); return false; }
    const request: ExportRequest = { client_request_id: crypto.randomUUID(), settings: structuredClone(settings), items: this.exportFrozen.map(target => ({
      image_id: target.image_id, expected_record_token: target.expected_record_token, expected_generation: target.expected_generation, edit_source: editSource,
      adjustments: structuredClone(editSource === 'saved' ? target.saved_adjustments : target.current_adjustments),
    })) };
    const tracking = { requestId: request.client_request_id, jobId: null };
    if (!rememberExport(tracking)) { this.emit({ exportError: 'Recovery identifier could not be saved in session storage. Enable browser storage before preparing an export; nothing was submitted.' }); return false; }
    const epoch = ++this.exportEpoch;
    this.exportTracking = tracking; this.exportRequest = request;
    this.emit({ exportBusy: true, exportJob: null, exportError: null, exportCancelling: false });
    this.closeExportCapture();
    try {
      const job = await exportApi.start(structuredClone(request));
      if (!this.exportCurrent(epoch)) return false;
      if (this.exportTracking?.jobId) return true; // A recovery read is newer than the admission snapshot.
      this.acceptExport(job, epoch);
    } catch (error) {
      if (!this.exportCurrent(epoch)) return false;
      // Recovery may already have accepted this request while POST was pending.
      // Its retained result/token wins over a late admission failure.
      if (this.exportTracking?.jobId) return true;
      const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
      if (status >= 400 && status < 500 && status !== 425) {
        this.releaseExportTracking();
        this.emit({ exportBusy: false, exportError: `Export was not accepted: ${message(error)}` }); this.resumeAfterExport();
        return false;
      }
      this.emit({ exportError: `Acceptance unknown: ${message(error)} Checking the original request; no duplicate export will be submitted.` });
      await this.retryExportStatus();
    }
    return !!this.state.exportJob;
  }
  async cancelExport() {
    const tracking = this.exportTracking;
    if (this.disposed || !tracking || !this.state.exportBusy || this.state.exportCancelling) return;
    const epoch = ++this.exportEpoch; clearTimeout(this.exportTimer); this.exportAbort?.abort();
    this.emit({ exportCancelling: true, exportError: null });
    try {
      if (tracking.jobId) {
        const job = await exportApi.cancel(tracking.jobId);
        if (this.exportCurrent(epoch)) this.acceptExport(job, epoch);
      } else {
        const response = await exportApi.cancelRequest(tracking.requestId);
        if (!this.exportCurrent(epoch)) return;
        const ack = validateRequestCancellation(response, tracking.requestId);
        if (ack.job) this.acceptExport(ack.job, epoch);
        else {
          this.releaseExportTracking();
          this.emit({ exportBusy: false, exportJob: null, exportCancelling: false, exportError: 'Export cancelled before admission. No photographs were prepared.' });
          this.resumeAfterExport();
        }
      }
    }
    catch (error) {
      if (!this.exportCurrent(epoch)) return;
      this.emit({ exportCancelling: false, exportError: `Cancellation unconfirmed: ${message(error)}` }); this.scheduleExport(epoch);
    }
  }
  async retryExportArchive() {
    const job = this.state.exportJob;
    if (this.disposed || this.stackBusy || !job || !['failed', 'cancelled'].includes(job.archive.status)) return;
    const epoch = ++this.exportEpoch; clearTimeout(this.exportTimer); this.exportAbort?.abort();
    this.emit({ exportBusy: true, exportError: null });
    try { const result = await exportApi.retryArchive(job.id); if (this.exportCurrent(epoch)) this.acceptExport(result, epoch); }
    catch (error) {
      if (!this.exportCurrent(epoch)) return;
      this.emit({ exportError: `ZIP retry unconfirmed: ${message(error)} Checking status without rerendering photographs.` }); this.scheduleExport(epoch);
    }
  }
  async discardExport() {
    const job = this.state.exportJob;
    if (this.disposed || this.stackBusy || !job) return;
    const epoch = ++this.exportEpoch; clearTimeout(this.exportTimer); this.exportAbort?.abort();
    this.emit({ exportBusy: true, exportError: null });
    try {
      await exportApi.discard(job.id);
      if (!this.exportCurrent(epoch)) return;
      try { await exportApi.status(job.id); throw new Error('Prepared files still exist; discard was not confirmed.'); }
      catch (error) { if (!(error && typeof error === 'object' && 'status' in error && error.status === 404)) throw error; }
      if (!this.exportCurrent(epoch)) return;
      this.releaseExportTracking();
      this.emit({ exportBusy: false, exportJob: null, exportError: 'Prepared files discarded. Original photographs and edits are unchanged.', exportCancelling: false });
    } catch (error) { if (this.exportCurrent(epoch)) this.emit({ exportBusy: false, exportError: `Discard unconfirmed: ${message(error)}` }); }
  }
  private releaseExportTracking() {
    // Definitive disposition also retires pending POST/poll handlers, even when fetch ignores abort.
    ++this.exportEpoch; clearTimeout(this.exportTimer); this.exportAbort?.abort();
    rememberExport(null); this.exportTracking = null; this.exportRequest = null; this.exportExpected = null;
    // Keep exportPoll until its physical request settles; its finally resumes any new request.
  }
  private exportCurrent(epoch: number) { return !this.disposed && epoch === this.exportEpoch; }
  private scheduleExport(epoch: number) {
    clearTimeout(this.exportTimer);
    if (!this.exportCurrent(epoch)) return;
    this.exportTimer = setTimeout(() => { void this.retryExportStatus(); }, 1000);
  }
  retryExportStatus(): Promise<void> {
    if (this.disposed || !this.exportTracking) return Promise.resolve();
    if (this.exportPoll) return this.exportPoll;
    clearTimeout(this.exportTimer);
    const epoch = this.exportEpoch; const tracking = { ...this.exportTracking };
    this.exportAbort = new AbortController();
    const signal = this.exportAbort.signal;
    this.exportPoll = (async () => {
      try {
        const job = tracking.jobId ? await exportApi.status(tracking.jobId, signal) : await exportApi.byRequest(tracking.requestId, signal);
        if (this.exportCurrent(epoch)) this.acceptExport(job, epoch);
      } catch (error) {
        if (!this.exportCurrent(epoch)) return;
        const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
        const cancelled = !tracking.jobId && status === 410;
        // A request-only 404 can race the original POST. Only known-job expiry
        // or a positive cancellation tombstone releases recovery/admission.
        if (tracking.jobId && status === 404 || cancelled) {
          this.releaseExportTracking();
          this.emit({ exportBusy: false, exportCancelling: false, exportJob: null, exportError: cancelled
            ? 'Export cancelled before admission. No photographs were prepared.'
            : 'Export is no longer available. The service may have restarted or the temporary files expired. No download was started by this recovery. Capture photographs again to start a new export.' });
          this.resumeAfterExport();
        } else {
          this.emit({ exportError: `Export status unknown: ${message(error)} Retrying status; this does not mean the export failed.` });
          this.scheduleExport(epoch);
        }
      }
    })().finally(() => {
      this.exportPoll = null;
      // An abort-ignoring old request may outlive Cancel's next timer. Keep the
      // physical one-request limit, then resume the new epoch after it settles.
      if (!this.disposed && epoch !== this.exportEpoch && this.state.exportBusy && this.exportTracking) this.scheduleExport(this.exportEpoch);
    });
    return this.exportPoll;
  }
  private acceptExport(value: ExportJob, epoch: number) {
    if (!this.exportCurrent(epoch) || !this.exportTracking) return;
    const job = validateExportJob(value, { id: this.exportTracking.jobId ?? undefined, requestId: this.exportTracking.requestId, request: this.exportRequest ?? undefined });
    const previous = this.state.exportJob;
    if (previous && (previous.items.length !== job.items.length || previous.items.some((item, n) => item.id !== job.items[n].id || item.image_id !== job.items[n].image_id || item.edit_source !== job.items[n].edit_source))) throw new Error('Export response changed an accepted item identity.');
    this.exportTracking = { requestId: job.client_request_id, jobId: job.id }; rememberExport(this.exportTracking);
    const busy = ['queued', 'running'].includes(job.status) || ['pending', 'running'].includes(job.archive.status);
    const mismatch = this.exportExpected && job.items.some((item, n) => !['failed', 'skipped', 'cancelled'].includes(item.status) && (item.output_name !== this.exportExpected![n]?.output_name || item.width !== null && item.width !== this.exportExpected![n]?.width || item.height !== null && item.height !== this.exportExpected![n]?.height));
    this.emit({ exportJob: job, exportBusy: busy, exportError: mismatch ? 'The server output names or dimensions differ from preparation. Review the authoritative results below before downloading, or cancel this export.' : null, exportCancelling: busy && job.cancel_requested });
    if (busy) this.scheduleExport(epoch); else { clearTimeout(this.exportTimer); this.resumeAfterExport(); }
  }
  private resumeAfterExport() {
    if (this.disposed || this.state.exportBusy) return;
    const resume = this.exportResume; this.exportResume = null; resume?.();
    if (this.state.loading) void this.load();
    else if (!resume && (!this.state.preview || this.state.previewBusy)) void this.renderPreview();
  }

  captureEditTargets(ids: readonly string[]): EditTarget[] | null {
    if (!ids.length || ids.length > 200 || new Set(ids).size !== ids.length) return null;
    const targets: EditTarget[] = [];
    for (const id of ids) {
      const image = this.state.images.find(image => image.id === id);
      const session = this.sessions.get(id);
      if (!image || !session || session.generation !== image.source?.generation || session.token !== recordToken(image)) return null;
      targets.push({ id, filename: image.filename, generation: image.source?.generation ?? null, record_token: recordToken(image) });
    }
    return targets;
  }

  async applyEdits(ids: readonly string[], transfer: EditTransfer, captured?: readonly EditTarget[]): Promise<EditBatch | null> {
    if (this.disposed || this.stackBusy || this.state.editBatch?.running || this.state.loading || this.state.switching || this.state.importing || this.state.deleting || this.state.exporting || this.state.reviewBatch?.running) return null;
    const targets = this.captureEditTargets(ids);
    if (!targets || (captured && JSON.stringify(targets) !== JSON.stringify(captured))) {
      this.emit({ error: 'Select 1–200 current photographs; a captured target may have been removed or replaced.' }); return null;
    }
    const frozen = structuredClone(transfer);
    let batch: EditBatch = { running: true, total: targets.length, current: null, cancelling: false, results: [] };
    const reserved = new Map(targets.map(target => [target.id, this.sessions.get(target.id)!]));
    const writers = [...this.sessions.values()].flatMap(session => session.saving ? [session.saving] : []);
    const activeId = this.state.selectedId;
    const active = this.sessions.get(activeId ?? '');
    const interruptedPreview = this.state.previewBusy;
    const activeWriter = active?.saving;
    const interruptedSave = this.saveTimer !== undefined || !!activeWriter;
    const activeCurrent = () => !!activeId && !!active && this.state.selectedId === activeId && this.sessionCurrent(activeId, active);
    this.emit({ editBatch: batch });
    clearTimeout(this.saveTimer); this.saveTimer = undefined;
    this.invalidatePreview();
    let changedActive = false;
    await Promise.all(writers);
    const activeSaveOutcome = await activeWriter;
    if (this.disposed) return null;
    for (const target of targets) {
      const session = reserved.get(target.id)!;
      const current = () => !this.disposed && this.sessions.get(target.id) === session && this.state.images.some(image => image.id === target.id && (image.source?.generation ?? null) === target.generation && recordToken(image) === target.record_token);
      batch = { ...batch, cancelling: !!this.state.editBatch?.cancelling, current: target.filename };
      this.emit({ editBatch: batch });
      let result: EditResult;
      let attempted: Adjustments | undefined;
      if (batch.cancelling) result = { ...target, status: 'skipped', message: 'Cancelled before this photograph.' };
      else try {
        if (!current()) throw new Error('The photograph was removed or replaced.');
        await session.saving;
        if (!current()) throw new Error('The photograph was removed or replaced.');
        if (session.blocked) throw new Error(session.blocked.message);
        const base = structuredClone(session.present);
        attempted = Object.assign(structuredClone(base), ...Object.values(structuredClone(frozen.categories)));
        const sequence = ++this.requestSequence;
        const response = await api.applyEdits(target.id, { transfer: frozen, expected_generation: target.generation,
          expected_adjustments: structuredClone(session.persisted), base_adjustments: base }, session.token);
        if (!current() || response.image.id !== target.id || (response.image.source?.generation ?? null) !== target.generation || recordToken(response.image) !== session.token) throw new Error('The photograph was removed or replaced while applying edits.');
        const image = this.mergeReview(response.image, sequence);
        const next = structuredClone({ ...defaults(image.kind), ...image.adjustments });
        const liveChanged = JSON.stringify(next) !== JSON.stringify(base);
        if (liveChanged) {
          session.past = [...session.past.slice(-99), base]; session.future = [];
          session.present = next; session.version++;
          changedActive ||= this.state.selectedId === target.id;
        }
        session.savedVersion = session.version; session.saveFailed = false; session.blocked = undefined;
        session.persisted = structuredClone(next);
        this.emit({ error: null, images: this.state.images.map(item => item.id === target.id ? image : item),
          ...(this.state.selectedId === target.id ? { adjustments: session.present, canUndo: !!session.past.length, canRedo: !!session.future.length, saveStatus: 'Saved locally' } : {}) });
        result = { ...target, status: liveChanged ? 'succeeded' : 'unchanged' };
      } catch (error) {
        if (attempted && current()) await this.recordWriteFailure(target.id, session, attempted, error);
        result = { ...target, status: session.blocked?.kind === 'uncertain' ? 'uncertain' : 'failed', message: session.blocked?.message ?? message(error) };
      }
      batch = { ...batch, results: [...batch.results, result], cancelling: !!this.state.editBatch?.cancelling };
      if (this.disposed) return null;
      this.emit({ editBatch: batch });
    }
    batch = { ...batch, running: false, current: null };
    this.emit({ editBatch: batch });
    if (activeCurrent()) {
      // Resume interrupted debounces/paused drains, never failed writers or transfers.
      const activeResult = batch.results.find(result => result.id === activeId);
      if (interruptedSave && activeSaveOutcome !== 'failed' && active && !active.blocked && active.version !== active.savedVersion
        && (!activeResult || activeResult.status === 'skipped')) {
        this.saveTimer = setTimeout(() => {
          this.saveTimer = undefined;
          if (activeCurrent() && !this.stackBusy && !active.blocked) void this.flush();
        }, 700);
      }
      if (changedActive || interruptedPreview) await this.renderPreview();
    }
    return batch;
  }

  private recordCurrent(image: ImageRecord) {
    return !this.disposed && this.state.images.some(item => item.id === image.id && recordToken(item) === recordToken(image) && item.source?.generation === image.source?.generation);
  }
  private sessionCurrent(id: string, session: Session) {
    return !this.disposed && this.sessions.get(id) === session && this.state.images.some(image => image.id === id && image.source?.generation === session.generation && recordToken(image) === session.token);
  }

  private async recordWriteFailure(id: string, session: Session, attempted: Adjustments, error: unknown) {
    const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
    if (status >= 400 && status < 500 && status !== 409) {
      // A rejected transfer does not invalidate an already persisted clean draft.
      // Preserve prior failures and dirty drafts until an explicit save succeeds.
      session.saveFailed ||= session.version !== session.savedVersion;
      return;
    }
    session.saveFailed = true;
    const issue: WriteIssue = { kind: status === 409 ? 'conflict' : 'uncertain', attempted: structuredClone(attempted),
      message: `${message(error)} ${status === 409 ? 'Conflict: your draft is retained.' : 'Write outcome uncertain; visible metadata is not proof of durable storage.'} Automatic writes are blocked. Retry save explicitly to save your current draft.` };
    session.blocked = issue;
    this.emit({ ...(this.state.selectedId === id ? { saveStatus: 'Save failed' } : {}) });
    if (issue.kind === 'uncertain') {
      try {
        const observed = await api.image(id);
        if (!this.sessionCurrent(id, session)) return;
        issue.message += observed.id !== id || observed.source?.generation !== session.generation || recordToken(observed) !== session.token
          ? ' The source was replaced; recovery cannot write to it.'
          : ' Current metadata was read; durability remains unconfirmed.';
      } catch (readError) { issue.message += ` Readback failed: ${message(readError)}`; }
    }
    if (this.sessionCurrent(id, session)) this.emit({ error: issue.message });
  }

  /** Explicit recovery saves the preserved live draft, never silently retries a transfer. */
  async recoverWrite(id: string, overwriteConflict = false): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session || !this.sessionCurrent(id, session) || this.stackBusy || this.state.loading || this.state.switching || this.state.importing || this.state.exporting || this.state.deleting || this.state.reviewBatch?.running) return false;
    if (!session.blocked) return id === this.state.selectedId ? this.flush() : true;
    const issue = session.blocked;
    this.emit({ recovering: true }); clearTimeout(this.saveTimer);
    let attempted = structuredClone(session.present);
    let sent = false;
    try {
      await session.saving;
      const observed = await api.image(id);
      if (!this.sessionCurrent(id, session) || observed.id !== id || observed.source?.generation !== session.generation || recordToken(observed) !== session.token) throw new Error('The photograph was removed or replaced; your draft was not written.');
      const expected = { ...defaults(observed.kind), ...observed.adjustments };
      const same = (a: Adjustments, b: Adjustments) => JSON.stringify(a) === JSON.stringify(b);
      if (!overwriteConflict && !same(expected, session.persisted) && !same(expected, issue.attempted)) {
        issue.kind = 'conflict'; throw new Error('Saved settings changed independently. Review the conflict and explicitly choose Save my draft to replace them.');
      }
      attempted = structuredClone(session.present);
      const version = session.version;
      const sequence = ++this.requestSequence;
      sent = true;
      const saved = await api.save(id, attempted, { expected_record_token: session.token, expected_generation: session.generation ?? null, expected_adjustments: structuredClone(expected) });
      if (!this.sessionCurrent(id, session) || saved.id !== id || saved.source?.generation !== session.generation || recordToken(saved) !== session.token) throw new Error('The photograph was replaced during recovery.');
      session.persisted = structuredClone({ ...defaults(saved.kind), ...saved.adjustments });
      session.savedVersion = version; session.saveFailed = false; session.blocked = undefined;
      if (this.state.editBatch) this.emit({ editBatch: { ...this.state.editBatch, results: this.state.editBatch.results.map(result => result.id === id && (result.status === 'uncertain' || result.status === 'failed')
        ? { ...result, message: 'The original apply was not confirmed. Your preserved draft was saved by explicit guarded recovery; no transfer was retried.' } : result) } });
      this.emit({ images: this.state.images.map(image => image.id === id ? this.mergeReview(saved, sequence) : image), error: null,
        ...(this.state.selectedId === id ? { saveStatus: 'Saved locally' } : {}) });
      return true;
    } catch (error) {
      if (this.sessionCurrent(id, session)) {
        if (sent) await this.recordWriteFailure(id, session, attempted, error);
        else {
          issue.message = `${message(error)} Your draft is retained; automatic writes remain blocked.`;
          session.blocked = issue; this.emit({ error: issue.message });
        }
      }
      return false;
    } finally { if (!this.disposed) this.emit({ recovering: false }); }
  }

  cancelEditApply() {
    if (this.state.editBatch?.running) this.emit({ editBatch: { ...this.state.editBatch, cancelling: true } });
  }

  copyCandidate(ids: readonly string[]) {
    if (this.disposed || this.state.loading || ids.length !== 1) return null;
    const image = this.state.images.find(image => image.id === ids[0]);
    const session = this.sessions.get(ids[0]);
    if (!image || !session || session.generation !== image.source?.generation || session.token !== recordToken(image)) return null;
    return { sourceLabel: `${image.filename} · ${sessionSaveStatus(session, 'Saved edits')}`,
      transfer: transferFromAdjustments(session.present, image.kind) };
  }

  comparisonSnapshot(ids: readonly string[]): readonly [ComparisonItem, ComparisonItem] | null {
    if (this.disposed || ids.length !== 2 || ids[0] === ids[1]) return null;
    const items: ComparisonItem[] = [];
    for (const id of ids) {
      const image = this.state.images.find(image => image.id === id);
      if (!image) return null;
      const session = this.sessions.get(id);
      if (session && (session.generation !== image.source?.generation || session.token !== recordToken(image))) return null;
      items.push({ image: structuredClone(image),
        adjustments: structuredClone(session?.present ?? { ...defaults(image.kind), ...image.adjustments }),
        editState: session && (session.blocked || session.version !== session.savedVersion) ? 'unsaved' : 'saved' });
    }
    return Object.freeze([items[0], items[1]] as [ComparisonItem, ComparisonItem]);
  }

  async classify(ids: readonly string[], patch: ReviewPatch): Promise<ReviewBatch | null> {
    if (this.state.reviewBatch?.running || this.disposed || this.state.loading || this.stackBusy) return null;
    if (!ids.length || ids.length > 200 || new Set(ids).size !== ids.length) return null;
    const catalog = new Map(this.state.images.map(image => [image.id, image]));
    if (ids.some(id => !catalog.has(id))) return null;
    const targets = ids.map(id => ({ id, filename: catalog.get(id)!.filename }));
    const protections = new Map<string, NonNullable<ReturnType<typeof this.reviews.get>>>();
    for (const { id } of targets) {
      const image = catalog.get(id)!;
      const known = { review: image.review ?? { flag: 'unflagged' as const, rating: 0 as const }, token: recordToken(image), generation: image.source?.generation, sequence: ++this.requestSequence, pending: true };
      protections.set(id, known);
      this.reviews.set(id, known);
    }
    const assignment = { ...patch };
    let batch: ReviewBatch = { running: true, total: targets.length, succeeded: [], failed: [] };
    this.emit({ reviewBatch: batch });
    // Collect metadata without a full-catalog render for every fast PATCH.
    // Publication at completion retains successes even when later targets fail.
    for (const target of targets) {
      if (this.disposed) return null;
      const protection = protections.get(target.id)!;
      const isCurrent = () => this.reviews.get(target.id) === protection && this.state.images.some(image => image.id === target.id && image.source?.generation === protection.generation && recordToken(image) === protection.token);
      try {
        if (!isCurrent()) throw new Error('The photograph was removed or replaced.');
        const result = await api.review(target.id, assignment, protection.token);
        if (this.disposed) return null;
        batch = { ...batch, succeeded: [...batch.succeeded, target] };
        if (result.id === target.id && isCurrent()) this.reviews.set(target.id, { ...protection, review: result.review, sequence: ++this.requestSequence, pending: false });
      } catch (error) {
        if (isCurrent()) this.reviews.set(target.id, { ...protection, sequence: ++this.requestSequence, pending: false });
        batch = { ...batch, failed: [...batch.failed, { ...target, message: message(error) }] };
      }
    }
    batch = { ...batch, running: false };
    if (!this.disposed) this.emit({ reviewBatch: batch, images: this.state.images });
    return batch;
  }

  async load() {
    if (this.disposed || this.stackBusy) return;
    const savedExport = !this.exportTracking ? rememberedExport() : null;
    if (savedExport) {
      this.exportTracking = savedExport; ++this.exportEpoch;
      this.emit({ exportBusy: true, exportError: null, loading: true });
      await this.retryExportStatus();
      if (this.disposed) return;
      if (this.state.exportBusy) void this.loadLibraryForBrowsing();
      return;
    }
    const epoch = ++this.listEpoch;
    const requestSequence = ++this.requestSequence;
    let savedNoise: string | null = null;
    try { savedNoise = sessionStorage.getItem('raw-studio.noise-job'); } catch { /* Storage can be unavailable. */ }
    if (savedNoise) {
      // Resume status/cancellation before the library can wait on the worker lock.
      this.emit({ noiseBusy: true, noiseError: null, loading: true, error: null });
      await this.pollNoise(savedNoise, ++this.noiseEpoch);
      return;
    }
    let savedFocus: string | null = null;
    try { savedFocus = sessionStorage.getItem('raw-studio.focus-job'); } catch { /* Storage can be unavailable. */ }
    if (savedFocus) {
      // Status and cancellation must precede lock-blocked library/preview requests.
      this.emit({ focusBusy: true, focusError: null, loading: true, error: null });
      await this.pollFocus(savedFocus, ++this.focusEpoch);
      return;
    }
    const savedJob = rememberedHDR();
    if (savedJob) {
      // The library waits for the HDR worker's lock; status and cancellation do not.
      this.emit({ hdrBusy: true, hdrError: null, loading: true, error: null });
      await this.pollHDR(savedJob, ++this.hdrEpoch);
      return;
    }
    this.emit({ loading: true, error: null });
    try {
      const [response, health] = await Promise.all([api.list(), api.health()]);
      if (epoch !== this.listEpoch) return;
      const images = response.map(image => this.mergeReview(image, requestSequence));
      this.restoreSessions(images);
      // A reconnect must not replace an active edit session with a stale server snapshot.
      const current = this.state.images.find((image) => image.id === this.state.selectedId);
      if (current && !images.some((image) => image.id === current.id)) images.unshift(current);
      this.emit({ images, health, loading: false });
      // Retry startup restoration, but never undo an intentional scoped clear.
      if (!this.state.selectedId && images[0] && !this.selectionIntentionallyCleared) {
        const image = images.find(item => item.id === this.initialSelectedId) ?? images[0];
        this.emit({ selectedId: image.id, adjustments: this.sessions.get(image.id)!.present, saveStatus: sessionSaveStatus(this.sessions.get(image.id)!) });
        await this.renderPreview();
      } else if (this.state.selectedId && (!this.state.preview || this.state.previewError)) {
        await this.renderPreview();
      }
    } catch (error) { if (epoch === this.listEpoch) this.emit({ loading: false, error: message(error) }); }
  }
  /** Authoritative refresh only: restoration must never activate a Develop session. */
  async refreshCatalog(): Promise<ImageRecord[]> {
    const epoch = ++this.listEpoch;
    const sequence = ++this.requestSequence;
    const response = await api.list();
    if (this.disposed || epoch !== this.listEpoch) return [];
    const images = response.map(image => this.mergeReview(image, sequence));
    const liveIds = new Set(images.map(image => image.id));
    const thumbnails = { ...this.state.thumbnails };
    for (const id of this.sessions.keys()) {
      if (liveIds.has(id)) continue;
      this.sessions.delete(id); this.reviews.delete(id); delete thumbnails[id];
    }
    if (this.state.selectedId && !liveIds.has(this.state.selectedId)) {
      clearTimeout(this.saveTimer); this.saveTimer = undefined; this.invalidatePreview();
      this.selectionIntentionallyCleared = true;
      this.emit({ selectedId: null, adjustments: null, preview: null, previewFrame: null, previewBusy: false, previewError: null,
        canUndo: false, canRedo: false, before: false, previewBefore: false,
        saveStatus: 'No image selected', error: 'The active photograph is no longer in Catalog. Its previous edit session was cleared; no further edits will be written.' });
    }
    this.emit({ thumbnails });
    this.restoreSessions(images);
    this.emit({ images });
    return images;
  }
  async loadLibraryForBrowsing() {
    if (!this.stackBusy || !this.state.loading) return;
    const epoch = ++this.listEpoch;
    try {
      // Catalog and thumbnail endpoints have independent stack-safe read paths.
      const requestSequence = ++this.requestSequence;
      const [response, health] = await Promise.all([api.list(), api.health()]);
      if (epoch !== this.listEpoch || !this.stackBusy) return;
      const images = response.map(image => this.mergeReview(image, requestSequence));
      this.restoreSessions(images);
      const image = this.selectionIntentionallyCleared ? undefined : images.find(item => item.id === this.initialSelectedId) ?? images[0];
      this.emit({ images, health, loading: false, selectedId: image?.id ?? null,
        adjustments: image ? this.sessions.get(image.id)!.present : null,
        saveStatus: image ? sessionSaveStatus(this.sessions.get(image.id)!) : this.selectionIntentionallyCleared ? this.state.saveStatus : 'No image selected' });
      // Do not request a Develop preview while its worker is occupied by a stack.
    } catch (error) {
      if (epoch === this.listEpoch) this.emit({ error: message(error) });
    }
  }
  private restoreSessions(images: ImageRecord[]) {
    for (const image of images) {
      const previous = this.sessions.get(image.id);
      if (previous && previous.generation === image.source?.generation && previous.token === recordToken(image)) continue;
      // IDs survive linked-source replacement; edit history and writers must not.
      this.sessions.set(image.id, { token: recordToken(image), generation: image.source?.generation, persisted: structuredClone({ ...defaults(image.kind), ...image.adjustments }), present: structuredClone({ ...defaults(image.kind), ...image.adjustments }), past: [], future: [], version: 0, savedVersion: 0 });
      if (!previous) continue;
      const selected = this.state.selectedId === image.id;
      const error = `${image.filename} was replaced. Its previous edit session and any unsaved edits were cleared to avoid applying them to a different original. Select the photograph again to edit the replacement.`;
      const thumbnails = { ...this.state.thumbnails }; delete thumbnails[image.id];
      if (selected) {
        clearTimeout(this.saveTimer);
        this.invalidatePreview();
        this.selectionIntentionallyCleared = true;
        this.emit({ selectedId: null, adjustments: null, preview: null, previewFrame: null, previewBusy: false, previewError: null,
          canUndo: false, canRedo: false, before: false, previewBefore: false, thumbnails,
          saveStatus: 'Source changed — select photograph again', error });
      } else {
        this.emit({ thumbnails, ...(previous.version !== previous.savedVersion ? { error } : {}) });
      }
    }
  }
  change(patch: Partial<Adjustments>) {
    const session = this.sessions.get(this.state.selectedId ?? '');
    if (!session || this.stackBusy || this.state.switching || this.state.before) return;
    const next = { ...session.present, ...structuredClone(patch) };
    if (JSON.stringify(next) === JSON.stringify(session.present)) return;
    session.past = [...session.past.slice(-99), session.present]; session.future = []; session.present = next;
    this.edited(session);
  }
  undo() {
    if (this.stackBusy || this.state.before) return;
    const session = this.sessions.get(this.state.selectedId ?? '');
    if (!session?.past.length) return;
    session.future.unshift(session.present); session.present = session.past.pop()!;
    this.edited(session);
  }
  redo() {
    if (this.stackBusy || this.state.before) return;
    const session = this.sessions.get(this.state.selectedId ?? '');
    if (!session?.future.length) return;
    session.past.push(session.present); session.present = session.future.shift()!;
    this.edited(session);
  }
  reset() { this.change(defaults(this.state.images.find((image) => image.id === this.state.selectedId)?.kind)); }
  private edited(session: Session) {
    session.version++;
    this.invalidatePreview();
    this.emit({ adjustments: session.present, canUndo: !!session.past.length, canRedo: !!session.future.length, saveStatus: sessionSaveStatus(session), previewBusy: true });
    clearTimeout(this.previewTimer); clearTimeout(this.saveTimer);
    this.previewTimer = setTimeout(() => { void this.renderPreview(); }, 250);
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; void this.flush(); }, 700);
  }
  async flush(): Promise<boolean> {
    if (this.disposed || this.state.deleting || this.state.exportCapturing || this.exportFrozen || this.state.exportBusy || this.state.editBatch?.running || this.state.recovering) return false;
    clearTimeout(this.saveTimer); this.saveTimer = undefined;
    const id = this.state.selectedId;
    const session = this.sessions.get(id ?? '');
    if (!id || !session) return true;
    if (session.blocked) return false;
    if (session.saving) return (await session.saving) === 'saved';
    if (session.savedVersion === session.version) return true;
    let attempted = structuredClone(session.present);
    session.saving = (async (): Promise<SaveOutcome> => {
      this.emit({ saveStatus: 'Saving…' });
      try {
        // A single writer drains to the latest revision; never send concurrent PUTs.
        while (session.savedVersion !== session.version) {
          const version = session.version;
          const requestSequence = ++this.requestSequence;
          const generation = this.state.images.find(item => item.id === id)?.source?.generation;
          attempted = structuredClone(session.present);
          const image = await api.save(id, attempted, { expected_record_token: session.token, expected_generation: session.generation ?? null, expected_adjustments: structuredClone(session.persisted) });
          if (!this.sessionCurrent(id, session) || !this.state.images.some(item => item.id === id && item.source?.generation === generation)) return 'failed';
          if (image.id !== id || image.source?.generation !== session.generation || recordToken(image) !== session.token) throw new Error('The save response belongs to a removed or replaced photograph.');
          session.savedVersion = version; session.saveFailed = false;
          session.persisted = structuredClone({ ...defaults(image.kind), ...image.adjustments });
          this.emit({ images: this.state.images.map((item) => item.id === id ? this.mergeReview(image, requestSequence) : item) });
          if ((this.state.deleting || this.state.exportCapturing || this.exportFrozen || this.state.exportBusy || this.state.editBatch?.running) && session.savedVersion !== session.version) {
            if (this.state.selectedId === id) this.emit({ saveStatus: 'Unsaved changes' });
            return 'paused';
          }
        }
        if (this.state.selectedId === id) this.emit({ saveStatus: 'Saved locally' });
        return 'saved';
      } catch (error) {
        if (this.sessionCurrent(id, session)) await this.recordWriteFailure(id, session, attempted, error);
        if (!this.disposed && this.sessions.get(id) === session && this.state.selectedId === id) this.emit({ saveStatus: 'Save failed', error: message(error) });
        return 'failed';
      } finally { session.saving = undefined; }
    })();
    return (await session.saving) === 'saved';
  }
  async select(id: string, folderEpoch?: number, canActivate?: () => boolean): Promise<void> {
    if (folderEpoch !== undefined && folderEpoch !== this.listEpoch) return;
    if (this.stackBusy || this.state.switching || id === this.state.selectedId || !this.sessions.has(id) || (canActivate && !canActivate())) return;
    const targetSession = this.sessions.get(id)!;
    this.emit({ switching: true });
    const saved = await this.flush();
    if (this.disposed) return;
    if (folderEpoch !== undefined && folderEpoch !== this.listEpoch) return;
    if (!saved || !this.sessionCurrent(id, targetSession) || (canActivate && !canActivate())) { this.emit({ switching: false }); return; }
    this.invalidatePreview();
    const session = this.sessions.get(id)!;
    this.selectionIntentionallyCleared = false;
    this.emit({ selectedId: id, adjustments: session.present, preview: null, previewFrame: null, switching: false, before: false,
      canUndo: !!session.past.length, canRedo: !!session.future.length, saveStatus: sessionSaveStatus(session), error: session.blocked?.message ?? null });
    await this.renderPreview();
  }
  cancelFolderOpen() {
    this.folderActivationAbort?.abort();
    if (this.folderOpenEpoch === null) return;
    // A newer catalog request must survive cancellation of the obsolete open.
    if (this.folderOpenEpoch === this.listEpoch) ++this.listEpoch;
    this.folderOpenEpoch = null;
    this.emit({ switching: false });
  }
  async openFolder(folderId: string, path: string): Promise<string | null> {
    if (this.stackBusy || this.state.loading || this.state.switching || this.state.importing || this.state.deleting || this.state.exporting) return null;
    const epoch = ++this.listEpoch;
    this.folderOpenEpoch = epoch;
    this.emit({ switching: true, error: null });
    try {
      if (!(await this.flush()) || epoch !== this.listEpoch) return null;
      const openSequence = ++this.requestSequence;
      const image = await api.folderOpen(folderId, path);
      if (epoch !== this.listEpoch) return null;
      const requestSequence = ++this.requestSequence;
      const images = await api.list();
      if (epoch !== this.listEpoch) return null;
      // Refresh only the catalog: never replace live sessions or invoke startup loading.
      const catalog = [this.mergeReview(image, openSequence), ...images.filter(item => item.id !== image.id).map(item => this.mergeReview(item, requestSequence))];
      const current = this.state.images.find(item => item.id === this.state.selectedId);
      if (current && !catalog.some(item => item.id === current.id)) catalog.push(current);
      this.restoreSessions(catalog);
      this.emit({ images: catalog, switching: false });
      if (this.state.selectedId === image.id) await this.renderPreview();
      else await this.select(image.id, epoch);
      return epoch === this.listEpoch && this.state.selectedId === image.id ? image.id : null;
    } catch (error) {
      if (epoch === this.listEpoch) {
        const source = this.state.images.find(image => image.id === this.state.selectedId)?.source;
        if (source?.folder_id === folderId && source.relative_path === path) {
          this.invalidatePreview();
          this.emit({ previewError: message(error), previewBusy: false });
        }
        this.emit({ error: message(error) });
      }
      return null;
    }
    finally {
      if (this.folderOpenEpoch === epoch) this.folderOpenEpoch = null;
      if (epoch === this.listEpoch) this.emit({ switching: false });
    }
  }
  async addFolderPhotos(folderId: string, selectedPaths: readonly string[]) {
    if (this.disposed || this.stackBusy || this.state.loading || this.state.switching || this.state.importing || this.state.deleting || this.state.exporting) return;
    const paths = Object.freeze([...new Set(selectedPaths)]);
    if (!paths.length) return;
    if (paths.length > 200) { this.emit({ error: 'Select at most 200 folder photographs per operation.' }); return; }
    let batch: FolderBatch = { status: 'running', folderId, paths, total: paths.length, completed: 0, addedIds: [], errors: [], currentPath: null, cancelling: false };
    this.emit({ folderBatch: batch });
    for (const path of paths) {
      if (this.state.folderBatch?.cancelling) break;
      batch = { ...batch, currentPath: path }; this.emit({ folderBatch: batch });
      try {
        const image = await api.folderOpen(folderId, path);
        if (this.disposed) return;
        this.restoreSessions([image]);
        // Keep live edits only while the linked original is still the same generation.
        const images = this.state.images.some(item => item.id === image.id)
          ? this.state.images.map(item => item.id === image.id && (item.source?.generation !== image.source?.generation || recordToken(item) !== recordToken(image)) ? image : item)
          : [...this.state.images, image];
        batch = { ...batch, completed: batch.completed + 1, addedIds: [...new Set([...batch.addedIds, image.id])], cancelling: !!this.state.folderBatch?.cancelling };
        // One logical revision per source, not an event log or a browser-wide cache bust.
        const source = JSON.stringify([folderId, path]);
        const folderRevisions = { ...this.state.folderRevisions, [source]: (this.state.folderRevisions[source] ?? 0) + 1 };
        this.emit({ images, folderBatch: batch, folderRevisions });
      } catch (error) {
        if (this.disposed) return;
        batch = { ...batch, errors: [...batch.errors, { path, message: message(error) }], cancelling: !!this.state.folderBatch?.cancelling };
        this.emit({ folderBatch: batch });
      }
    }
    this.emit({ folderBatch: { ...batch, status: batch.cancelling ? 'cancelled' : 'completed', currentPath: null } });
  }
  cancelFolderBatch() {
    if (this.state.folderBatch?.status === 'running') this.emit({ folderBatch: { ...this.state.folderBatch, cancelling: true } });
  }
  async developFolderBatch(): Promise<string[] | null> {
    if (this.disposed || this.stackBusy || this.state.loading || this.state.switching || this.state.importing || this.state.deleting || this.state.exporting) return null;
    const ids = [...(this.state.folderBatch?.addedIds ?? [])];
    if (!ids.length) return null;
    const epoch = ++this.listEpoch;
    this.folderOpenEpoch = epoch;
    this.emit({ switching: true, error: null });
    try {
      if (!(await this.flush()) || epoch !== this.listEpoch) return null;
      const session = this.sessions.get(ids[0]);
      if (!session || !this.state.images.some(image => image.id === ids[0])) throw new Error('The first added photograph is no longer in the Catalog.');
      this.folderActivationAbort = new AbortController();
      const preview = await api.preview(ids[0], session.present, this.folderActivationAbort.signal);
      if (epoch !== this.listEpoch) return null;
      this.invalidatePreview();
      this.selectionIntentionallyCleared = false;
      this.emit({ selectedId: ids[0], adjustments: session.present, preview, previewFrame: structuredClone(session.present.frame ?? identityFrame()), previewBefore: false,
        previewBusy: false, previewError: null, before: false, canUndo: !!session.past.length, canRedo: !!session.future.length, saveStatus: sessionSaveStatus(session) });
      return ids;
    } catch (error) { if (epoch === this.listEpoch) this.emit({ error: message(error) }); return null; }
    finally {
      if (this.folderOpenEpoch === epoch) this.folderOpenEpoch = null;
      if (epoch === this.listEpoch) this.emit({ switching: false });
    }
  }
  async importFiles(files: File[], options?: { activate?: boolean; duplicatePolicy?: 'skip' | 'copy' }): Promise<ImportResult | null> {
    if (this.disposed || this.stackBusy || !files.length || this.state.importing || this.state.switching || this.state.deleting || this.state.exporting || this.state.reviewBatch?.running) return null;
    if (files.length > 200) { this.emit({ error: 'Choose 1–200 photographs per import.' }); return null; }
    const activate = options?.activate !== false;
    const queue = [...files];
    this.emit({ importing: 'Preparing import…', ...(activate ? { error: null } : {}) });
    if (activate && !(await this.flush())) { if (!this.disposed) this.emit({ importing: null }); return null; }
    if (this.disposed) return null;
    ++this.listEpoch;
    const result: ImportResult = { addedIds: [], failed: [] };
    for (const [index, file] of queue.entries()) {
      if (this.disposed) return null;
      this.emit({ importing: `Importing ${index + 1} of ${queue.length} · ${file.name}`, loading: false });
      let sent = false;
      const catalogEpoch = this.listEpoch;
      try {
        if (file.size > 64 * 1024 * 1024) throw new Error('File exceeds the 64 MiB import limit.');
        sent = true;
        const image = await (options?.duplicatePolicy ? api.import(file, options.duplicatePolicy) : api.import(file));
        if (this.disposed) return null;
        if (catalogEpoch !== this.listEpoch) throw new Error('Catalog changed during import. Check current records; an older response was not installed.');
        this.restoreSessions([image]);
        this.emit({ images: [image, ...this.state.images.filter((item) => item.id !== image.id)] });
        if (!result.addedIds.includes(image.id)) result.addedIds.push(image.id);
      } catch (error) {
        if (this.disposed) return null;
        if (error instanceof DuplicateImport) {
          if (catalogEpoch !== this.listEpoch) {
            (result.duplicates ??= []).push({ file, image: error.image });
            continue;
          }
          // Stable linked IDs can now refer to another original. Reuse the session
          // generation fence, preserving drafts/history only for the same generation.
          this.restoreSessions([error.image]);
          const current = this.state.images.find(image => image.id === error.image.id);
          if (!current) this.emit({ images: [...this.state.images, error.image] });
          else if (current.source?.generation !== error.image.source?.generation || recordToken(current) !== recordToken(error.image)) {
            this.emit({ images: this.state.images.map(image => image.id === error.image.id ? error.image : image) });
          }
          (result.duplicates ??= []).push({ file, image: error.image });
          continue;
        }
        if (error instanceof ImportCheckIncomplete) {
          (result.checkIncomplete ??= []).push({ file, message: error.message });
          continue;
        }
        const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
        const uncertain = sent && !(status >= 400 && status < 500);
        result.failed.push({ filename: file.name, message: uncertain
          ? `Import outcome unknown: ${message(error)} Check Catalog before retrying; this upload will not be resent automatically.` : message(error) });
      }
    }
    this.emit({ importing: null });
    if (activate && result.addedIds[0]) await this.select(result.addedIds[0]);
    if (this.disposed) return null;
    if (activate && result.failed.length) this.emit({ error: result.failed.map(failure => `${failure.filename}: ${failure.message}`).join(' · ') });
    return result;
  }
  async exportImage(format: 'jpeg' | 'png', quality: number) {
    const { selectedId, adjustments } = this.state;
    if (this.stackBusy || !selectedId || !adjustments || this.state.exporting) return null;
    const image = this.state.images.find((item) => item.id === selectedId)!;
    this.emit({ exporting: true, error: null });
    try {
      const blob = await api.export(selectedId, adjustments, format, quality, recordToken(image));
      if (!this.recordCurrent(image)) return null;
      const stem = image.filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'photo';
      return { blob, filename: `${stem}-edited.${format === 'jpeg' ? 'jpg' : 'png'}` };
    } catch (error) { this.emit({ error: message(error) }); return null; }
    finally { this.emit({ exporting: false }); }
  }
  async exportHDRMaster() {
    const image = this.state.images.find((item) => item.id === this.state.selectedId);
    if (this.stackBusy || this.state.exporting || image?.kind !== 'hdr') return null;
    this.emit({ exporting: true, error: null });
    try {
      const blob = await api.hdrMaster(image.id);
      if (!this.recordCurrent(image)) return null;
      return { blob, filename: image.filename.replace(/[^a-zA-Z0-9._-]/g, '_') };
    } catch (error) { this.emit({ error: message(error) }); return null; }
    finally { this.emit({ exporting: false }); }
  }
  async exportFocusMaster() {
    const image = this.state.images.find(item => item.id === this.state.selectedId);
    if (this.stackBusy || this.state.exporting || image?.kind !== 'focus') return null;
    this.emit({ exporting: true, error: null });
    try {
      const blob = await api.focusMaster(image.id);
      if (!this.recordCurrent(image)) return null;
      return { blob, filename: image.filename.replace(/[^a-zA-Z0-9._-]/g, '_') };
    } catch (error) { this.emit({ error: message(error) }); return null; }
    finally { this.emit({ exporting: false }); }
  }
  async exportNoiseMaster() {
    const image = this.state.images.find(item => item.id === this.state.selectedId);
    if (this.stackBusy || this.state.exporting || image?.kind !== 'noise') return null;
    this.emit({ exporting: true, error: null });
    try {
      const blob = await api.noiseMaster(image.id);
      if (!this.recordCurrent(image)) return null;
      return { blob, filename: image.filename.replace(/[^a-zA-Z0-9._-]/g, '_') };
    } catch (error) { this.emit({ error: message(error) }); return null; }
    finally { this.emit({ exporting: false }); }
  }
  async removeImages(targets: readonly ImageRecord[], replacementScope?: readonly string[]): Promise<RemovalResult | null> {
    if (this.disposed || this.stackBusy || this.state.loading || this.state.switching || this.state.importing || this.state.deleting || this.state.exporting || this.state.reviewBatch?.running) return null;
    if (!targets.length || targets.length > 200 || new Set(targets.map(image => image.id)).size !== targets.length) {
      this.emit({ error: 'Select 1–200 unique current photographs.' }); return null;
    }
    const frozen = structuredClone([...targets]);
    const scope = replacementScope === undefined ? [] : [...replacementScope];
    const reserved = new Map(frozen.map(image => [image.id, this.sessions.get(image.id)]));
    const current = (target: ImageRecord) => !this.disposed && this.sessions.get(target.id) === reserved.get(target.id)
      && this.state.images.some(image => image.id === target.id && image.filename === target.filename
        && image.created_at === target.created_at && recordToken(image) === recordToken(target) && image.source?.generation === target.source?.generation
        && image.source?.folder_id === target.source?.folder_id && image.source?.relative_path === target.source?.relative_path);
    const activeId = this.state.selectedId;
    const active = this.sessions.get(activeId ?? '');
    const activeWriter = active?.saving;
    const interruptedSave = this.saveTimer !== undefined || !!activeWriter;
    const interruptedPreview = this.state.previewBusy;
    const writers = [...this.sessions.values()].flatMap(session => session.saving ? [session.saving] : []);
    const result: RemovalResult = { removed: [], failed: [] };
    this.catalogRemoving = true;
    this.emit({ deleting: true });
    clearTimeout(this.saveTimer); this.saveTimer = undefined;
    this.invalidatePreview(); ++this.listEpoch;
    let activeOutcome: SaveOutcome | undefined;
    try {
      await Promise.all(writers); activeOutcome = await activeWriter;
      for (const target of frozen) {
        if (this.disposed) return null;
        let sent = false;
        try {
          if (!current(target)) throw new Error('The photograph was removed or replaced. Select the current record again.');
          const session = reserved.get(target.id);
          if (!session || session.blocked || session.saveFailed) throw new Error('Save failed. Recover this photograph’s edits explicitly before removal.');
          if (session.version !== session.savedVersion) {
            const attempted = structuredClone(session.present);
            const sequence = ++this.requestSequence;
            try {
              const saved = await api.save(target.id, attempted, { expected_record_token: session.token, expected_generation: session.generation ?? null, expected_adjustments: structuredClone(session.persisted) });
              if (!current(target) || saved.id !== target.id || recordToken(saved) !== session.token) throw new Error('The photograph was replaced while saving before removal.');
              session.savedVersion = session.version; session.saveFailed = false;
              session.persisted = structuredClone({ ...defaults(saved.kind), ...saved.adjustments });
              this.emit({ images: this.state.images.map(image => image.id === target.id ? this.mergeReview(saved, sequence) : image),
                ...(this.state.selectedId === target.id ? { saveStatus: 'Saved locally' } : {}) });
            } catch (error) {
              if (this.sessionCurrent(target.id, session)) {
                await this.recordWriteFailure(target.id, session, attempted, error);
                if (this.state.selectedId === target.id) this.emit({ saveStatus: 'Save failed' });
              }
              throw new Error(`Save failed before removal: ${message(error)} Recover edits explicitly; the photograph was not moved.`);
            }
          }
          if (!current(target)) throw new Error('The photograph was removed or replaced.');
          const pending = pendingRemovals().find(item => item.image_id === target.id && item.expected_record_token === recordToken(target));
          const request = pending ?? { removal_id: crypto.randomUUID(), image_id: target.id, filename: target.filename, expected_generation: target.source?.generation ?? '', expected_record_token: recordToken(target) };
          if (!pending) retainRemoval(request);
          sent = true;
          let status;
          if (pending) status = await trashApi.status(request.removal_id);
          else {
            try { status = await trashApi.remove(target.id, { removal_id: request.removal_id, expected_generation: request.expected_generation, expected_record_token: request.expected_record_token }); }
            catch (error) {
              const code = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
              const reason = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
              // A generic 404 may come from transport/routing, not a rejected move.
              const rejected = code >= 400 && code < 500 && code !== 404 && code !== 425
                || code === 507 && reason === 'receipt_capacity' || code === 503 && reason === 'recovery_overflow';
              if (rejected) { sent = false; finishRemoval(request.removal_id); throw error; }
              try { status = await trashApi.status(request.removal_id); } catch { throw error; }
            }
          }
          if (status.removal_id !== request.removal_id || status.image_id !== target.id) throw new Error('Removal receipt identity could not be verified.');
          if (status.state !== 'removed') throw new Error(`${status.state}: ${status.error ?? 'Removal is not confirmed. Check Recently removed status.'}`);
          try { finishRemoval(request.removal_id); }
          catch (error) { (result.warnings ??= []).push({ id: target.id, filename: target.filename, message: `Removal confirmed, but tracking cleanup failed. ${message(error)}` }); }
          if (this.disposed) return null;
          if (!current(target)) throw new Error('The photograph changed during removal. Check Catalog before retrying.');
          ++this.listEpoch;
          this.sessions.delete(target.id); this.reviews.delete(target.id);
          const thumbnails = { ...this.state.thumbnails }; delete thumbnails[target.id];
          const wasActive = this.state.selectedId === target.id;
          if (wasActive) this.selectionIntentionallyCleared = true;
          this.emit({ images: this.state.images.filter(image => image.id !== target.id), thumbnails,
            ...(wasActive ? { selectedId: null, adjustments: null, preview: null, previewFrame: null, previewBusy: false, previewError: null,
              canUndo: false, canRedo: false, before: false, previewBefore: false, saveStatus: 'No image selected' } : {}) });
          result.removed.push(target.id);
        } catch (error) {
          if (this.disposed) return null;
          const uncertain = sent;
          result.failed.push({ id: target.id, filename: target.filename, message: uncertain
            ? `Removal outcome unknown: ${message(error)} Check Catalog before retrying; removal will not be resent automatically.` : message(error) });
        }
      }
    } finally {
      this.catalogRemoving = false;
      if (!this.disposed) this.emit({ deleting: false });
    }
    if (this.disposed) return null;
    if (activeId && result.removed.includes(activeId)) {
      const index = scope.indexOf(activeId);
      const candidates = index < 0 ? [] : [...scope.slice(index + 1), ...scope.slice(0, index).reverse()];
      const replacement = candidates.find(id => this.state.images.some(image => image.id === id));
      if (replacement) await this.select(replacement);
    } else if (activeId && active && this.state.selectedId === activeId && this.sessionCurrent(activeId, active)) {
      // Resume only unfinished work; never retry failed writers or failed removals.
      if (interruptedSave && activeOutcome !== 'failed' && !active.blocked && active.version !== active.savedVersion
        && !result.failed.some(failure => failure.id === activeId)) {
        this.saveTimer = setTimeout(() => {
          this.saveTimer = undefined;
          if (!this.stackBusy && this.state.selectedId === activeId && this.sessionCurrent(activeId, active) && !active.blocked) void this.flush();
        }, 700);
      }
      if (interruptedPreview) void this.renderPreview();
    }
    return this.disposed ? null : result;
  }
  async removeSelected(replacementScope?: readonly string[]) {
    const image = this.state.images.find(item => item.id === this.state.selectedId);
    if (!image) return;
    const result = await this.removeImages([image], replacementScope ?? [image.id, ...this.state.images.filter(item => item.id !== image.id).map(item => item.id)]);
    if (result && !this.disposed) this.emit({ error: [...result.failed, ...result.warnings ?? []].map(item => `${item.filename}: ${item.message}`).join(' · ') || null });
  }
  async startHDR(request: HDRRequest) {
    if (this.stackBusy || this.state.loading || this.state.switching || this.state.importing || this.state.deleting || this.state.exporting) return;
    const validation = validateHDR(request, this.state.images);
    if (validation) { this.emit({ hdrError: validation }); return; }
    const epoch = ++this.hdrEpoch;
    this.emit({ hdrBusy: true, hdrJob: null, hdrError: null, hdrCancelling: false });
    this.invalidatePreview();
    if (!(await this.flush())) {
      if (epoch === this.hdrEpoch) this.emit({ hdrBusy: false, hdrError: 'Save your pending edits before merging HDR.' });
      if (epoch === this.hdrEpoch) await this.renderPreview();
      return;
    }
    if (epoch !== this.hdrEpoch) return;
    try {
      const job = await api.startHDR(request);
      if (epoch === this.hdrEpoch) await this.acceptHDRJob(job, epoch);
    } catch (error) {
      if (epoch === this.hdrEpoch) {
        // An accepted job remains authoritative even if fetching its result fails.
        if (this.state.hdrJob) {
          this.emit({ hdrError: `${message(error)} Retrying result retrieval…` });
          this.scheduleHDR(this.state.hdrJob.id, epoch);
        } else {
          this.emit({ hdrBusy: false, hdrError: message(error) });
          await this.renderPreview();
        }
      }
    }
  }
  async cancelHDR() {
    const job = this.state.hdrJob;
    if (!this.state.hdrBusy || this.state.hdrCancelling || !job || !['queued', 'running'].includes(job.status)) return;
    const epoch = ++this.hdrEpoch;
    clearTimeout(this.hdrTimer); this.hdrAbort?.abort();
    this.emit({ hdrCancelling: true, hdrError: null });
    try {
      const result = await api.cancelHDR(job.id);
      if (epoch === this.hdrEpoch) await this.acceptHDRJob(result, epoch);
    } catch (error) {
      if (epoch !== this.hdrEpoch) return;
      this.emit({ hdrCancelling: false, hdrError: `Cancellation not confirmed: ${message(error)}` });
      this.scheduleHDR(job.id, epoch);
    }
  }
  private scheduleHDR(id: string, epoch: number) {
    clearTimeout(this.hdrTimer);
    this.hdrTimer = setTimeout(() => { void this.pollHDR(id, epoch); }, 750);
  }
  private async pollHDR(id: string, epoch: number) {
    if (epoch !== this.hdrEpoch) return;
    this.hdrAbort = new AbortController();
    try {
      const job = await api.hdrJob(id, this.hdrAbort.signal);
      if (epoch === this.hdrEpoch) await this.acceptHDRJob(job, epoch);
    } catch (error) {
      if (epoch !== this.hdrEpoch) return;
      if (error && typeof error === 'object' && 'status' in error && error.status === 404) {
        rememberHDR(null);
        this.emit({ hdrBusy: false, hdrCancelling: false, hdrJob: null,
          hdrError: 'HDR job is no longer available. The server may have restarted. Refresh the library to check for a completed result, or start a new merge.' });
        if (this.state.loading) await this.load();
        else await this.renderPreview();
        return;
      }
      this.emit({ hdrError: `${message(error)} Retrying job status…` });
      this.scheduleHDR(id, epoch);
    }
  }
  private async acceptHDRJob(job: HDRJob, epoch: number) {
    if (epoch !== this.hdrEpoch) return;
    rememberHDR(job.id);
    this.emit({ hdrJob: job, hdrError: null });
    if (job.status === 'succeeded') {
      const restoringLibrary = this.state.loading;
      const requestSequence = ++this.requestSequence;
      const [response, health] = await Promise.all([api.list(), restoringLibrary ? api.health() : this.state.health]);
      if (epoch !== this.hdrEpoch) return;
      const images = response.map(image => this.mergeReview(image, requestSequence));
      const image = images.find((item) => item.id === job.result_id);
      if (!image || image.kind !== 'hdr') throw new Error('The HDR result is not available in the library yet.');
      rememberHDR(null);
      const adjustments = { ...defaults('hdr'), ...image.adjustments };
      if (restoringLibrary) this.restoreSessions(images);
      this.sessions.set(image.id, { token: recordToken(image), generation: image.source?.generation, persisted: structuredClone({ ...defaults(image.kind), ...image.adjustments }), present: adjustments, past: [], future: [], version: 0, savedVersion: 0 });
      this.invalidatePreview();
      this.emit({ images: [image, ...(restoringLibrary ? images : this.state.images).filter((item) => item.id !== image.id)], selectedId: image.id,
        adjustments, health, loading: false, hdrBusy: false, hdrCancelling: false, before: false, preview: null, previewFrame: null, canUndo: false, canRedo: false, saveStatus: 'Saved locally' });
      await this.renderPreview();
    } else if (job.status === 'failed' || job.status === 'cancelled') {
      rememberHDR(null);
      this.emit({ hdrBusy: false, hdrCancelling: false, hdrError: job.error });
      if (this.state.loading) await this.load();
      else await this.renderPreview();
    } else this.scheduleHDR(job.id, epoch);
  }
  async startFocus(request: FocusRequest) {
    if (this.stackBusy || this.state.loading || this.state.switching || this.state.importing || this.state.deleting || this.state.exporting) return;
    const validation = validateFocus(request, this.state.images);
    if (validation) { this.emit({ focusError: validation }); return; }
    const epoch = ++this.focusEpoch;
    this.emit({ focusBusy: true, focusJob: null, focusError: null, focusCancelling: false });
    this.invalidatePreview();
    if (!(await this.flush())) {
      if (epoch === this.focusEpoch) this.emit({ focusBusy: false, focusError: 'Save your pending edits before focus stacking.' });
      if (epoch === this.focusEpoch) await this.renderPreview();
      return;
    }
    if (epoch !== this.focusEpoch) return;
    try {
      const job = await api.startFocus(request);
      if (epoch === this.focusEpoch) await this.acceptFocusJob(job, epoch);
    } catch (error) {
      if (epoch === this.focusEpoch) {
        // An accepted job remains authoritative even if fetching its result fails.
        if (this.state.focusJob) {
          this.emit({ focusError: `${message(error)} Retrying result retrieval…` });
          this.scheduleFocus(this.state.focusJob.id, epoch);
        } else {
          this.emit({ focusBusy: false, focusError: message(error) });
          await this.renderPreview();
        }
      }
    }
  }
  async cancelFocus() {
    const job = this.state.focusJob;
    if (!this.state.focusBusy || this.state.focusCancelling || !job || !['queued', 'running'].includes(job.status)) return;
    const epoch = ++this.focusEpoch;
    clearTimeout(this.focusTimer); this.focusAbort?.abort();
    this.emit({ focusCancelling: true, focusError: null });
    try {
      const result = await api.cancelFocus(job.id);
      if (epoch === this.focusEpoch) await this.acceptFocusJob(result, epoch);
    } catch (error) {
      if (epoch !== this.focusEpoch) return;
      this.emit({ focusCancelling: false, focusError: `Cancellation not confirmed: ${message(error)}` });
      this.scheduleFocus(job.id, epoch);
    }
  }
  private scheduleFocus(id: string, epoch: number) {
    clearTimeout(this.focusTimer);
    this.focusTimer = setTimeout(() => { void this.pollFocus(id, epoch); }, 750);
  }
  private async pollFocus(id: string, epoch: number) {
    if (epoch !== this.focusEpoch) return;
    this.focusAbort = new AbortController();
    try {
      const job = await api.focusJob(id, this.focusAbort.signal);
      if (epoch === this.focusEpoch) await this.acceptFocusJob(job, epoch);
    } catch (error) {
      if (epoch !== this.focusEpoch) return;
      if (error && typeof error === 'object' && 'status' in error && error.status === 404) {
        rememberFocus(null);
        this.emit({ focusBusy: false, focusCancelling: false, focusJob: null,
          focusError: 'Focus job is no longer available. The server may have restarted. Refresh the library to check for a completed result, or start a new merge.' });
        if (this.state.loading) await this.load();
        else await this.renderPreview();
        return;
      }
      this.emit({ focusError: `${message(error)} Retrying job status…` });
      this.scheduleFocus(id, epoch);
    }
  }
  private async acceptFocusJob(job: FocusJob, epoch: number) {
    if (epoch !== this.focusEpoch) return;
    rememberFocus(job.id);
    this.emit({ focusJob: job, focusError: null });
    if (job.status === 'succeeded') {
      const restoringLibrary = this.state.loading;
      const requestSequence = ++this.requestSequence;
      const [response, health] = await Promise.all([api.list(), restoringLibrary ? api.health() : this.state.health]);
      if (epoch !== this.focusEpoch) return;
      const images = response.map(image => this.mergeReview(image, requestSequence));
      const image = images.find((item) => item.id === job.result_id);
      if (!image || image.kind !== 'focus') throw new Error('The focus result is not available in the library yet.');
      rememberFocus(null);
      const adjustments = { ...defaults('focus'), ...image.adjustments };
      if (restoringLibrary) this.restoreSessions(images);
      this.sessions.set(image.id, { token: recordToken(image), generation: image.source?.generation, persisted: structuredClone({ ...defaults(image.kind), ...image.adjustments }), present: adjustments, past: [], future: [], version: 0, savedVersion: 0 });
      this.invalidatePreview();
      this.emit({ images: [image, ...(restoringLibrary ? images : this.state.images).filter((item) => item.id !== image.id)], selectedId: image.id,
        adjustments, health, loading: false, focusBusy: false, focusCancelling: false, before: false, preview: null, previewFrame: null, canUndo: false, canRedo: false, saveStatus: 'Saved locally' });
      await this.renderPreview();
    } else if (job.status === 'failed' || job.status === 'cancelled') {
      rememberFocus(null);
      this.emit({ focusBusy: false, focusCancelling: false, focusError: job.error });
      if (this.state.loading) await this.load();
      else await this.renderPreview();
    } else this.scheduleFocus(job.id, epoch);
  }

  async startNoise(request: NoiseRequest) {
    if (this.stackBusy || this.state.loading || this.state.switching || this.state.importing || this.state.deleting || this.state.exporting) return;
    const validation = validateNoise(request, this.state.images);
    if (validation) { this.emit({ noiseError: validation }); return; }
    const epoch = ++this.noiseEpoch;
    this.emit({ noiseBusy: true, noiseJob: null, noiseError: null, noiseCancelling: false });
    this.invalidatePreview();
    if (!(await this.flush())) {
      if (epoch === this.noiseEpoch) this.emit({ noiseBusy: false, noiseError: 'Save your pending edits before noise stacking.' });
      if (epoch === this.noiseEpoch) await this.renderPreview();
      return;
    }
    if (epoch !== this.noiseEpoch) return;
    try {
      const job = await api.startNoise(request);
      if (epoch === this.noiseEpoch) await this.acceptNoiseJob(job, epoch);
    } catch (error) {
      if (epoch !== this.noiseEpoch) return;
      if (this.state.noiseJob) {
        this.emit({ noiseError: `${message(error)} Retrying result retrieval…` });
        this.scheduleNoise(this.state.noiseJob.id, epoch);
      } else {
        this.emit({ noiseBusy: false, noiseError: message(error) });
        await this.renderPreview();
      }
    }
  }
  async cancelNoise() {
    const job = this.state.noiseJob;
    if (!this.state.noiseBusy || this.state.noiseCancelling || !job || !['queued', 'running'].includes(job.status)) return;
    const epoch = ++this.noiseEpoch;
    clearTimeout(this.noiseTimer); this.noiseAbort?.abort();
    this.emit({ noiseCancelling: true, noiseError: null });
    try {
      const result = await api.cancelNoise(job.id);
      if (epoch === this.noiseEpoch) await this.acceptNoiseJob(result, epoch);
    } catch (error) {
      if (epoch !== this.noiseEpoch) return;
      this.emit({ noiseCancelling: false, noiseError: `Cancellation not confirmed: ${message(error)}` });
      this.scheduleNoise(job.id, epoch);
    }
  }
  private scheduleNoise(id: string, epoch: number) {
    clearTimeout(this.noiseTimer);
    this.noiseTimer = setTimeout(() => { void this.pollNoise(id, epoch); }, 750);
  }
  private async pollNoise(id: string, epoch: number) {
    if (epoch !== this.noiseEpoch) return;
    this.noiseAbort = new AbortController();
    try {
      const job = await api.noiseJob(id, this.noiseAbort.signal);
      if (epoch === this.noiseEpoch) await this.acceptNoiseJob(job, epoch);
    } catch (error) {
      if (epoch !== this.noiseEpoch) return;
      if (error && typeof error === 'object' && 'status' in error && error.status === 404) {
        rememberNoise(null);
        this.emit({ noiseBusy: false, noiseCancelling: false, noiseJob: null,
          noiseError: 'Noise job is no longer available. The server may have restarted. Refresh the library to check for a completed result, or start a new stack.' });
        if (this.state.loading) await this.load();
        else await this.renderPreview();
        return;
      }
      this.emit({ noiseError: `${message(error)} Retrying job status…` });
      this.scheduleNoise(id, epoch);
    }
  }
  private async acceptNoiseJob(job: NoiseJob, epoch: number) {
    if (epoch !== this.noiseEpoch) return;
    rememberNoise(job.id);
    this.emit({ noiseJob: job, noiseError: null });
    if (job.status === 'succeeded') {
      const restoringLibrary = this.state.loading;
      const requestSequence = ++this.requestSequence;
      const [response, health] = await Promise.all([api.list(), restoringLibrary ? api.health() : this.state.health]);
      if (epoch !== this.noiseEpoch) return;
      const images = response.map(image => this.mergeReview(image, requestSequence));
      if (restoringLibrary) this.restoreSessions(images);
      const image = images.find(item => item.id === job.result_id);
      if (!image || image.kind !== 'noise') throw new Error('The noise result is not available in the library yet.');
      rememberNoise(null);
      const adjustments = { ...defaults('noise'), ...image.adjustments };
      this.sessions.set(image.id, { token: recordToken(image), generation: image.source?.generation, persisted: structuredClone({ ...defaults(image.kind), ...image.adjustments }), present: adjustments, past: [], future: [], version: 0, savedVersion: 0 });
      this.invalidatePreview();
      this.emit({ images: [image, ...(restoringLibrary ? images : this.state.images).filter(item => item.id !== image.id)], selectedId: image.id,
        adjustments, health, loading: false, noiseBusy: false, noiseCancelling: false, before: false, preview: null, previewFrame: null, canUndo: false, canRedo: false, saveStatus: 'Saved locally' });
      await this.renderPreview();
    } else if (job.status === 'failed' || job.status === 'cancelled') {
      rememberNoise(null);
      this.emit({ noiseBusy: false, noiseCancelling: false, noiseError: job.error });
      if (this.state.loading) await this.load();
      else await this.renderPreview();
    } else this.scheduleNoise(job.id, epoch);
  }

  dismissError() { this.emit({ error: null }); }
  hasUnsaved() { return [...this.sessions.values()].some((session) => session.version !== session.savedVersion || !!session.blocked); }
  async setBefore(before: boolean) {
    if (this.stackBusy || !this.state.selectedId || this.state.switching) return;
    this.emit({ before });
    await this.renderPreview();
  }
  private invalidatePreview() {
    this.previewEpoch++;
    this.previewAbort?.abort();
    clearTimeout(this.previewTimer);
  }
  // Pause background Develop rendering while a read-only workspace owns native work.
  // Keep its display/session and normal save timer intact; returning only resumes unfinished work.
  pausePreview() {
    ++this.previewPauses;
    this.invalidatePreview();
    let released = false;
    return (resume = true) => {
      if (released) return;
      released = true;
      --this.previewPauses;
      if (resume && !this.previewPauses && !this.disposed && !this.state.loading && !this.stackBusy
        && (this.state.previewBusy || !this.state.preview)) void this.renderPreview();
    };
  }
  retryPreview() { if (!this.stackBusy) return this.renderPreview(); }
  private async renderPreview() {
    if (this.previewPauses || this.disposed || this.state.deleting) return;
    const { selectedId, adjustments } = this.state;
    if (!selectedId || !adjustments) return;
    const session = this.sessions.get(selectedId);
    if (!session || !this.sessionCurrent(selectedId, session)) return;
    this.invalidatePreview();
    const epoch = this.previewEpoch;
    const current = () => epoch === this.previewEpoch && this.state.selectedId === selectedId && this.sessionCurrent(selectedId, session);
    this.previewAbort = new AbortController();
    this.emit({ previewBusy: true, previewError: null });
    try {
      const before = this.state.before;
      const effective = before ? defaults(this.state.images.find((image) => image.id === selectedId)?.kind) : adjustments;
      // Capture provenance before awaiting; pending/failed renders retain the old snapshot.
      const previewFrame = structuredClone(effective.frame ?? identityFrame());
      const preview = await api.preview(selectedId, effective, this.previewAbort.signal);
      if (current()) {
        // Reuse visited previews in the filmstrip, without extra server processing.
        const thumbnails = before ? this.state.thumbnails : Object.fromEntries([...Object.entries(this.state.thumbnails).filter(([id]) => id !== selectedId).slice(-23), [selectedId, preview.image]]);
        this.emit({ preview, previewFrame, previewBefore: before, thumbnails, previewBusy: false });
      }
    } catch (error) {
      if (current()) this.emit({ previewBusy: false, previewError: message(error) });
    }
  }
  dispose() { ++this.exportEpoch; ++this.exportCaptureEpoch; clearTimeout(this.exportTimer); this.exportAbort?.abort(); this.folderActivationAbort?.abort(); this.disposed = true; this.noiseEpoch++; clearTimeout(this.noiseTimer); this.noiseAbort?.abort(); this.focusEpoch++; clearTimeout(this.focusTimer); this.focusAbort?.abort(); this.hdrEpoch++; clearTimeout(this.hdrTimer); this.hdrAbort?.abort(); this.listEpoch++; clearTimeout(this.saveTimer); this.invalidatePreview(); this.listeners.clear(); }
}
