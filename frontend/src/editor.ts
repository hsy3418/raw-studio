import { api } from './api';
import { defaults, type Adjustments, type Health, type ImageRecord, type Preview } from './types';

export interface EditorState {
  images: ImageRecord[]; selectedId: string | null; adjustments: Adjustments | null;
  preview: Preview | null; previewBusy: boolean; previewError: string | null; previewBefore: boolean; thumbnails: Record<string, string>; loading: boolean; health: Health | null;
  error: string | null; saveStatus: string; canUndo: boolean; canRedo: boolean; switching: boolean; before: boolean; importing: string | null; exporting: boolean; deleting: boolean;
}
interface Session { present: Adjustments; past: Adjustments[]; future: Adjustments[]; version: number; savedVersion: number; saving?: Promise<boolean> }
const message = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';
export class Editor {
  private state: EditorState = { images: [], selectedId: null, adjustments: null, preview: null, previewBusy: false, previewError: null, previewBefore: false, thumbnails: {}, loading: true, health: null, error: null, saveStatus: 'No image selected', canUndo: false, canRedo: false, switching: false, before: false, importing: null, exporting: false, deleting: false };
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
    const epoch = ++this.listEpoch;
    this.emit({ loading: true, error: null });
    try {
      const [images, health] = await Promise.all([api.list(), api.health()]);
      if (epoch !== this.listEpoch) return;
      for (const image of images) {
        if (!this.sessions.has(image.id)) this.sessions.set(image.id, { present: image.adjustments, past: [], future: [], version: 0, savedVersion: 0 });
      }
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
  change(patch: Partial<Adjustments>) {
    const session = this.sessions.get(this.state.selectedId ?? '');
    if (!session || this.state.switching || this.state.before) return;
    const next = { ...session.present, ...patch };
    if (JSON.stringify(next) === JSON.stringify(session.present)) return;
    session.past = [...session.past.slice(-99), session.present]; session.future = []; session.present = next;
    this.edited(session);
  }
  undo() {
    const session = this.sessions.get(this.state.selectedId ?? '');
    if (!session?.past.length) return;
    session.future.unshift(session.present); session.present = session.past.pop()!;
    this.edited(session);
  }
  redo() {
    const session = this.sessions.get(this.state.selectedId ?? '');
    if (!session?.future.length) return;
    session.past.push(session.present); session.present = session.future.shift()!;
    this.edited(session);
  }
  reset() { this.change(defaults()); }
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
    if (this.state.switching || id === this.state.selectedId || !this.sessions.has(id)) return;
    this.emit({ switching: true });
    if (!(await this.flush())) { this.emit({ switching: false }); return; }
    this.invalidatePreview();
    const session = this.sessions.get(id)!;
    this.emit({ selectedId: id, adjustments: session.present, preview: null, switching: false, before: false,
      canUndo: !!session.past.length, canRedo: !!session.future.length, saveStatus: 'Saved locally', error: null });
    await this.renderPreview();
  }
  async importFiles(files: File[]) {
    if (!files.length || this.state.importing || this.state.switching) return;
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
        this.sessions.set(image.id, { present: image.adjustments, past: [], future: [], version: 0, savedVersion: 0 });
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
    if (!selectedId || !adjustments || this.state.exporting) return null;
    const image = this.state.images.find((item) => item.id === selectedId)!;
    this.emit({ exporting: true, error: null });
    try {
      const blob = await api.export(selectedId, adjustments, format, quality);
      const stem = image.filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'photo';
      return { blob, filename: `${stem}-edited.${format === 'jpeg' ? 'jpg' : 'png'}` };
    } catch (error) { this.emit({ error: message(error) }); return null; }
    finally { this.emit({ exporting: false }); }
  }
  async removeSelected() {
    const id = this.state.selectedId;
    if (!id || this.state.deleting || this.state.switching) return;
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
  dismissError() { this.emit({ error: null }); }
  hasUnsaved() { return [...this.sessions.values()].some((session) => session.version !== session.savedVersion); }
  async setBefore(before: boolean) {
    if (!this.state.selectedId || this.state.switching) return;
    this.emit({ before });
    await this.renderPreview();
  }
  private invalidatePreview() {
    this.previewEpoch++;
    this.previewAbort?.abort();
    clearTimeout(this.previewTimer);
  }
  retryPreview() { return this.renderPreview(); }
  private async renderPreview() {
    const { selectedId, adjustments } = this.state;
    if (!selectedId || !adjustments) return;
    this.invalidatePreview();
    const epoch = this.previewEpoch;
    this.previewAbort = new AbortController();
    this.emit({ previewBusy: true, previewError: null });
    try {
      const before = this.state.before;
      const preview = await api.preview(selectedId, before ? defaults() : adjustments, this.previewAbort.signal);
      if (epoch === this.previewEpoch) {
        // Reuse visited previews in the filmstrip, without extra server processing.
        const thumbnails = before ? this.state.thumbnails : Object.fromEntries([...Object.entries(this.state.thumbnails).filter(([id]) => id !== selectedId).slice(-23), [selectedId, preview.image]]);
        this.emit({ preview, previewBefore: before, thumbnails, previewBusy: false });
      }
    } catch (error) {
      if (epoch === this.previewEpoch) this.emit({ previewBusy: false, previewError: message(error) });
    }
  }
  dispose() { this.listEpoch++; clearTimeout(this.saveTimer); this.invalidatePreview(); this.listeners.clear(); }
}
