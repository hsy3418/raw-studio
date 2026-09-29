import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { emptySelection, mergeEligibility, reconcileSelection, selectPhotograph, type LibrarySelection, type SelectionGesture } from './library-selection';
import { queryCatalog } from './library-query';
import { EditReuseMenu } from './EditReuseMenu';
import { EditTransferDialog } from './EditTransferDialog';
import { PresetDialog } from './PresetDialog';
import type { EditTarget, EditTransfer } from './edit-transfer';
import { Editor, type EditorState, type ImportResult, type ImportCopyChoice, type RemovalResult } from './editor';
import { RecentlyRemoved } from './RecentlyRemoved';
import { ImportResults } from './ImportResults';
import { Library, PAGE_SIZE } from './Library';
import { Comparison } from './Comparison';
import { isComparisonEscape } from './comparison-keyboard';
import type { ComparisonItem } from './comparison-types';
import { FolderBrowser } from './FolderBrowser';
import { readFolderView, saveFolderView } from './folder-state';
import { readLibraryView, saveLibraryView, type LibraryView } from './library-state';
import { Controls } from './Controls';
import { LensControls } from './LensControls';
import { DetailControls } from './DetailControls';
import { Filmstrip } from './Filmstrip';
import { MergeMenu } from './MergeMenu';
import './Workspace.css';
import { Histogram } from './Histogram';
import { CurveEditor } from './CurveEditor';
import { Dialog } from './Dialog';
import { HDRDialog } from './HDRDialog';
import { FocusDialog } from './FocusDialog';
import { NoiseDialog } from './NoiseDialog';
import { NoiseProvenance } from './NoiseProvenance';
import { ExportDialog } from './ExportDialog';
import { ExportProgress } from './ExportProgress';
import { PhotoViewer } from './PhotoViewer';
import { recordToken, defaults, type ImageRecord, type ReviewPatch } from './types';
import { api } from './api';
import { FrameDialog } from './FrameDialog';
import { LinearGradientDialog } from './LinearGradientDialog';
import { WhiteBalanceDialog } from './WhiteBalanceDialog';
import { frameDimensions } from './frame';

// Identity excludes saved adjustments/review: saving the same original is not replacement.
function comparisonIdentity(image: ImageRecord) {
  return JSON.stringify([image.id, recordToken(image), image.source, image.kind, image.created_at, image.filename, image.width, image.height, image.is_raw, image.hdr, image.focus, image.noise]);
}
function comparisonInvalidReason(items: readonly ComparisonItem[], state: EditorState, activating: boolean) {
  if (state.loading) return 'Comparison closed while the Catalog reloads. Select two photographs again to compare current sources.';
  if (state.exportCapturing || state.exportBusy || state.editBatch?.running || state.recovering || state.hdrBusy || state.focusBusy || state.noiseBusy || state.folderBatch?.status === 'running' || state.reviewBatch?.running
    || state.importing || state.exporting || state.deleting || (state.switching && !activating)) return 'Comparison closed for the current operation. Return to Catalog when it finishes to compare again.';
  if (items.some(item => {
    const image = state.images.find(image => image.id === item.image.id);
    return !image || comparisonIdentity(image) !== comparisonIdentity(item.image);
  })) return 'Comparison closed because a photograph was removed or its source changed. Select two current photographs again.';
  return null;
}

