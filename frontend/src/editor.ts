import { api } from './api';
import { validateHDR } from './hdr';
import { validateFocus } from './focus';
import { defaults, type Adjustments, type Health, type FocusJob, type FocusRequest, type HDRJob, type HDRRequest, type ImageRecord, type Preview } from './types';

export interface EditorState {
  focusJob: FocusJob | null; focusBusy: boolean; focusError: string | null; focusCancelling: boolean;
  hdrJob: HDRJob | null; hdrBusy: boolean; hdrError: string | null; hdrCancelling: boolean;
  images: ImageRecord[]; selectedId: string | null; adjustments: Adjustments | null;
  preview: Preview | null; previewBusy: boolean; previewError: string | null; previewBefore: boolean; thumbnails: Record<string, string>; loading: boolean; health: Health | null;
  error: string | null; saveStatus: string; canUndo: boolean; canRedo: boolean; switching: boolean; before: boolean; importing: string | null; exporting: boolean; deleting: boolean;
}
interface Session { present: Adjustments; past: Adjustments[]; future: Adjustments[]; version: number; savedVersion: number; saving?: Promise<boolean> }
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
const message = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';
export class Editor {
  private state: EditorState = { focusJob: null, focusBusy: false, focusError: null, focusCancelling: false, hdrJob: null, hdrBusy: false, hdrError: null, hdrCancelling: false, images: [], selectedId: null, adjustments: null, preview: null, previewBusy: false, previewError: null, previewBefore: false, thumbnails: {}, loading: true, health: null, error: null, saveStatus: 'No image selected', canUndo: false, canRedo: false, switching: false, before: false, importing: null, exporting: false, deleting: false };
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
  private previewEpoch = 0;
  private previewAbort?: AbortController;
  private listeners = new Set<() => void>();
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private emit(patch: Partial<EditorState>) { this.state = { ...this.state, ...patch }; this.listeners.forEach((listener) => listener()); }

