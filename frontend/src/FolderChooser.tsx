import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { Dialog } from './Dialog';
import type { FolderBrowserListing, FolderPlace, FolderRoot } from './types';

const message = (error: unknown) => error instanceof Error ? error.message : 'Folder request failed. Please try again.';
export function FolderChooser({ onRegistered, onClose }: { onRegistered: (root: FolderRoot) => void; onClose: () => void }) {
  const [places, setPlaces] = useState<FolderPlace[]>([]);
  const [location, setLocation] = useState({ placeId: '', directory: '', offset: 0 });
  const [listing, setListing] = useState<FolderBrowserListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [path, setPath] = useState('');
  const [retry, setRetry] = useState(0);
  const epoch = useRef(0);
  const request = useRef<AbortController | null>(null);
  function invalidate() { ++epoch.current; request.current?.abort(); }
  function close() { if (saving) return; invalidate(); onClose(); }
  function navigate(placeId: string, directory = '', offset = 0) {
    invalidate(); setListing(null); setLoading(true); setError('');
    setLocation({ placeId, directory, offset });
  }
  useEffect(() => {
    const token = ++epoch.current;
    const controller = new AbortController(); request.current = controller;
    setLoading(true); setError('');
    void (async () => {
      try {
        if (!location.placeId) {
          const value = await api.folderPlaces(controller.signal);
          if (token !== epoch.current || controller.signal.aborted) return;
          setPlaces(value.places);
          const home = value.places.find(place => place.name === 'Home') ?? value.places[0];
          if (home) setLocation({ placeId: home.id, directory: '', offset: 0 });
        } else {
          const value = await api.folderBrowserEntries(location.placeId, location.directory, location.offset, controller.signal);
          if (token !== epoch.current || controller.signal.aborted) return;
          const lastOffset = Math.max(0, Math.ceil(value.total / 48) - 1) * 48;
          if (location.offset > lastOffset) { navigate(location.placeId, location.directory, lastOffset); return; }
          setListing(value);
        }
      } catch (error) { if (token === epoch.current && !controller.signal.aborted) setError(message(error)); }
      finally { if (token === epoch.current && !controller.signal.aborted) setLoading(false); }
    })();
    return () => { controller.abort(); };
  }, [location, retry]);
  useEffect(() => () => invalidate(), []);
  async function register(manual = false) {
    if (saving || (!manual && (loading || !listing))) return;
    invalidate(); const token = epoch.current;
    const controller = new AbortController(); request.current = controller;
    setSaving(true); setError('');
    try {
      const root = manual ? await api.addFolder(path, controller.signal) : await api.registerFolder(location.placeId, location.directory, controller.signal);
      if (token === epoch.current && !controller.signal.aborted) onRegistered(root);
    } catch (error) { if (token === epoch.current && !controller.signal.aborted) setError(message(error)); }
    finally { if (token === epoch.current && !controller.signal.aborted) setSaving(false); }
  }
  const place = places.find(place => place.id === location.placeId);
  return <Dialog title="Choose disk folder" locked={saving} onClose={close}>
    <p className="dialog-description">Folders on the computer running the local service, not the remote browser’s disk. Originals stay on disk.</p>
    <nav aria-label="Folder places" className="chooser-navigation">{places.map(place => <button key={place.id} disabled={saving} aria-pressed={place.id === location.placeId} onClick={() => navigate(place.id)}>{place.name}</button>)}</nav>
    {place && <nav aria-label="Choose folder breadcrumb" className="chooser-navigation"><button disabled={saving || !location.directory} onClick={() => navigate(place.id, location.directory.split('/').slice(0, -1).join('/'))}>Parent folder</button><button disabled={saving} onClick={() => navigate(place.id)}>{place.name}</button>{location.directory.split('/').filter(Boolean).map((part, index, parts) => <button key={index} disabled={saving} onClick={() => navigate(place.id, parts.slice(0, index + 1).join('/'))}>{part}</button>)}</nav>}
    {loading && <p role="status">Loading folders…</p>}
    {error && <div role="alert">{error}<button disabled={saving} onClick={() => { invalidate(); setRetry(value => value + 1); }}>Retry folder chooser</button></div>}
    <div className="chooser-entries">{listing?.entries.slice(0, 48).map(entry => <button key={entry.directory} disabled={saving || loading} aria-label={`Open folder ${entry.name}`} onClick={() => navigate(location.placeId, entry.directory)}>{entry.name}</button>)}</div>
    {!loading && listing?.total === 0 && <p>No subfolders. You can use this folder.</p>}
    {listing?.truncated && <p>Listing truncated · only the first 5,000 directory entries were examined.</p>}
    {!!listing?.skipped_unsupported_names && <p>{listing.skipped_unsupported_names} entries have unsupported filenames and were omitted.</p>}
    {listing && <div className="chooser-navigation"><button disabled={loading || saving || location.offset === 0} onClick={() => navigate(location.placeId, location.directory, location.offset - 48)}>Previous folders</button><span>Page {location.offset / 48 + 1} of {Math.max(1, Math.ceil(listing.total / 48))}</span><button disabled={loading || saving || location.offset + 48 >= listing.total} onClick={() => navigate(location.placeId, location.directory, location.offset + 48)}>Next folders</button></div>}
    <details><summary>Advanced path</summary><form onSubmit={event => { event.preventDefault(); void register(true); }}>
      <p className="panel-note">Local absolute path, for example /Users/name/Pictures or /Volumes/Drive/Photos.</p>
      <div className="dialog-field"><label htmlFor="folder-path">Folder path</label><input id="folder-path" value={path} onChange={event => setPath(event.target.value)} disabled={saving} required maxLength={4096} /></div>
      <button type="submit" disabled={saving || !path.trim()}>Add folder</button>
    </form></details>
    <div className="dialog-actions"><button data-initial-focus disabled={saving} onClick={close}>Cancel</button><button disabled={saving || loading || !listing || !!error} onClick={() => void register()}>{saving ? 'Adding…' : 'Use this folder'}</button></div>
  </Dialog>;
}