export default function App() {
  // User interactions invalidate pending auto-advance, including leaving and
  // returning to the same view. Ignored classification repeats are not navigation.
  const cullingEpoch = useRef(0);
  const navigationEpoch = useRef(0);
  const importEpoch = useRef(0);
  const importPending = useRef(false);
  const mounted = useRef(true);
  type ImportReport = ImportResult & { added: { id: string; filename: string; token: string | null }[]; copyAttempted?: boolean };
  const [importResult, setImportResult] = useState<ImportReport | null>(null);
  const retainedImport = useRef<ImportReport | null>(null);
  function retainImport(result: ImportReport | null) { retainedImport.current = result; setImportResult(result); }
  const [openResults, setOpenResults] = useState<'import' | 'removal' | 'recovery' | null>(null);
  const importResultsTrigger = useRef<HTMLButtonElement>(null);
  const removalResultsTrigger = useRef<HTMLButtonElement>(null);
  const resultsPanel = useRef<HTMLElement>(null);
  const resultsFocus = useRef<'import' | 'removal' | 'panel' | null>(null);
  function reopenResults(kind: 'import' | 'removal') {
    resultsFocus.current = 'panel'; setOpenResults(kind);
  }
  function hideResults(kind: 'import' | 'removal') {
    resultsFocus.current = kind; setOpenResults(null);
  }
  useLayoutEffect(() => {
    const destination = resultsFocus.current;
    if (!destination) return;
    resultsFocus.current = null;
    const target = destination === 'panel' ? resultsPanel.current
      : destination === 'import' ? importResultsTrigger.current : removalResultsTrigger.current;
    target?.focus({ preventScroll: true });
  }, [openResults, importResult]);
  const [folderView, setFolderView] = useState(readFolderView);
  const [removedView, setRemovedView] = useState(false);
  const folders = folderView.mode === 'folders';
  const setFolders = (folders: boolean) => { setRemovedView(false); ++navigationEpoch.current; closeComparison(false); cancelFolderOpen(); setFolderView(current => ({ ...current, mode: folders ? 'folders' : 'catalog' })); };
  useEffect(() => { saveFolderView(folderView); }, [folderView]);
  const [view, setView] = useState(readLibraryView);
  const [editor] = useState(() => new Editor(view.developId));
  const folderOpenEpoch = useRef(0);
  function cancelFolderOpen() { ++folderOpenEpoch.current; editor.cancelFolderOpen(); }
  const { workspace, browseId } = view;
  const updateView = (patch: Partial<LibraryView>) => {
    const navigated = Object.keys(patch).some(key => key !== 'scroll');
    if (navigated) ++cullingEpoch.current;
    if (navigated || patch.scroll !== undefined && patch.scroll !== view.scroll) ++navigationEpoch.current;
    setView(current => ({ ...current, ...patch }));
  };
  const setWorkspace = (workspace: LibraryView['workspace']) => { closeComparison(workspace === 'library'); cancelFolderOpen(); updateView({ workspace }); };
  const [selection, setSelection] = useState<LibrarySelection>(() => ({ ids: browseId ? [browseId] : [], primaryId: browseId, anchorId: browseId }));
  function selectBrowse(id: string, gesture?: SelectionGesture) {
    setSelection(current => selectPhotograph(reconcileSelection(current, resultIds, queryChanged), resultIds, id, gesture));
    updateView({ browseId: id });
  }
  const state = useSyncExternalStore(editor.subscribe, editor.getSnapshot);
  const [modal, setModal] = useState<'copy' | 'paste' | 'presets' | 'recover' | 'white-balance' | 'frame' | 'local-masks' | 'export' | 'export-progress' | 'delete' | 'remove' | 'hdr' | 'focus' | 'noise' | null>(null);
  const localMaskOpener = useRef<HTMLButtonElement | null>(null);
  const returnLocalMaskFocus = useRef(false);
  useEffect(() => {
    if (!returnLocalMaskFocus.current) return;
    returnLocalMaskFocus.current = false;
    const opener = localMaskOpener.current; localMaskOpener.current = null;
    // Restore after the close commit re-enables the original control. Some
    // browsers already blur it when opening disables it, before Dialog mounts.
    if (modal === null && opener?.isConnected && !opener.disabled) opener.focus({ preventScroll: true });
  }, [modal]);
  function closeLocalMasks() { returnLocalMaskFocus.current = true; setModal(null); }
  const [removal, setRemoval] = useState<{ targets: ImageRecord[]; selectionIds: string[]; epoch: number; replacement: string[] } | null>(null);
  const removalPending = useRef(false);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const [removalResult, setRemovalResult] = useState<RemovalResult | null>(null);
  const [clipboard, setClipboard] = useState<{ transfer: EditTransfer; sourceLabel: string } | null>(null);
  type ReuseCapture = { scope: 'library' | 'develop'; transfer: EditTransfer | null; sourceLabel: string; targets: EditTarget[]; source: EditTarget[] | null };
  const [reuse, setReuse] = useState<ReuseCapture | null>(null);
  const reuseActive = useRef<ReuseCapture | null>(null);
  const [reuseError, setReuseError] = useState<string | null>(null);
  const [reuseExpanded, setReuseExpanded] = useState(true);
  const [recoveryId, setRecoveryId] = useState<string | null>(null);
  const [mergeAction, setMergeAction] = useState<{ key: number; initialIds?: string[]; initialReferenceId?: string | null; candidateIds?: string[] }>({ key: 0 });
  const [progressOnly, setProgressOnly] = useState(false);
  const completedStacks = useRef(new Set<string>());
  const { key: mergeKey, ...mergeSeed } = mergeAction;
  // Missing-job/admission errors have no job payload to reopen. Never let that
  // absence be interpreted by a legacy dialog as a fresh full-catalog action.
  const unavailableProgress = progressOnly && (modal === 'hdr' || modal === 'focus' || modal === 'noise') && !state[`${modal}Job`] && !state[`${modal}Busy`]
    ? { title: { hdr: 'HDR merge', focus: 'Focus stack', noise: 'Noise stack' }[modal], error: state[`${modal}Error`] ?? 'Job status is unavailable.' } : null;
  const [trackedStack, setTrackedStack] = useState<'hdr' | 'focus' | 'noise' | null>(null);
  const exportOpen = useRef(false);
  const exportSeen = useRef(false);
  const [notice, setNotice] = useState('');
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [reviewExpanded, setReviewExpanded] = useState(true);
  const [cullingFocus, setCullingFocus] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [filmstripOpen, setFilmstripOpen] = useState(true);
  const [folderBatchExpanded, setFolderBatchExpanded] = useState(true);
  const [outing, setOuting] = useState<string[] | 'catalog' | null>(null);
  const [comparison, setComparison] = useState<readonly [ComparisonItem, ComparisonItem] | null>(null);
  useLayoutEffect(() => {
    if (!comparison) return;
    const resume = editor.pausePreview();
    // A closed comparison resumes Develop; unmounting the whole App must not.
    return () => resume(comparisonActive.current === null);
  }, [editor, comparison]);
  const compareButton = useRef<HTMLButtonElement>(null);
  const comparisonActive = useRef<typeof comparison>(null);
  const comparisonEpoch = useRef(0);
  const comparisonActivation = useRef(false);
  const [comparisonEditing, setComparisonEditing] = useState(false);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const comparisonReturn = useRef<{ primaryId: string | null; x: number; y: number } | null>(null);
  const restoreComparisonFocus = useRef(false);
  function closeComparison(restore = true) {
    if (!comparisonActive.current) return;
    comparisonActive.current = null;
    ++comparisonEpoch.current;
    comparisonActivation.current = false;
    setComparisonEditing(false);
    restoreComparisonFocus.current = restore;
    setComparison(null);
  }
  useLayoutEffect(() => {
    if (comparison || !restoreComparisonFocus.current) return;
    restoreComparisonFocus.current = false;
    const destination = comparisonReturn.current;
    if (workspace !== 'library' || folders || !destination) return;
    if (compareButton.current && !compareButton.current.disabled) compareButton.current.focus({ preventScroll: true });
    else if (destination.primaryId) setCullingFocus(destination.primaryId);
    if (window.scrollX !== destination.x || window.scrollY !== destination.y) window.scrollTo(destination.x, destination.y);
  }, [comparison, workspace, folders]);
  const fileInput = useRef<HTMLInputElement>(null);
  const busy = state.exportCapturing || state.exportBusy || !!state.editBatch?.running || state.recovering || state.folderBatch?.status === 'running' || state.noiseBusy || state.focusBusy || state.hdrBusy || state.switching || !!state.importing || state.deleting || state.exporting;
  const selected = state.images.find((image) => image.id === state.selectedId);
  const output = selected ? frameDimensions(selected.width, selected.height, state.adjustments?.frame) : null;
  const results = useMemo(() => queryCatalog(state.images, view), [state.images, view.query, view.sort, view.direction, view.kinds, view.editedOnly, view.flag, view.rating]);
  const outingImages = useMemo(() => {
    if (outing === null) return results;
    if (outing === 'catalog') return state.images;
    const records = new Map(state.images.map(image => [image.id, image]));
    return outing.flatMap(id => records.get(id) ?? []);
  }, [outing, results, state.images]);
  const outingIndex = outingImages.findIndex(image => image.id === state.selectedId);
  const resultIds = useMemo(() => results.map(image => image.id), [results]);
  // Reconstruct only after a successful catalog load, including empty results.
  // A failed startup (even after dismissing its error) is not an empty outing.
  if (outing === null && !state.loading && state.health) setOuting([...resultIds]);
  const queryKey = JSON.stringify([view.query, view.sort, view.direction, view.kinds, view.editedOnly, view.flag, view.rating]);
  const [selectionContext, setSelectionContext] = useState({ queryKey, results });
  const queryChanged = selectionContext.queryKey !== queryKey;
  const safeSelection = reconcileSelection(selection, resultIds, queryChanged);
  const eligibility = mergeEligibility(safeSelection.ids, results);
  const removalDisabled = busy || state.loading || !state.health || !!state.reviewBatch?.running || !!comparison || modal !== null || !safeSelection.ids.length || safeSelection.ids.length > 200;
  const removalContext = useRef({ workspace, folders, ids: safeSelection.ids });
  removalContext.current = { workspace, folders, ids: safeSelection.ids };
  function removalCurrent(capture: NonNullable<typeof removal>) {
    const context = removalContext.current;
    const live = editor.getSnapshot();
    return navigationEpoch.current === capture.epoch && context.workspace === 'library' && !context.folders
      && JSON.stringify(context.ids) === JSON.stringify(capture.selectionIds)
      && capture.targets.every(target => {
        const current = live.images.find(image => image.id === target.id);
        return current && comparisonIdentity(current) === comparisonIdentity(target);
      });
  }
  const removalInvalid = removal && !removalPending.current && !removalCurrent(removal)
    ? 'The selection or source changed. Cancel and select current photographs again.' : null;
  function openRemoval() {
    if (removalDisabled || workspace !== 'library' || folders || removalPending.current) return;
    const live = editor.getSnapshot();
    const targets = results.filter(image => safeSelection.ids.includes(image.id));
    if (targets.length !== safeSelection.ids.length || targets.some(target => !live.images.some(image => comparisonIdentity(image) === comparisonIdentity(target)))) return;
    setRemoval({ targets: structuredClone(targets), selectionIds: [...safeSelection.ids], epoch: navigationEpoch.current, replacement: outingImages.map(image => image.id) });
    setRemovalError(null); setModal('remove');
  }
  function closeRemoval() { if (!removalPending.current) { setModal(null); setRemoval(null); setRemovalError(null); } }
  async function confirmRemoval() {
    if (!removal || removalPending.current || busy || state.loading || state.reviewBatch?.running || !removalCurrent(removal)) return;
    removalPending.current = true;
    try {
      const outcome = await editor.removeImages(removal.targets, removal.replacement);
      if (!mounted.current) return;
      if (!outcome) { setRemovalError('Removal could not start. Wait for other work to finish, then confirm again.'); return; }
      setRemovalResult(outcome); setOpenResults('removal'); setModal(null); setRemoval(null);
    } catch (error) {
      if (mounted.current) setRemovalError(error instanceof Error ? error.message : 'Removal could not be confirmed. Check Catalog before trying again.');
    } finally { removalPending.current = false; }
  }
  const reuseIds = workspace === 'develop' ? state.selectedId ? [state.selectedId] : [] : folders || removedView ? [] : resultIds.filter(id => safeSelection.ids.includes(id));
  const reuseScope = useRef({ workspace, ids: reuseIds });
  reuseScope.current = { workspace, ids: reuseIds };
  function closeExport() { exportOpen.current = false; editor.closeExportCapture(); setModal(null); }
  function openExport() {
    if (state.exportJob || state.exportBusy) { setModal('export-progress'); return; }
    if (busy || state.loading || comparison || modal || !reuseIds.length || reuseIds.length > 200) return;
    exportOpen.current = true; exportSeen.current = false;
    const scope = workspace; const ids = [...reuseIds];
    setModal('export');
    void editor.captureExportTargets(ids, () => exportOpen.current && reuseScope.current.workspace === scope && JSON.stringify(reuseScope.current.ids) === JSON.stringify(ids));
  }
  useEffect(() => {
    if (!exportSeen.current && (state.exportBusy || state.exportJob)) {
      exportSeen.current = true; exportOpen.current = false; setModal('export-progress');
    }
  }, [state.exportBusy, state.exportJob]);
  const reuseDisabled = busy || state.loading || !!comparison || !!state.reviewBatch?.running || modal !== null;
  function captureIsCurrent(capture: ReuseCapture, source = false) {
    const live = editor.getSnapshot();
    if (live.loading || live.editBatch?.running || live.recovering || live.switching || live.importing || live.exporting || live.deleting || live.reviewBatch?.running || live.hdrBusy || live.focusBusy || live.noiseBusy || live.folderBatch?.status === 'running'
      || reuseActive.current !== capture || reuseScope.current.workspace !== capture.scope) return false;
    const expected = source ? capture.source : capture.targets;
    if (!expected) return false;
    const ids = reuseScope.current.ids;
    return JSON.stringify(ids) === JSON.stringify(expected.map(target => target.id))
      && JSON.stringify(editor.captureEditTargets(ids)) === JSON.stringify(expected);
  }
  function openReuse(mode: 'copy' | 'paste' | 'presets') {
    if (reuseDisabled) return;
    const targets = editor.captureEditTargets(reuseIds);
    const candidate = editor.copyCandidate(reuseIds);
    if (mode === 'copy' && !candidate || mode === 'paste' && (!clipboard || !targets)) return;
    const capture: ReuseCapture = { scope: workspace, targets: targets ?? [], source: candidate ? targets : null,
      transfer: structuredClone(mode === 'paste' ? clipboard!.transfer : candidate?.transfer ?? null),
      sourceLabel: mode === 'paste' ? clipboard!.sourceLabel : candidate?.sourceLabel ?? 'Select exactly one current photograph to save a preset.' };
    reuseActive.current = capture; setReuse(capture); setReuseError(null); setModal(mode);
  }
  function closeReuse() { reuseActive.current = null; setReuse(null); setReuseError(null); setModal(null); }
  function confirmReuse(capture: ReuseCapture, transfer: EditTransfer) {
    if (busy || !captureIsCurrent(capture, modal === 'copy')) {
      setReuseError('The source or target selection changed. Close this dialog and select current photographs again.'); return;
    }
    if (modal === 'copy') {
      setClipboard({ transfer: structuredClone(transfer), sourceLabel: capture.sourceLabel });
      setNotice(`Edits copied · ${capture.sourceLabel}`); closeReuse();
    } else if (modal === 'paste') {
      const pending = editor.applyEdits(capture.targets.map(target => target.id), transfer, capture.targets);
      // Admission is synchronous. Release the native modal before progress/cancel becomes reachable.
      if (editor.getSnapshot().editBatch?.running) { closeReuse(); setReuseExpanded(true); }
      void pending.then(batch => { if (!batch) setReuseError(editor.getSnapshot().error ?? 'The operation could not start. Try again when other work finishes.'); });
    }
  }
  const reuseMenu = <EditReuseMenu disabled={reuseDisabled} canCopy={reuseIds.length === 1} canPaste={!!clipboard && reuseIds.length > 0 && reuseIds.length <= 200}
    onCopy={() => openReuse('copy')} onPaste={() => openReuse('paste')} onPresets={() => openReuse('presets')} />;
  const comparisonInvalid = comparison ? comparisonInvalidReason(comparison, state, comparisonActivation.current) : null;
  useLayoutEffect(() => {
    if (!comparisonInvalid) return;
    setNotice(comparisonInvalid);
    closeComparison();
  }, [comparisonInvalid]);
  const comparisonReason = busy || state.loading || modal || state.reviewBatch?.running
    ? 'Wait for the current operation before comparing.'
    : safeSelection.ids.length !== 2 ? 'Select exactly two photographs in the current Catalog results.' : null;
  function compareSelected() {
    if (comparison || workspace !== 'library' || folders || comparisonReason) return;
    const order = queryCatalog(editor.getSnapshot().images, view).map(image => image.id);
    const ids = order.filter(id => safeSelection.ids.includes(id));
    if (ids.length !== 2 || ids.length !== safeSelection.ids.length) return;
    const items = editor.comparisonSnapshot(ids);
    if (!items || comparisonInvalidReason(items, editor.getSnapshot(), false)) return;
    ++cullingEpoch.current;
    comparisonReturn.current = { primaryId: safeSelection.primaryId, x: window.scrollX, y: window.scrollY };
    comparisonActive.current = items;
    ++comparisonEpoch.current;
    setComparisonError(null);
    setComparison(items);
  }
  async function editComparison(id: string): Promise<boolean> {
    const pair = comparisonActive.current;
    const live = editor.getSnapshot();
    if (!pair || pair !== comparison || comparisonActivation.current || busy || comparisonInvalidReason(pair, live, false) || !pair.some(item => item.image.id === id)) return false;
    const epoch = comparisonEpoch.current;
    const current = () => comparisonActive.current === pair && epoch === comparisonEpoch.current
      && !comparisonInvalidReason(pair, editor.getSnapshot(), true);
    comparisonActivation.current = true;
    setComparisonEditing(true);
    setComparisonError(null);
    try {
      await editor.select(id, undefined, current);
      if (!current()) return false;
      if (editor.getSnapshot().selectedId !== id) {
        setComparisonError(editor.getSnapshot().error ?? 'The photograph could not be opened. Save pending edits and try again.');
        return false;
      }
      const sequence = queryCatalog(editor.getSnapshot().images, view).map(image => image.id);
      setOuting(sequence.includes(id) ? sequence : [id]);
      closeComparison(false);
      setWorkspace('develop');
      return true;
    } catch (error) {
      if (current()) setComparisonError(error instanceof Error ? error.message : 'The photograph could not be opened. Try again.');
      return false;
    } finally {
      if (current()) { comparisonActivation.current = false; setComparisonEditing(false); }
    }
  }
  // Reconcile before committing children, not only in an effect after actions become reachable.
  if (!comparison && !state.loading && (queryChanged || selectionContext.results !== results)) {
    setSelectionContext({ queryKey, results });
    setSelection(safeSelection);
    const removed = selection.ids.length - safeSelection.ids.length;
    if (removed > 0) setNotice(`${removed} photographs removed from selection by the current results.`);
  }
  useEffect(() => { if (!comparison) saveLibraryView({ ...view, developId: state.selectedId ?? view.developId }); }, [view, state.selectedId, comparison]);
  useEffect(() => {
    if (state.loading || comparison) return;
    setView(current => {
      const page = Math.min(current.page, Math.max(0, Math.ceil(results.length / PAGE_SIZE) - 1));
      const browseId = state.images.some(image => image.id === current.browseId) ? current.browseId : null;
      if (page === current.page && browseId === current.browseId) return current;
      return { ...current, page, browseId, scroll: page === current.page ? current.scroll : 0 };
    });
  }, [state.loading, state.images, results.length, comparison]);
  useEffect(() => {
    mounted.current = true;
    void editor.load();
    const leaving = (event: BeforeUnloadEvent) => {
      if (editor.hasUnsaved()) { event.preventDefault(); event.returnValue = ''; void editor.flush(); }
    };
    const visibility = () => { if (document.visibilityState === 'hidden') void editor.flush(); };
    window.addEventListener('beforeunload', leaving);
    document.addEventListener('visibilitychange', visibility);
    return () => { mounted.current = false; ++importEpoch.current; comparisonActive.current = null; ++comparisonEpoch.current; window.removeEventListener('beforeunload', leaving); document.removeEventListener('visibilitychange', visibility); editor.dispose(); };
  }, [editor]);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      const target = event.target;
      if (comparison) {
        if (!modal && !comparisonActivation.current && isComparisonEscape(event)) {
          event.preventDefault(); closeComparison();
        }
        return;
      }
      if (workspace !== 'develop' || modal || busy || (target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable))) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !state.before) {
        event.preventDefault(); if (event.shiftKey) editor.redo(); else editor.undo();
      } else if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'b') {
        event.preventDefault(); void editor.setBefore(!state.before);
      }
    };
    document.addEventListener('keydown', keyboard);
    return () => document.removeEventListener('keydown', keyboard);
  }, [editor, busy, modal, state.before, workspace, comparison]);
  useEffect(() => {
    for (const kind of ['hdr', 'focus', 'noise'] as const) {
      const job = state[`${kind}Job`];
      const token = job && `${kind}:${job.id}`;
      if (job?.status !== 'succeeded' || state[`${kind}Busy`] || !job.result_id || state.selectedId !== job.result_id || completedStacks.current.has(token!)) continue;
      completedStacks.current.add(token!);
      setOuting([job.result_id]);
      setWorkspace('develop');
    }
  }, [state.hdrJob, state.focusJob, state.noiseJob, state.hdrBusy, state.focusBusy, state.noiseBusy, state.selectedId]);
  useEffect(() => { if (state.hdrBusy) { setTrackedStack('hdr'); setModal('hdr'); } }, [state.hdrBusy]);
  useEffect(() => { if (state.focusBusy) { setTrackedStack('focus'); setModal('focus'); } }, [state.focusBusy]);
  useEffect(() => { if (state.noiseBusy) { setTrackedStack('noise'); setModal('noise'); } }, [state.noiseBusy]);
  useEffect(() => {
    if (workspace === 'library' && state.loading && (state.hdrBusy || state.focusBusy || state.noiseBusy)) void editor.loadLibraryForBrowsing();
  }, [editor, workspace, state.loading, state.hdrBusy, state.focusBusy, state.noiseBusy]);
  const importDisabled = busy || state.loading || !state.health || !!state.reviewBatch?.running || !!comparison || modal !== null;
  const currentView = useRef(view);
  currentView.current = view;
  function showImported(ids: readonly string[], focus = true) {
    const live = editor.getSnapshot();
    const surviving = ids.filter(id => live.images.some(image => image.id === id));
    if (!surviving.length) return;
    const nextView: LibraryView = { ...currentView.current, workspace: 'library', query: '', kinds: [], editedOnly: false,
      flag: 'all', rating: 'all', sort: 'import', direction: 'desc', page: 0, scroll: 0, browseId: surviving[0] };
    closeComparison(false); cancelFolderOpen(); ++navigationEpoch.current;
    setRemovedView(false);
    setFolderView(current => ({ ...current, mode: 'catalog' }));
    // Reconcile and locate the primary in the destination's unchanged query order.
    const destination = queryCatalog(live.images, nextView);
    nextView.page = Math.floor(destination.findIndex(image => image.id === surviving[0]) / PAGE_SIZE);
    setSelectionContext({ queryKey: JSON.stringify([nextView.query, nextView.sort, nextView.direction, nextView.kinds, nextView.editedOnly, nextView.flag, nextView.rating]), results: destination });
    setView(nextView);
    setSelection({ ids: surviving, primaryId: surviving[0], anchorId: surviving[0] });
    if (focus) setCullingFocus(surviving[0]);
    setOpenResults(null);
  }
  const importFiles = async (files: FileList | null) => {
    if (!files?.length || importDisabled || importPending.current) return;
    importPending.current = true;
    const token = ++importEpoch.current;
    const origin = navigationEpoch.current;
    const catalogImport = workspace === 'library';
    const firstCatalogImport = catalogImport && !folders && editor.getSnapshot().images.length === 0;
    if (!catalogImport) { setFilmstripOpen(true); setOuting('catalog'); }
    try {
      const outcome = await editor.importFiles(Array.from(files), { activate: !catalogImport });
      if (!mounted.current || token !== importEpoch.current || !outcome) return;
      const live = editor.getSnapshot();
      // Replace only this import's legacy error banner, never a save/service error.
      if (outcome.failed.length && live.error === outcome.failed.map(error => `${error.filename}: ${error.message}`).join(' · ')) editor.dismissError();
      retainImport({ ...outcome, added: outcome.addedIds.map(id => ({ id, filename: live.images.find(image => image.id === id)?.filename ?? id, token: live.images.some(image => image.id === id) ? recordToken(live.images.find(image => image.id === id)!) : null })) });
      // Develop already activates the addition; keep its photograph and filmstrip reachable.
      // Failures still open immediately with file-specific recovery.
      setOpenResults(catalogImport || outcome.failed.length || outcome.duplicates?.length || outcome.checkIncomplete?.length ? 'import' : null);
      if (firstCatalogImport && origin === navigationEpoch.current) {
        showImported(outcome.addedIds, false);
        setOpenResults('import');
      }
    } finally {
      if (token === importEpoch.current) importPending.current = false;
    }
  };
  const copyOrigin = navigationEpoch.current;
  function matchingAddedIds(report: ImportReport, images: readonly ImageRecord[]) {
    return report.added.filter(item => images.some(image => image.id === item.id && recordToken(image) === item.token)).map(item => item.id);
  }
  function matchingDuplicateIds(report: ImportReport, images: readonly ImageRecord[]) {
    return report.duplicates?.filter(item => images.some(image => image.id === item.image.id
      && image.source?.generation === item.image.source?.generation && recordToken(image) === recordToken(item.image))).map(item => item.image.id) ?? [];
  }
  function showImportResults(ids: readonly string[]) {
    if (!mounted.current || importDisabled || !importResult || retainedImport.current !== importResult) return;
    const existing = matchingDuplicateIds(importResult, editor.getSnapshot().images);
    showImported(ids.filter(id => matchingAddedIds(importResult, editor.getSnapshot().images).includes(id) || existing.includes(id)));
  }
  async function importAnotherCopy(duplicate: ImportCopyChoice) {
    const report = importResult;
    if (!mounted.current || importDisabled || importPending.current || !report
      || retainedImport.current !== report || copyOrigin !== navigationEpoch.current || ![...(report.duplicates ?? []), ...(report.checkIncomplete ?? [])].includes(duplicate)) return;
    importPending.current = true;
    const token = importEpoch.current;
    const focusedCopy = resultsPanel.current?.contains(document.activeElement) ? document.activeElement : null;
    try {
      const outcome = await editor.importFiles([duplicate.file], { activate: false, duplicatePolicy: 'copy' });
      if (!mounted.current || token !== importEpoch.current || retainedImport.current !== report || !outcome) return;
      const live = editor.getSnapshot();
      const duplicates = (report.duplicates ?? []).filter(item => item !== duplicate).concat(outcome.duplicates ?? []);
      const checkIncomplete = (report.checkIncomplete ?? []).filter(item => item !== duplicate).concat(outcome.checkIncomplete ?? []);
      const { duplicates: _previous, checkIncomplete: _checks, ...previous } = report;
      if (focusedCopy && document.activeElement === focusedCopy && resultsPanel.current && copyOrigin === navigationEpoch.current) resultsFocus.current = 'panel';
      retainImport({ ...previous, copyAttempted: true, addedIds: [...report.addedIds, ...outcome.addedIds],
        added: [...report.added, ...outcome.addedIds.map(id => ({ id, filename: live.images.find(image => image.id === id)?.filename ?? id, token: live.images.some(image => image.id === id) ? recordToken(live.images.find(image => image.id === id)!) : null }))],
        failed: [...report.failed, ...outcome.failed], ...(duplicates.length ? { duplicates } : {}), ...(checkIncomplete.length ? { checkIncomplete } : {}) });
    } finally {
      if (token === importEpoch.current) importPending.current = false;
    }
  }
  async function openInDevelop(id: string) {
    if (busy || state.loading || comparison) return;
    const sequence = queryCatalog(editor.getSnapshot().images, view).map(image => image.id);
    if (folders || !sequence.includes(id)) return;
    await editor.select(id);
    if (editor.getSnapshot().selectedId === id) {
      setOuting(sequence);
      setWorkspace('develop');
    }
  }
  async function classify(patch: ReviewPatch) {
    if (comparison || workspace !== 'library' || folders || modal || busy || state.loading) return;
    const order = queryCatalog(editor.getSnapshot().images, view).map(image => image.id);
    const ids = order.filter(id => safeSelection.ids.includes(id));
    if (!ids.length || ids.length > 200 || editor.getSnapshot().reviewBatch?.running) return;
    setReviewExpanded(true);
    const epoch = cullingEpoch.current;
    const batch = await editor.classify(ids, patch);
    if (!batch || batch.failed.length || ids.length !== 1 || epoch !== cullingEpoch.current) return;
    const surviving = queryCatalog(editor.getSnapshot().images, view).map(image => image.id);
    // Advancing a surviving photo is optional; replacing a removed current photo is not.
    if (!autoAdvance && surviving.includes(ids[0])) return;
    const index = order.indexOf(ids[0]);
    const next = order.slice(index + 1).find(id => surviving.includes(id))
      ?? (!surviving.includes(ids[0]) ? order.slice(0, index).reverse().find(id => surviving.includes(id)) : ids[0]);
    if (!next) {
      setSelection(emptySelection);
      setView(current => ({ ...current, browseId: null, page: 0, scroll: 0 }));
    } else if (surviving.includes(next)) {
      setSelection({ ids: [next], primaryId: next, anchorId: next });
      setView(current => ({ ...current, browseId: next, page: Math.floor(surviving.indexOf(next) / PAGE_SIZE), scroll: 0 }));
      setCullingFocus(next);
    }
  }
  function launchMerge(mode: 'hdr' | 'focus' | 'noise') {
    const live = editor.getSnapshot();
    if (comparison || workspace !== 'library' || folders || busy || live.loading || live.hdrBusy || live.focusBusy || live.noiseBusy) return;
    const candidates = queryCatalog(live.images, view).map(image => image.id);
    const current = reconcileSelection(selection, candidates);
    if (!mergeEligibility(current.ids, live.images)[mode]) return;
    setMergeAction(previous => ({ key: previous.key + 1, initialIds: [...current.ids],
      initialReferenceId: current.primaryId && current.ids.includes(current.primaryId) ? current.primaryId : current.ids[0], candidateIds: [...candidates] }));
    setProgressOnly(false);
    setModal(mode);
  }
  async function downloadMaster() {
    if (comparison || workspace !== 'develop' || busy || state.loading) return;
    const result = selected?.kind === 'noise' ? await editor.exportNoiseMaster() : selected?.kind === 'focus' ? await editor.exportFocusMaster() : await editor.exportHDRMaster();
    if (!result) return;
    const url = URL.createObjectURL(result.blob);
    const link = document.createElement('a');
    link.href = url; link.download = result.filename;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice(`Export ready · ${result.filename}`); setModal(null);
  }
  return <div className={`app-shell${state.folderBatch && folderBatchExpanded ? ' has-folder-batch' : ''}${state.reviewBatch && reviewExpanded ? ' has-review-batch' : ''}`}
    onPointerDownCapture={() => ++cullingEpoch.current} onClickCapture={() => ++cullingEpoch.current}
    onKeyDownCapture={event => { if (['Tab', 'Enter', 'Escape', ' ', 'Home', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')) ++cullingEpoch.current; }}
    onFocusCapture={() => ++cullingEpoch.current}>
    <header className="app-header">
      <div className="brand"><span className="brand-symbol" aria-hidden="true">◉</span><h1>RAW<span>STUDIO</span></h1><span className="version">LOCAL / 01</span></div>
      <nav aria-label="Workspace" className="workspace-nav">
        <button aria-pressed={workspace === 'library'} onClick={() => setWorkspace('library')}>Library</button>
        <button aria-pressed={workspace === 'develop'} onClick={() => setWorkspace('develop')}>Develop</button>
      </nav>
      <div className="header-actions">
        {!!state.writeIssues.length && <button disabled={busy || modal !== null} onClick={() => { closeComparison(false); setRecoveryId(state.writeIssues[0].id); setModal('recover'); }}>Save recovery</button>}
        {state.reviewBatch && !reviewExpanded && <button onClick={() => setReviewExpanded(true)}>Classification results</button>}
        {state.folderBatch && !folderBatchExpanded && <button onClick={() => setFolderBatchExpanded(true)}>Addition results</button>}
        {trackedStack && <button onClick={() => { closeComparison(false); setProgressOnly(true); setModal(trackedStack); }}>Stack progress</button>}
        <input ref={fileInput} className="visually-hidden" type="file" multiple aria-label="Import photographs" accept=".cr2,.dng,.nef,.arw,.raf,.rw2,.orf,.pef,.jpg,.jpeg,.png,.webp,.tif,.tiff" onChange={(event) => { importFiles(event.target.files); event.target.value = ''; }} />
        <button disabled={importDisabled} onClick={() => { if (!importDisabled) fileInput.current?.click(); }}>Import</button>
        {importResult && openResults !== 'import' && <button ref={importResultsTrigger} onClick={() => reopenResults('import')}>Import results</button>}
        {removalResult && openResults !== 'removal' && <button ref={removalResultsTrigger} onClick={() => reopenResults('removal')}>Removal results</button>}
        <button className="primary" disabled={!!comparison || busy || state.loading || reuseIds.length < 1 || reuseIds.length > 200 || modal !== null} onClick={openExport}>Export</button>
        {(state.exportBusy || state.exportJob || state.exportError) && <button onClick={() => setModal('export-progress')}>Export progress</button>}
      </div>
    {importResult && openResults === 'import' && <ImportResults key={importEpoch.current} sectionRef={resultsPanel} result={importResult} survivingIds={matchingAddedIds(importResult, state.images)} existingIds={matchingDuplicateIds(importResult, state.images)} disabled={importDisabled} expanded={importResult.copyAttempted} onCopy={importAnotherCopy} onShow={showImportResults} onChoose={() => fileInput.current?.click()} onHide={() => hideResults('import')} />}
    {removalResult && openResults === 'removal' && <section ref={resultsPanel} tabIndex={-1} className="library-operation-results" aria-label="Removal results">
      <div className="library-result-heading"><p role="status">Removal complete · {removalResult.removed.length} removed · {removalResult.failed.length} failed</p><button aria-label="Hide removal results" onClick={() => hideResults('removal')}>×</button></div>
      {!!removalResult.warnings?.length && <ul>{removalResult.warnings.map(warning => <li key={warning.id}>{warning.filename}: {warning.message}</li>)}</ul>}
      {!!removalResult.failed.length && <><p>Failed photographs remain selected. Check these errors before trying again.</p><ul>{removalResult.failed.map(error => <li key={error.id}>{error.filename}: {error.message}</li>)}</ul></>}
    </section>}
    </header>
    {state.folderBatch && folderBatchExpanded && <section className="folder-batch" aria-label="Adding folder photographs">
      <div role="status" aria-live="polite">{state.folderBatch.status === 'running' ? `Adding ${state.folderBatch.completed + state.folderBatch.errors.length + 1} of ${state.folderBatch.total} · ${state.folderBatch.currentPath}` : state.folderBatch.status === 'cancelled' ? 'Adding cancelled' : 'Adding complete'}
        <span> · {state.folderBatch.completed} completed · {state.folderBatch.errors.length} failed · {state.folderBatch.status === 'running' ? 0 : state.folderBatch.total - state.folderBatch.completed - state.folderBatch.errors.length} skipped</span>
      </div>
      <p>Originals stay on disk. Added photographs are linked in Catalog; existing edits are preserved.</p>
      {state.folderBatch.status === 'running' ? <><progress aria-label="Folder addition progress" max={state.folderBatch.total} value={state.folderBatch.completed + state.folderBatch.errors.length} /><button disabled={state.folderBatch.cancelling} onClick={() => editor.cancelFolderBatch()}>Cancel adding</button><span>{state.folderBatch.cancelling ? 'Stopping after the current photograph finishes.' : 'Cancellation finishes the current photograph; completed additions remain.'}</span></> : <button disabled={!!comparison || busy || !state.folderBatch.addedIds.length} onClick={async () => {
        if (comparison) return;
        const epoch = ++folderOpenEpoch.current;
        const ids = await editor.developFolderBatch();
        if (ids && epoch === folderOpenEpoch.current) { setOuting(ids); setFilmstripOpen(true); setFolderBatchExpanded(false); setWorkspace('develop'); }
      }}>Develop added photos</button>}
      <button onClick={() => setFolderBatchExpanded(false)}>Hide addition details</button>
      {!!state.folderBatch.errors.length && <details><summary>{state.folderBatch.errors.length} failed photographs</summary><ul>{state.folderBatch.errors.map(error => <li key={error.path}>{error.path}: {error.message}</li>)}</ul></details>}
    </section>}
    {comparison ? comparisonInvalid ? <section role="status">{comparisonInvalid}</section> : <Comparison items={comparison} onClose={() => closeComparison()} onEdit={editComparison} disabled={comparisonEditing || busy || state.loading} error={comparisonError} /> : workspace === 'library' ? <div className="library-workspace"><nav aria-label="Library source" className="library-source"><button aria-pressed={!folders && !removedView} onClick={() => setFolders(false)}>Catalog</button><button aria-pressed={folders && !removedView} onClick={() => setFolders(true)}>Browse folders</button><button aria-pressed={removedView} onClick={() => { ++navigationEpoch.current; closeComparison(false); cancelFolderOpen(); setRemovedView(true); }}>Recently removed</button></nav>
    {removedView ? <RecentlyRemoved resultsVisible={openResults === 'recovery'} onResults={() => setOpenResults('recovery')} busy={busy || state.loading || !!state.reviewBatch?.running} refreshCatalog={() => editor.refreshCatalog()} onShow={images => {
      const live = editor.getSnapshot().images;
      const ids = images.filter(image => live.some(item => comparisonIdentity(item) === comparisonIdentity(image))).map(image => image.id);
      if (!ids.length) return;
      setRemovedView(false); showImported(ids);
    }} /> : folders ? <FolderBrowser sourceRevisions={state.folderRevisions} onAdd={(folderId, paths) => { setFolderBatchExpanded(true); void editor.addFolderPhotos(folderId, paths); }} view={folderView} onViewChange={patch => { ++navigationEpoch.current; cancelFolderOpen(); setFolderView(current => ({ ...current, ...patch })); }} busy={busy || state.loading} onOpen={async (folderId, path) => { const epoch = ++folderOpenEpoch.current; const id = await editor.openFolder(folderId, path); if (id && epoch === folderOpenEpoch.current) { setOuting([id]); setWorkspace('develop'); } }} /> : <Library onRemove={openRemoval} removalDisabled={removalDisabled} classificationBusy={!!state.reviewBatch?.running || modal !== null} onClassify={patch => { void classify(patch); }} autoAdvance={autoAdvance} onAutoAdvance={setAutoAdvance} focusId={cullingFocus} onFocusHandled={() => setCullingFocus(null)} actions={<div className="library-comparison-actions">{reuseMenu}<button ref={compareButton} disabled={!!comparisonReason} aria-describedby={comparisonReason ? 'comparison-selection-help' : undefined} title={comparisonReason ?? undefined} onClick={compareSelected}>Compare selected</button>{comparisonReason && <span id="comparison-selection-help" className="visually-hidden">{comparisonReason}</span>}<MergeMenu disabled={busy || state.loading || !!eligibility.reason} reason={busy || state.loading ? 'Wait for the current operation before merging.' : eligibility.reason} available={eligibility} onChoose={launchMerge} /></div>} images={results} totalCount={state.images.length} view={view} onViewChange={updateView} selection={safeSelection} onSelect={selectBrowse} onClear={() => { setSelection(emptySelection); updateView({ browseId: null }); }} onSelectAll={() => { ++navigationEpoch.current; setSelection({ ids: [...resultIds], primaryId: safeSelection.primaryId ?? resultIds[0] ?? null, anchorId: null }); }} onOpen={id => void openInDevelop(id)} busy={busy || state.loading} importDisabled={importDisabled} onImport={() => { if (!importDisabled) fileInput.current?.click(); }} onDropFiles={importFiles} />}</div> : <div className={`workspace ${!selected ? 'empty' : ''}`}>
      <main className="main-pane">
        <div className="image-toolbar"><div className="file-heading"><span className="eyebrow">DEVELOP <span aria-hidden="true">/</span></span><strong title={selected?.filename}>{selected?.filename ?? 'Untitled workspace'}</strong></div><div className="save-indicator"><span data-testid="save-status" role="status" aria-live="polite">{state.saveStatus}</span>{state.saveStatus === 'Save failed' && <button disabled={busy} onClick={() => { if (state.selectedId) void editor.recoverWrite(state.selectedId); }}>Retry save</button>}</div>
        <nav className="photograph-navigation" aria-label="Outing navigation">
          <button aria-label="Previous photograph" title="Previous photograph" disabled={busy || state.loading || outingIndex <= 0} onClick={() => { if (!busy && outingIndex > 0) void editor.select(outingImages[outingIndex - 1].id); }}>←</button>
          <button aria-label="Next photograph" title="Next photograph" disabled={busy || state.loading || outingIndex < 0 || outingIndex >= outingImages.length - 1} onClick={() => { if (!busy && outingIndex >= 0 && outingIndex < outingImages.length - 1) void editor.select(outingImages[outingIndex + 1].id); }}>→</button>
        </nav>
        </div>
        {selected && <div className="edit-toolbar"><div className="history-actions">{reuseMenu}
          <button aria-label="Undo" title="Undo (Ctrl / ⌘ Z)" aria-keyshortcuts="Control+Z Meta+Z" disabled={!state.canUndo || busy || state.before} onClick={() => editor.undo()}>↶ <span>Undo</span></button>
          <button aria-label="Redo" title="Redo (Ctrl / ⌘ Shift Z)" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z" disabled={!state.canRedo || busy || state.before} onClick={() => editor.redo()}>↷ <span>Redo</span></button>
          <button disabled={!selected || busy || state.before} onClick={() => editor.reset()}>Reset edits</button>
          <button disabled={!selected || busy || state.loading || state.before} onClick={() => setModal('frame')}>Frame</button>
        </div><button className="compare-button" aria-pressed={state.before} disabled={!selected || busy} onClick={() => void editor.setBefore(!state.before)}>Before <kbd aria-hidden="true">B</kbd></button></div>}
        <section className={`stage ${dragging ? 'dragging' : ''}`} aria-label="Photograph workspace"
          onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true); }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); importFiles(event.dataTransfer.files); }}>
          {dragging && <div className="drop-overlay">Drop photographs to import</div>}
          {selected ? <>
            {state.preview ? <PhotoViewer key={`${selected.id}:${recordToken(selected)}`} preview={state.preview} previewFrame={state.previewFrame} alt={`${state.previewBefore ? 'Before' : 'Edited'} preview of ${selected.filename}`} inspection={{ image: selected, adjustments: state.adjustments ?? defaults(selected.kind), before: state.before, disabled: busy || state.loading || modal !== null, fetchDetail: api.detail }} /> : <p role="status" className="render-placeholder">{state.previewBusy ? 'Rendering preview…' : 'Preview unavailable. Reconnect to try again.'}</p>}
            {state.previewBusy && <div className="render-status" role="status"><i className="spinner" />{state.before ? 'Rendering before…' : 'Updating preview…'}</div>}
            {state.previewError && <div className="preview-error" role="alert"><strong>{state.preview ? 'Preview out of date' : 'Preview unavailable'}</strong><span>{state.previewError}</span><button disabled={busy} onClick={() => void editor.retryPreview()}>Retry preview</button></div>}
            {state.preview && <div className="view-label">{state.previewBefore ? (selected.kind === 'hdr' ? 'BEFORE · DEFAULT HDR TONE MAP' : selected.kind === 'noise' ? 'BEFORE · NOISE MASTER' : selected.kind === 'focus' ? 'BEFORE · FOCUS MASTER' : 'BEFORE · CAMERA DECODE') : 'EDITED'}</div>}
          </> : state.loading ? <p className="render-placeholder" role="status"><i className="spinner" /> Connecting to local service…</p> : <div className="empty-state">
            <div className="empty-symbol" aria-hidden="true"><svg viewBox="0 0 80 80"><path d="M12 24V12h12m32 0h12v12m0 32v12H56m-32 0H12V56" /><rect x="23" y="25" width="34" height="30" rx="2" /><circle cx="34" cy="35" r="3" /><path d="m24 48 10-8 8 7 7-5 7 5" /></svg></div>
            <p className="eyebrow">A LITTLE SPACE TO CREATE</p>
            <h2>Your photographs, your workspace.</h2>
            <p>Open a shoot or a single photograph.<br />The local service keeps working copies; your original files stay untouched.</p>
            <button className="primary" disabled={busy} onClick={() => fileInput.current?.click()}>Open photos <span aria-hidden="true">↗</span></button><span className="drop-hint">or drop them anywhere on the canvas</span>
            <small>Canon CR2 · DNG · other RAW formats · JPEG · PNG<br />Up to 64 MiB per file</small>
          </div>}
        </section>
        <div className="image-meta"><span>{selected ? `${selected.kind === 'hdr' ? 'HDR' : selected.kind === 'noise' ? 'NOISE' : selected.kind === 'focus' ? 'FOCUS' : selected.is_raw ? 'RAW' : 'IMAGE'} · ${selected.width.toLocaleString()} × ${selected.height.toLocaleString()} px` : 'READY WHEN YOU ARE'}</span><span>{state.preview ? `${state.preview.width} × ${state.preview.height} preview` : 'Non-destructive editing'}</span></div>
        {state.images.length > 0 && <section className="library" aria-label="Local library">
          <div className="section-heading"><h2>Library <span>{state.images.length}</span></h2><div className="library-actions"><button aria-expanded={filmstripOpen} aria-controls="library-filmstrip" onClick={() => setFilmstripOpen(!filmstripOpen)}>{filmstripOpen ? 'Hide filmstrip' : 'Show filmstrip'}</button><button disabled={busy || state.loading} onClick={() => void editor.load()} aria-label="Refresh library" title="Refresh saved library">↻</button><span>{state.images.some(image => image.source?.kind === 'linked') ? 'LOCAL CATALOG' : 'LOCAL COPIES'}</span><button disabled={!selected || busy} title={selected?.source?.kind === 'linked' ? 'Remove app caches and edits' : selected ? `Delete local copy of ${selected.filename}` : 'Select an image to delete'} onClick={() => setModal('delete')}>Delete selected</button></div></div>
          {filmstripOpen && <Filmstrip images={outingImages} selectedId={state.selectedId} disabled={busy} onSelect={id => void editor.select(id)} />}
        </section>}
      </main>
      {selected && <aside className="develop-panel" aria-label="Develop adjustments"><div className="panel-heading"><h2>Develop</h2><span>NON-DESTRUCTIVE</span></div>
        <Histogram preview={state.preview} before={state.previewBefore} busy={state.previewBusy} />
        <Controls kind={selected?.kind} adjustments={state.adjustments} disabled={!selected || busy || state.loading || state.before || modal !== null} onChange={(patch) => editor.change(patch)} onPickWhiteBalance={() => setModal('white-balance')} />
        <section className="control-section" aria-label="Local exposure adjustments">
          <button disabled={busy || state.loading || state.before || modal !== null} onClick={event => { localMaskOpener.current = event.currentTarget; setModal('local-masks'); }}>Local adjustments</button>
          <p className="panel-note">Linear and radial exposure masks for selected parts of the photograph.</p>
        </section>
        <DetailControls detail={state.adjustments?.detail} disabled={busy || state.loading || state.before || modal !== null} onChange={detail => editor.change({ detail })} />
        <LensControls imageId={selected.id} lens={state.adjustments?.lens} disabled={busy || state.loading || state.before || modal !== null} onChange={lens => editor.change({ lens })} />
        {selected?.kind === 'hdr' && <section className="control-section hdr-master">
          <button disabled={busy} onClick={() => void downloadMaster()}>Download HDR master</button>
          <p className="panel-note">Float32 linear-sRGB TIFF radiance, not display-ready. Current edits are not baked in. Use Export for an edited JPEG or PNG.</p>
          {selected.hdr?.warnings?.map((warning, index) => <p className="panel-note" key={index}>{warning}</p>)}
        </section>}
        {selected?.kind === 'focus' && <section className="control-section hdr-master">
          <button disabled={busy} onClick={() => void downloadMaster()}>Download focus master</button>
          <p className="panel-note">Unedited float32 linear-sRGB TIFF, not display-ready and not a depth map. Use Export for an edited JPEG or PNG.</p>
          {selected.focus?.warnings?.map((warning, index) => <p className="panel-note" key={index}>{warning}</p>)}
        </section>}
        {selected?.kind === 'noise' && <section className="control-section hdr-master">
          <button disabled={busy} onClick={() => void downloadMaster()}>Download noise master</button>
          <p className="panel-note">Float32 TIFF of the unedited linear-sRGB noise master, not display-ready. Current edits are not baked in. Use Export for an edited JPEG or PNG.</p>
          <NoiseProvenance image={selected} images={state.images} />
          {selected.noise?.warnings?.map((warning, index) => <p className="panel-note" key={index}>{warning}</p>)}
        </section>}
        <details className="adjustment-disclosure"><summary>Curves</summary><CurveEditor key={state.selectedId} points={state.adjustments?.curve ?? defaults().curve} disabled={!selected || busy || state.before} onChange={(curve) => editor.change({ curve })} /></details>
      </aside>}
    </div>}
    {state.editBatch && !reuseExpanded && <button className="edit-reuse-reopen" onClick={() => setReuseExpanded(true)}>Edit reuse results</button>}
    {state.editBatch && reuseExpanded && <section className="edit-reuse-results" aria-label="Edit reuse results">
      <p role="status">{state.editBatch.running ? `Applying edits · ${state.editBatch.current ?? 'Waiting for current saves'}` : 'Edit reuse complete'} · {state.editBatch.results.length} of {state.editBatch.total}</p>
      {state.editBatch.running && <progress aria-label="Edit reuse progress" max={state.editBatch.total} value={state.editBatch.results.length} />}
      <div className="edit-reuse-result-controls">
        {state.editBatch.running && <button disabled={state.editBatch.cancelling} onClick={() => editor.cancelEditApply()}>Cancel applying</button>}
        <button onClick={() => setReuseExpanded(false)}>{state.editBatch.running ? 'Hide edit reuse results' : 'Close'}</button>
      </div>
      {state.editBatch.running && <span>{state.editBatch.cancelling ? 'Stopping after the current request.' : 'Cancellation finishes the current request; completed edits remain.'}</span>}
      <ul>{state.editBatch.results.map(result => <li key={result.id}>{result.filename}: {result.status}{result.message ? ` · ${result.message}` : ''}{state.writeIssues.some(issue => issue.id === result.id) && <button disabled={busy} onClick={() => { setRecoveryId(result.id); setModal('recover'); }}>Review recovery</button>}</li>)}</ul>
    </section>}
    {state.reviewBatch && reviewExpanded && <div className="review-results"><section aria-label="Classification results">
      <button className="review-hide" onClick={() => setReviewExpanded(false)}>Hide classification results</button>
      <p role="status">{state.reviewBatch.running ? 'Saving classifications' : 'Classifications complete'} · {state.reviewBatch.succeeded.length} succeeded · {state.reviewBatch.failed.length} failed</p>
      <details open={state.reviewBatch.failed.length > 0}><summary>Classification filenames</summary><ul>{state.reviewBatch.succeeded.map(item => <li key={item.id}>{item.filename}: saved</li>)}{state.reviewBatch.failed.map(item => <li key={item.id}>{item.filename}: {item.message}</li>)}</ul></details>
    </section></div>}
    {state.importing && <div role="status" className="toast">{state.importing}</div>}
    {state.error && !modal && <div role="alert" className="error-banner">{state.error}<div className="error-actions"><button disabled={busy || state.loading} onClick={() => void editor.load()}>Reconnect</button><button onClick={() => editor.dismissError()}>Dismiss</button></div></div>}
    {notice && <div className="toast" role="status">{notice}<button aria-label="Dismiss notification" onClick={() => setNotice('')}>×</button></div>}
    {(modal === 'copy' || modal === 'paste') && reuse?.transfer && <EditTransferDialog mode={modal} sourceLabel={reuse.sourceLabel} transfer={reuse.transfer} targets={reuse.targets} busy={busy} error={reuseError} onConfirm={transfer => confirmReuse(reuse, transfer)} onClose={closeReuse} />}
    {modal === 'presets' && reuse && <PresetDialog sourceTransfer={captureIsCurrent(reuse, true) ? reuse.transfer : null} sourceLabel={captureIsCurrent(reuse, true) ? reuse.sourceLabel : 'No current single source. Close and select one photograph to save a preset.'} canApply={!busy && captureIsCurrent(reuse) && reuse.targets.length > 0} onClose={closeReuse} onApply={(transfer, sourceLabel) => {
      if (busy || !captureIsCurrent(reuse)) { setReuseError('The targets changed. Close and select current photographs again.'); return; }
      const capture = { ...reuse, transfer: structuredClone(transfer), sourceLabel };
      reuseActive.current = capture; setReuse(capture); setReuseError(null); setModal('paste');
    }} />}
    {modal === 'recover' && recoveryId && <Dialog title="Recover saved edits" locked={busy} onClose={() => setModal(null)}>
      <p>{state.images.find(image => image.id === recoveryId)?.filename ?? recoveryId}</p>
      <p>{state.writeIssues.find(issue => issue.id === recoveryId)?.message ?? 'This draft has already been recovered.'}</p>
      <p>Save my draft replaces current saved settings with the preserved live draft, not the unconfirmed paste. This checks the current source and saved settings again; it does not erase your undo history.</p>
      <div className="dialog-actions"><button data-initial-focus disabled={busy} onClick={() => setModal(null)}>Cancel</button><button disabled={busy} onClick={async () => { if (await editor.recoverWrite(recoveryId, true)) setModal(null); }}>Save my draft</button></div>
    </Dialog>}
    {modal === 'local-masks' && selected && state.adjustments && <LinearGradientDialog key={`${selected.id}:${recordToken(selected)}`} image={selected} adjustments={state.adjustments} disabled={busy || state.loading || state.before} canUndo={state.canUndo} canRedo={state.canRedo} onChange={local_masks => editor.change({ local_masks })} onUndo={() => editor.undo()} onRedo={() => editor.redo()} onClose={closeLocalMasks} />}
    {modal === 'white-balance' && selected && state.adjustments && <WhiteBalanceDialog key={`${selected.id}:${recordToken(selected)}`} image={selected} adjustments={state.adjustments} disabled={busy || state.loading || state.before} onChange={patch => editor.change(patch)} onClose={() => setModal(null)} />}
    {modal === 'frame' && selected && state.adjustments && <FrameDialog key={`${selected.id}:${recordToken(selected)}`} image={selected} adjustments={state.adjustments} disabled={busy || state.loading || state.before} canUndo={state.canUndo} canRedo={state.canRedo} onChange={frame => editor.change({ frame })} onUndo={() => editor.undo()} onRedo={() => editor.redo()} onClose={() => setModal(null)} />}
    {modal === 'noise' && !unavailableProgress && <NoiseDialog key={progressOnly ? 'progress' : mergeKey} {...(progressOnly ? {} : mergeSeed)} state={state} onStack={request => void editor.startNoise(request)} onCancel={() => void editor.cancelNoise()} onClose={() => setModal(null)} />}
    {modal === 'focus' && !unavailableProgress && <FocusDialog key={progressOnly ? 'progress' : mergeKey} {...(progressOnly ? {} : mergeSeed)} state={state} onStack={request => void editor.startFocus(request)} onCancel={() => void editor.cancelFocus()} onClose={() => setModal(null)} />}
    {modal === 'hdr' && !unavailableProgress && <HDRDialog key={progressOnly ? 'progress' : mergeKey} {...(progressOnly ? {} : mergeSeed)} state={state} onMerge={(request) => void editor.startHDR(request)} onCancel={() => void editor.cancelHDR()} onClose={() => setModal(null)} />}
    {unavailableProgress && <Dialog title={unavailableProgress.title} locked={false} onClose={() => setModal(null)}><p role="alert">{unavailableProgress.error}</p><div className="dialog-actions"><button onClick={() => setModal(null)}>Close</button></div></Dialog>}
    {modal === 'export' && <ExportDialog targets={state.exportTargets ?? []} busy={state.exportCapturing || state.exportBusy} error={state.exportError} onClose={closeExport}
      onPrepare={(settings, source) => { const pending = editor.startExport(settings, source); if (editor.getSnapshot().exportBusy) { exportOpen.current = false; exportSeen.current = true; setModal('export-progress'); } void pending; }} />}
    {modal === 'export-progress' && <ExportProgress job={state.exportJob} busy={!state.exportJob ? state.exportBusy : state.exportBusy && !state.exportError && !['queued', 'running'].includes(state.exportJob.status) && !['pending', 'running'].includes(state.exportJob.archive.status)} error={state.exportError} cancelling={state.exportCancelling}
      onCancel={() => void editor.cancelExport()} onRetryStatus={() => void editor.retryExportStatus()} onRetryArchive={() => void editor.retryExportArchive()}
      onDiscard={() => void editor.discardExport()} onClose={() => setModal(null)} />}
    {modal === 'remove' && removal && <Dialog title="Remove from library?" locked={state.deleting} onClose={closeRemoval}>
      <p className="dialog-description">Remove {removal.targets.length} {removal.targets.length === 1 ? 'photograph' : 'photographs'} from this library?</p>
      <ul className="library-removal-targets">{removal.targets.map(image => <li key={image.id}>{image.filename}</li>)}</ul>
      <p>Original files stay untouched. App-managed copies, caches and saved edits move to Recently removed.</p>
      <p className="panel-note">Restore them at any time, or explicitly delete them permanently there. No automatic expiry. Pending edits must be saved before removal.</p>
      {(removalInvalid || removalError) && <p role="alert">{removalInvalid ?? removalError}</p>}
      <div className="dialog-actions"><button data-initial-focus disabled={state.deleting} onClick={closeRemoval}>Cancel</button><button className="danger" disabled={busy || state.loading || !!state.reviewBatch?.running || !!removalInvalid} onClick={() => void confirmRemoval()}>Remove from library</button></div>
    </Dialog>}
    {modal === 'delete' && selected && <Dialog title="Remove from library?" locked={state.deleting} onClose={() => setModal(null)}>
      <p className="dialog-description">Remove <strong>{selected.filename}</strong> and its edits from this library? Your source file will not be touched.</p>
      <p className="panel-note">App-managed photographs and saved edits move to Recently removed. You can restore them there; no automatic expiry. Pending edits must be saved first.</p>
      {state.error && <p className="dialog-error" role="alert">{state.error}</p>}
      <div className="dialog-actions"><button data-initial-focus disabled={state.deleting} onClick={() => setModal(null)}>Cancel</button><button className="danger" disabled={state.deleting} onClick={async () => { await editor.removeSelected(outingImages.map(image => image.id)); if (!editor.getSnapshot().error) setModal(null); }}>{state.deleting ? 'Removing…' : 'Remove from library'}</button></div>
    </Dialog>}
    <footer className="app-footer"><span><i className={`status-dot ${!state.health ? 'offline' : ''}`} />{state.health ? 'Local processing. Original files untouched.' : 'Waiting for local service'}</span><span>{state.health?.raw_supported === false ? 'RAW decoder unavailable · JPEG / PNG supported' : '8-bit sRGB export · No cloud'}</span></footer>
  </div>;
}