  async load() {
    if (this.state.focusBusy || this.state.hdrBusy) return;
    const epoch = ++this.listEpoch;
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
      const [images, health] = await Promise.all([api.list(), api.health()]);
      if (epoch !== this.listEpoch) return;
      this.restoreSessions(images);
      // A reconnect must not replace an active edit session with a stale server snapshot.
      const current = this.state.images.find((image) => image.id === this.state.selectedId);
      if (current && !images.some((image) => image.id === current.id)) images.unshift(current);
      this.emit({ images, health, loading: false });
      if (!this.state.selectedId && images[0]) {
        const image = images[0];
        this.emit({ selectedId: image.id, adjustments: this.sessions.get(image.id)!.present, saveStatus: 'Saved locally' });
        await this.renderPreview();
      } else if (this.state.selectedId && (!this.state.preview || this.state.previewError)) {
        await this.renderPreview();
      }
    } catch (error) { if (epoch === this.listEpoch) this.emit({ loading: false, error: message(error) }); }
  }
  private restoreSessions(images: ImageRecord[]) {
    for (const image of images) {
      if (!this.sessions.has(image.id)) this.sessions.set(image.id, { present: { ...defaults(image.kind), ...image.adjustments }, past: [], future: [], version: 0, savedVersion: 0 });
    }
  }
  change(patch: Partial<Adjustments>) {
    const session = this.sessions.get(this.state.selectedId ?? '');
    if (!session || this.state.focusBusy || this.state.hdrBusy || this.state.switching || this.state.before) return;
    const next = { ...session.present, ...patch };
    if (JSON.stringify(next) === JSON.stringify(session.present)) return;
    session.past = [...session.past.slice(-99), session.present]; session.future = []; session.present = next;
    this.edited(session);
  }
  undo() {
    if (this.state.focusBusy || this.state.hdrBusy) return;
    const session = this.sessions.get(this.state.selectedId ?? '');
    if (!session?.past.length) return;
    session.future.unshift(session.present); session.present = session.past.pop()!;
    this.edited(session);
  }
  redo() {
    if (this.state.focusBusy || this.state.hdrBusy) return;
    const session = this.sessions.get(this.state.selectedId ?? '');
    if (!session?.future.length) return;
    session.past.push(session.present); session.present = session.future.shift()!;
    this.edited(session);
  }
  reset() { this.change(defaults(this.state.images.find((image) => image.id === this.state.selectedId)?.kind)); }
  private edited(session: Session) {
    session.version++;
    this.invalidatePreview();
    this.emit({ adjustments: session.present, canUndo: !!session.past.length, canRedo: !!session.future.length, saveStatus: 'Unsaved changes', previewBusy: true });
    clearTimeout(this.previewTimer); clearTimeout(this.saveTimer);
    this.previewTimer = setTimeout(() => { void this.renderPreview(); }, 250);
    this.saveTimer = setTimeout(() => { void this.flush(); }, 700);
  }
  async flush(): Promise<boolean> {
    clearTimeout(this.saveTimer);
    const id = this.state.selectedId;
    const session = this.sessions.get(id ?? '');
    if (!id || !session) return true;
    if (session.saving) return session.saving;
    if (session.savedVersion === session.version) return true;
    session.saving = (async () => {
      this.emit({ saveStatus: 'Saving…' });
      try {
        // A single writer drains to the latest revision; never send concurrent PUTs.
        while (session.savedVersion !== session.version) {
          const version = session.version;
          const image = await api.save(id, session.present);
          session.savedVersion = version;
          this.emit({ images: this.state.images.map((item) => item.id === id ? image : item) });
        }
        if (this.state.selectedId === id) this.emit({ saveStatus: 'Saved locally' });
        return true;
      } catch (error) {
        if (this.state.selectedId === id) this.emit({ saveStatus: 'Save failed', error: message(error) });
        return false;
      } finally { session.saving = undefined; }
    })();
    return session.saving;
  }
  async select(id: string): Promise<void> {
    if (this.state.focusBusy || this.state.hdrBusy || this.state.switching || id === this.state.selectedId || !this.sessions.has(id)) return;
    this.emit({ switching: true });
    if (!(await this.flush())) { this.emit({ switching: false }); return; }
    this.invalidatePreview();
    const session = this.sessions.get(id)!;
    this.emit({ selectedId: id, adjustments: session.present, preview: null, switching: false, before: false,
      canUndo: !!session.past.length, canRedo: !!session.future.length, saveStatus: 'Saved locally', error: null });
    await this.renderPreview();
  }
  async importFiles(files: File[]) {
    if (this.state.focusBusy || this.state.hdrBusy || !files.length || this.state.importing || this.state.switching) return;
    this.emit({ importing: 'Preparing import…', error: null });
    if (!(await this.flush())) { this.emit({ importing: null }); return; }
    ++this.listEpoch;
    const errors: string[] = [];
    let first: string | null = null;
    for (const [index, file] of files.entries()) {
      this.emit({ importing: `Importing ${index + 1} of ${files.length} · ${file.name}`, loading: false });
      try {
        if (file.size > 64 * 1024 * 1024) throw new Error('File exceeds the 64 MiB import limit.');
        const image = await api.import(file);
        this.sessions.set(image.id, { present: { ...defaults(image.kind), ...image.adjustments }, past: [], future: [], version: 0, savedVersion: 0 });
        this.emit({ images: [image, ...this.state.images.filter((item) => item.id !== image.id)] });
        first ??= image.id;
      } catch (error) { errors.push(`${file.name}: ${message(error)}`); }
    }
    this.emit({ importing: null });
    if (first) await this.select(first);
    if (errors.length) this.emit({ error: errors.join(' · ') });
  }
  async exportImage(format: 'jpeg' | 'png', quality: number) {
    const { selectedId, adjustments } = this.state;
    if (this.state.focusBusy || this.state.hdrBusy || !selectedId || !adjustments || this.state.exporting) return null;
    const image = this.state.images.find((item) => item.id === selectedId)!;
    this.emit({ exporting: true, error: null });
    try {
      const blob = await api.export(selectedId, adjustments, format, quality);
      const stem = image.filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'photo';
      return { blob, filename: `${stem}-edited.${format === 'jpeg' ? 'jpg' : 'png'}` };
    } catch (error) { this.emit({ error: message(error) }); return null; }
    finally { this.emit({ exporting: false }); }
  }
  async exportHDRMaster() {
    const image = this.state.images.find((item) => item.id === this.state.selectedId);
    if (this.state.focusBusy || this.state.hdrBusy || this.state.exporting || image?.kind !== 'hdr') return null;
    this.emit({ exporting: true, error: null });
    try {
      const blob = await api.hdrMaster(image.id);
      return { blob, filename: image.filename.replace(/[^a-zA-Z0-9._-]/g, '_') };
    } catch (error) { this.emit({ error: message(error) }); return null; }
    finally { this.emit({ exporting: false }); }
  }
  async exportFocusMaster() {
    const image = this.state.images.find(item => item.id === this.state.selectedId);
    if (this.state.focusBusy || this.state.hdrBusy || this.state.exporting || image?.kind !== 'focus') return null;
    this.emit({ exporting: true, error: null });
    try {
      const blob = await api.focusMaster(image.id);
      return { blob, filename: image.filename.replace(/[^a-zA-Z0-9._-]/g, '_') };
    } catch (error) { this.emit({ error: message(error) }); return null; }
    finally { this.emit({ exporting: false }); }
  }
  async removeSelected() {
    const id = this.state.selectedId;
    if (this.state.focusBusy || this.state.hdrBusy || !id || this.state.deleting || this.state.switching) return;
    this.emit({ deleting: true, error: null });
    clearTimeout(this.saveTimer);
    this.invalidatePreview();
    ++this.listEpoch;
    try {
      // Allow any in-flight write to settle before deleting its target.
      await this.sessions.get(id)?.saving;
      await api.remove(id);
      this.sessions.delete(id);
      const images = this.state.images.filter((item) => item.id !== id);
      this.emit({ images, selectedId: null, adjustments: null, preview: null, previewBusy: false,
        canUndo: false, canRedo: false, before: false, saveStatus: 'No image selected' });
      if (images[0]) await this.select(images[0].id);
    } catch (error) { this.emit({ error: message(error), previewBusy: false }); }
    finally { this.emit({ deleting: false }); }
  }
  async startHDR(request: HDRRequest) {
    if (this.state.focusBusy || this.state.hdrBusy || this.state.loading || this.state.switching || this.state.importing || this.state.deleting || this.state.exporting) return;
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
      const [images, health] = await Promise.all([api.list(), restoringLibrary ? api.health() : this.state.health]);
      if (epoch !== this.hdrEpoch) return;
      const image = images.find((item) => item.id === job.result_id);
      if (!image || image.kind !== 'hdr') throw new Error('The HDR result is not available in the library yet.');
      rememberHDR(null);
      const adjustments = { ...defaults('hdr'), ...image.adjustments };
      if (restoringLibrary) this.restoreSessions(images);
      this.sessions.set(image.id, { present: adjustments, past: [], future: [], version: 0, savedVersion: 0 });
      this.invalidatePreview();
      this.emit({ images: [image, ...(restoringLibrary ? images : this.state.images).filter((item) => item.id !== image.id)], selectedId: image.id,
        adjustments, health, loading: false, hdrBusy: false, hdrCancelling: false, before: false, preview: null, canUndo: false, canRedo: false, saveStatus: 'Saved locally' });
      await this.renderPreview();
    } else if (job.status === 'failed' || job.status === 'cancelled') {
      rememberHDR(null);
      this.emit({ hdrBusy: false, hdrCancelling: false, hdrError: job.error });
      if (this.state.loading) await this.load();
      else await this.renderPreview();
    } else this.scheduleHDR(job.id, epoch);
  }
  async startFocus(request: FocusRequest) {
    if (this.state.hdrBusy || this.state.focusBusy || this.state.loading || this.state.switching || this.state.importing || this.state.deleting || this.state.exporting) return;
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
      const [images, health] = await Promise.all([api.list(), restoringLibrary ? api.health() : this.state.health]);
      if (epoch !== this.focusEpoch) return;
      const image = images.find((item) => item.id === job.result_id);
      if (!image || image.kind !== 'focus') throw new Error('The focus result is not available in the library yet.');
      rememberFocus(null);
      const adjustments = { ...defaults('focus'), ...image.adjustments };
      if (restoringLibrary) this.restoreSessions(images);
      this.sessions.set(image.id, { present: adjustments, past: [], future: [], version: 0, savedVersion: 0 });
      this.invalidatePreview();
      this.emit({ images: [image, ...(restoringLibrary ? images : this.state.images).filter((item) => item.id !== image.id)], selectedId: image.id,
        adjustments, health, loading: false, focusBusy: false, focusCancelling: false, before: false, preview: null, canUndo: false, canRedo: false, saveStatus: 'Saved locally' });
      await this.renderPreview();
    } else if (job.status === 'failed' || job.status === 'cancelled') {
      rememberFocus(null);
      this.emit({ focusBusy: false, focusCancelling: false, focusError: job.error });
      if (this.state.loading) await this.load();
      else await this.renderPreview();
    } else this.scheduleFocus(job.id, epoch);
  }

  dismissError() { this.emit({ error: null }); }
  hasUnsaved() { return [...this.sessions.values()].some((session) => session.version !== session.savedVersion); }
  async setBefore(before: boolean) {
    if (this.state.focusBusy || this.state.hdrBusy || !this.state.selectedId || this.state.switching) return;
    this.emit({ before });
    await this.renderPreview();
  }
  private invalidatePreview() {
    this.previewEpoch++;
    this.previewAbort?.abort();
    clearTimeout(this.previewTimer);
  }
  retryPreview() { if (!this.state.hdrBusy && !this.state.focusBusy) return this.renderPreview(); }
  private async renderPreview() {
    const { selectedId, adjustments } = this.state;
    if (!selectedId || !adjustments) return;
    this.invalidatePreview();
    const epoch = this.previewEpoch;
    this.previewAbort = new AbortController();
    this.emit({ previewBusy: true, previewError: null });
    try {
      const before = this.state.before;
      const preview = await api.preview(selectedId, before ? defaults(this.state.images.find((image) => image.id === selectedId)?.kind) : adjustments, this.previewAbort.signal);
      if (epoch === this.previewEpoch) {
        // Reuse visited previews in the filmstrip, without extra server processing.
        const thumbnails = before ? this.state.thumbnails : Object.fromEntries([...Object.entries(this.state.thumbnails).filter(([id]) => id !== selectedId).slice(-23), [selectedId, preview.image]]);
        this.emit({ preview, previewBefore: before, thumbnails, previewBusy: false });
      }
    } catch (error) {
      if (epoch === this.previewEpoch) this.emit({ previewBusy: false, previewError: message(error) });
    }
  }
  dispose() { this.focusEpoch++; clearTimeout(this.focusTimer); this.focusAbort?.abort(); this.hdrEpoch++; clearTimeout(this.hdrTimer); this.hdrAbort?.abort(); this.listEpoch++; clearTimeout(this.saveTimer); this.invalidatePreview(); this.listeners.clear(); }
}
