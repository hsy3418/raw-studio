// Classify only witnessed named-discard diagnostics; retain errors and proof.
export function verifiedDiscardDiagnostic(error, result, origin) {
  const row = error.channel === 'browser-request'
    ? result.browserRequests.find(item => item.id === error.requestId) : null;
  const url = row?.url ?? error.location?.url;
  const phase = row?.phase ?? error.phase;
  if (!url || !phase?.endsWith(':named-discard')) return null;
  const prefix = `${origin}/api/export/jobs/`;
  if (!url.startsWith(prefix)) return null;
  const jobId = url.slice(prefix.length);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(jobId)) return null;
  if (!result.samples.some(sample => sample.flow === 'named-discard-complete' && sample.jobId === jobId && sample.phase === phase)) return null;
  const deletion = result.transportRequests.find(item => item.phase === phase && item.url === url
    && item.method === 'DELETE' && item.status === 204 && item.error === null && Number.isFinite(item.endMs));
  if (!deletion) return null;
  const absence = result.transportRequests.find(item => item.phase === phase && item.url === url
    && item.method === 'GET' && item.status === 404 && item.error === null
    && Number.isFinite(item.startMs) && item.startMs >= deletion.endMs);
  if (!absence) return null;
  let classification;
  if (error.channel === 'browser-request' && row?.method === 'DELETE' && row.status === 204
    && error.error?.errorText === 'net::ERR_ABORTED') {
    classification = 'browser-discard-channel-event-after-verified-deletion';
  } else if (error.channel === 'console-error' && /status of 404\b/.test(error.message ?? '')) {
    classification = 'expected-absence-read-after-verified-discard';
  } else return null;
  return { classification, evidence: { jobId, deleteRequestId: deletion.id, absenceRequestId: absence.id } };
}
