import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as events from './batch_export_events.mjs';

// Observer-only unit fixtures, not job responses or benchmark measurements.
const origin = 'http://127.0.0.1:8000';
const jobId = 'aa22028d-7c3e-4938-a8ee-2523ea635855';
const url = `${origin}/api/export/jobs/${jobId}`;
const phase = 'flow:named-discard';
function fixture() {
  return {
    samples: [{ flow: 'named-discard-complete', jobId, phase }],
    transportRequests: [
      { id: 1, url, phase, method: 'DELETE', status: 204, error: null, endMs: 10 },
      { id: 2, url, phase, method: 'GET', status: 404, error: null, startMs: 11 },
    ],
    browserRequests: [{ id: 3, url, phase, method: 'DELETE', status: 204 }],
  };
}
const abort = { channel: 'browser-request', requestId: 3, error: { errorText: 'net::ERR_ABORTED' }, phase };
const absent = { channel: 'console-error', location: { url }, phase, message: 'Failed to load resource: the server responded with a status of 404 (Not Found)' };
const classify = (error, result) => events.verifiedDiscardDiagnostic?.(error, result, origin) ?? null;
test('retains a witnessed discard-channel event with exact wire proof', () => {
  assert.deepEqual(classify(abort, fixture()), { classification: 'browser-discard-channel-event-after-verified-deletion', evidence: { jobId, deleteRequestId: 1, absenceRequestId: 2 } });
});
test('marks the expected post-discard absence read, not a generic 404', () => {
  assert.equal(classify(absent, fixture())?.classification, 'expected-absence-read-after-verified-discard');
});
for (const mutation of ['no-ui-completion', 'no-delete', 'failed-delete', 'failed-absence', 'early-absence', 'other-phase', 'other-job']) {
  test(`keeps unresolved errors when ${mutation}`, () => {
    const result = fixture();
    if (mutation === 'no-ui-completion') result.samples = [];
    if (mutation === 'no-delete') result.transportRequests.shift();
    if (mutation === 'failed-delete') result.transportRequests[0].status = 500;
    if (mutation === 'failed-absence') result.transportRequests[1].error = 'disconnected';
    if (mutation === 'early-absence') result.transportRequests[1].startMs = 9;
    if (mutation === 'other-phase') result.transportRequests[0].phase = 'different:named-discard';
    if (mutation === 'other-job') result.transportRequests[1].url += '/different';
    assert.equal(classify(abort, result), null); assert.equal(classify(absent, result), null);
  });
}
test('does not reclassify other network errors or non-404 console errors', () => {
  assert.equal(classify({ ...abort, error: { errorText: 'net::ERR_FAILED' } }, fixture()), null);
  assert.equal(classify({ ...absent, message: 'status of 500' }, fixture()), null);
});
