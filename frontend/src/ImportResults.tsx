import type { Ref } from 'react';
import type { ImportResult } from './editor';
import './LibraryManagement.css';

export function ImportResults({ sectionRef, result, survivingIds, disabled, onShow, onChoose, onHide }: {
  sectionRef?: Ref<HTMLElement>;
  result: ImportResult & { added: { id: string; filename: string }[] };
  survivingIds: string[]; disabled: boolean; onShow: (ids: readonly string[]) => void; onChoose: () => void; onHide: () => void;
}) {
  return <section ref={sectionRef} tabIndex={-1} className="library-operation-results" aria-label="Import results">
    <div className="library-result-heading"><p role="status">Import complete · {result.addedIds.length} added · {result.failed.length} failed</p><button aria-label="Hide import results" onClick={onHide}>×</button></div>
    {!!survivingIds.length && <button className="library-result-show" disabled={disabled} aria-describedby="import-reveal-help" onClick={() => { if (!disabled) onShow(survivingIds); }}>Show imported photos</button>}
    <details open={result.failed.length > 0}><summary>Import filenames and options</summary>
      {!!survivingIds.length && <p id="import-reveal-help">Show in Catalog; clears search and filters and sorts newest first. Develop edits stay unchanged.</p>}
      <button disabled={disabled} onClick={onChoose}>{result.failed.length ? 'Choose another file' : 'Import more'}</button>
      <ul>
        {result.added.map(image => <li key={image.id}>{image.filename}: added{!survivingIds.includes(image.id) ? ' (no longer in Catalog)' : ''}</li>)}
        {result.failed.map((error, index) => <li key={index}>{error.filename}: {error.message}</li>)}
      </ul>
    </details>
  </section>;
}
