import { useState } from 'react';
import { isOriginal } from './focus';
import type { ImageRecord } from './types';
import type { EditorState } from './editor';

/** Status can arrive before its busy flag during polling/resume. */
export function mergeAdmissionBlocked(state: EditorState): boolean {
  return state.loading || state.hdrBusy || state.focusBusy || state.noiseBusy ||
    [state.hdrJob, state.focusJob, state.noiseJob].some(job => job?.status === 'queued' || job?.status === 'running');
}

export interface MergeSeedProps {
  initialIds?: string[];
  initialReferenceId?: string | null;
  candidateIds?: string[];
}

/** Action props are mount snapshots, not controlled selection state. */
export function useMergeSeed(images: ImageRecord[], props: MergeSeedProps) {
  const [scope] = useState(() => props.candidateIds === undefined ? undefined : new Set(props.candidateIds));
  const [ids, setIds] = useState(() => [...(props.initialIds ?? [])]);
  const [reference, setReference] = useState(() => ids.includes(props.initialReferenceId ?? '') ? props.initialReferenceId! : ids[0] ?? '');
  const originals = images.filter(image => isOriginal(image) && (scope === undefined || scope.has(image.id)));
  return { originals, ids, setIds, reference, setReference };
}
