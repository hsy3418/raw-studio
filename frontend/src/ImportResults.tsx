import { useRef, type Ref } from 'react';
import type { ImportResult, ImportCopyChoice } from './editor';
import './LibraryManagement.css';

export function ImportResults({ sectionRef, result, survivingIds, existingIds = result.duplicates?.map(item => item.image.id) ?? [], disabled, expanded = false, onCopy, onShow, onChoose, onHide }: {
  sectionRef?: Ref<HTMLElement>;
  result: ImportResult & { added: { id: string; filename: string }[] };
  existingIds?: string[]; expanded?: boolean;
  onCopy?: (duplicate: ImportCopyChoice) => void;
  survivingIds: string[]; disabled: boolean; onShow: (ids: readonly string[]) => void; onChoose: () => void; onHide: () => void;
}) {
  const rowKeys = useRef({ next: 0, keys: new WeakMap<object, number>() });
  const choices = [...(result.duplicates ?? []), ...(result.checkIncomplete ?? [])].map(duplicate => {
    let key = rowKeys.current.keys.get(duplicate);
    if (key === undefined) { key = rowKeys.current.next++; rowKeys.current.keys.set(duplicate, key); }
    return { duplicate, key };
  });
  return <section ref={sectionRef} tabIndex={-1} className="library-operation-results" aria-label="Import results">
    <div className="library-result-heading"><p role="status">Import complete · {result.addedIds.length} added{(result.failed.length > 0 || !choices.length) && <> · {result.failed.length} failed</>}{!!result.duplicates?.length && <> · {result.duplicates.length} duplicate{result.duplicates.length === 1 ? '' : 's'} skipped</>}{!!result.checkIncomplete?.length && <> · {result.checkIncomplete.length} duplicate check{result.checkIncomplete.length === 1 ? '' : 's'} incomplete</>}</p><button aria-label="Hide import results" onClick={onHide}>×</button></div>
    {!!survivingIds.length && <button className="library-result-show" disabled={disabled} aria-describedby="import-reveal-help" onClick={() => { if (!disabled) onShow(survivingIds); }}>Show imported photos</button>}
    {!!existingIds.length && <button className={`library-result-existing${!survivingIds.length ? ' library-result-primary' : ''}`} disabled={disabled} aria-describedby="import-reveal-help" onClick={() => { if (!disabled) onShow([...new Set(existingIds)]); }}>Show existing photos</button>}
    <details open={expanded || (!choices.length && result.failed.length > 0)}><summary>{result.duplicates?.length ? (result.checkIncomplete?.length ? 'Review duplicates and incomplete checks' : 'Review duplicates') : result.checkIncomplete?.length ? 'Review incomplete checks' : 'Import filenames and options'}</summary>
      {!!(survivingIds.length || existingIds.length) && <p id="import-reveal-help">Show in Catalog; clears search and filters and sorts newest first. Develop edits stay unchanged.</p>}
      <button disabled={disabled} onClick={onChoose}>{result.failed.length ? 'Choose another file' : 'Import more'}</button>
      <ul>
        {result.added.map(image => <li key={image.id}>{image.filename}: added{!survivingIds.includes(image.id) ? ' (no longer in Catalog)' : ''}</li>)}
        {choices.map(({ duplicate, key }) => <li className="library-import-duplicate" key={`duplicate-${key}`}>
          <span id={`import-duplicate-${key}`}>{duplicate.file.name}: {'image' in duplicate ? <>duplicate skipped · already in Library as {duplicate.image.filename}{!existingIds.includes(duplicate.image.id) ? ' (no longer in Catalog or source changed)' : ''}</> : <>duplicate check incomplete · {duplicate.message} No copy was imported. You can explicitly import another copy without duplicate checking.</>}</span>
          <button disabled={disabled} aria-describedby={`import-duplicate-${key}`} onClick={() => { if (!disabled) onCopy?.(duplicate); }}>Import another copy</button>
        </li>)}
        {result.failed.map((error, index) => <li key={index}>{error.filename}: {error.message}</li>)}
      </ul>
    </details>
  </section>;
}
