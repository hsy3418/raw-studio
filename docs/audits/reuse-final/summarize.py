"""Read-only measurement aggregation; writes only this final evidence directory."""
from pathlib import Path
from collections import Counter
import hashlib
import json
import math
import re
import socket
import statistics
import subprocess

OUT = Path(__file__).resolve().parent
ROOT = OUT.parents[2]
BASE = OUT.parent / 'reuse-baseline'
AFTER = OUT.parent / 'reuse-after'
def read(p): return json.loads(p.read_text())
def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def save(name, data): (OUT / name).write_text(json.dumps(data, indent=2) + '\n')
def stats(values):
    values = list(values)
    return {'n': len(values), 'median_ms': statistics.median(values), 'p95_ms': sorted(values)[math.ceil(len(values)*.95)-1], 'samples_ms': values}
def pair(before, final):
    return {'before': stats(before), 'final': stats(final), 'delta_median_ms': statistics.median(final)-statistics.median(before), 'delta_median_pct': (statistics.median(final)/statistics.median(before)-1)*100}
def normalized(path):
    path = re.sub(r'/api/(images|presets)/[^/]+', r'/api/\1/{id}', path)
    return re.sub(r'/assets/[^/]+\.(js|css)$', r'/assets/bundle.\1', path)
def counts(rows):
    return dict(sorted(Counter(r['method']+' '+normalized(r['path']) for r in rows).items()))
def concurrency(rows):
    assert all('endMs' in r for r in rows), 'incomplete request intervals'
    events = sorted([(r['startMs'], 1) for r in rows]+[(r['endMs'], -1) for r in rows])
    running = peak = 0
    for _, delta in events:
        running += delta
        peak = max(peak, running)
    assert running == 0
    return peak

b = read(BASE/'browser.json'); a = read(OUT/'browser.json')
bd = read(BASE/'detail.json'); ad = read(OUT/'detail.json')
e = read(OUT/'baseline-execution.json'); be = read(BASE/'baseline-execution.json')
f = read(OUT/'feature/feature.json'); oldf = read(AFTER/'feature/feature.json')
iso = read(OUT/'layout-verification/isolation.json'); suite = read(OUT/'layout-verification/browser.json')
identity = read(OUT/'identity-before.json')
identity_after = {p: sha(ROOT/p) for p in identity}
assert identity_after == identity
save('identity-after.json', identity_after)
assert e['backend_exit'] == e['browser_exit'] == iso['exit_code'] == 0
assert all(e[k] for k in ['bundle_unchanged','scratch_restored','server_pid_gone','port_8000_free'])
assert a['originalUnchanged'] and a['serverClosed'] and ad['original_unchanged'] and ad['copies_unchanged']
assert all(f[k] for k in ['complete','bundleUnchanged','serverClosed','portFree','scratchRemoved'])
assert all(iso[k] for k in ['preserved_equal','bundle_equal','port_free'])
assert suite['stats']['expected'] == 4 and not any(suite['stats'][k] for k in ['unexpected','flaky','skipped'])
assert not suite['errors'] and not a.get('failure') and not f.get('failure')
assert a['environment']['bundleBefore'] == a['environment']['bundleAfter'] == f['bundleBefore'] == f['bundleAfter']
assert f['bundleBefore'] == {Path(k).name:v for k,v in e['bundle_after'].items() if '/assets/' in k}
assert len(a['viewports']) == len(f['viewports']) == 3 and len(ad['requests']) == 18 and len(f['samples']) == 36
fixture_hash = a['environment']['fixtureSHA256']
assert fixture_hash == a['actualImport']['managedOriginalSHA256'] == ad['environment']['fixture_sha256'] == b['environment']['fixtureSHA256']
assert fixture_hash == '1d788858f1840677d0f9a194c1bb2d9f10b34201a0096e85c9064b36bf2bba4c'
# The two original tracked probes must also equal the committed originals.
probe_paths = ['docs/audits/performance_review.mjs','backend/benchmarks/performance_review.py']
subprocess.run(['git','diff','--exit-code','HEAD','--',*probe_paths],cwd=ROOT,check=True,capture_output=True)
paired = []
for v in a['viewports']:
    for flow in dict.fromkeys(s['flow'] for s in a['samples'] if s['width']==v['width']):
        values = [[s['ms'] for s in d['samples'] if s['width']==v['width'] and s['flow']==flow] for d in [b,a]]
        paired.append({'width':v['width'],'flow':flow,**pair(*values)})
browser = []
photos = []
for v in a['viewports']:
    old = next(x for x in b['viewports'] if x['width']==v['width'])
    assert not v['errors'] and not v['failed']
    assert len(v['requests']) == v['requestSummary']['raw']
    phases = {}
    for phase in sorted({r['phase'] for r in old['requests']+v['requests']}):
        bc=Counter(counts([r for r in old['requests'] if r['phase']==phase])); ac=Counter(counts([r for r in v['requests'] if r['phase']==phase]))
        phases[phase]={'before':dict(bc),'final':dict(ac),'added':dict(ac-bc),'removed':dict(bc-ac)}
    browser.append({'width':v['width'],'before':old['requestSummary'],'final':v['requestSummary'],'phases':phases,'errors':v['errors'],'transport_failures':v['failed'],'console_errors':v['consoleErrors']})
    for phase in ['library_load','search','keyboard_cull']:
        if phase=='library_load': assert v['requestSummary']['byPhase'][phase]['preview']==3
        else: assert not any(r['path'].endswith(('/preview','/detail','/thumbnail')) for r in v['requests'] if r['phase']==phase)
    oldgeo=old['geometry']['develop']; newgeo=v['geometry']['develop']
    def photo(g):
        ft=g['fitted']; r=ft['element']
        return {'x':r['x']+(r['width']-ft['width'])/2,'viewport_y':r['y']+(r['height']-ft['height'])/2,'document_y':r['y']+(r['height']-ft['height'])/2+g['scrollY'],'scrollY':g['scrollY'],'width':ft['width'],'height':ft['height']}
    assert photo(oldgeo)==photo(newgeo)
    prefinal=next(x for x in read(AFTER/'browser.json')['viewports'] if x['width']==v['width'])['geometry']['develop']
    photos.append({'width':v['width'],'before':photo(oldgeo),'prefinal':photo(prefinal),'final':photo(newgeo),'baseline_restored_exactly':True})
features=[]
for v in f['viewports']:
    assert not v['errors'] and v['originalBefore']==v['originalAfter'] and v['emptyAfterCleanup']
    flows={flow:stats(s['ms'] for s in f['samples'] if s['width']==v['width'] and s['flow']==flow) for flow in ['category_copy','category_apply','preset_create','preset_apply']}
    assert all(x['n']==3 for x in flows.values())
    rs=v['requests']; phases={}
    for phase in sorted({r['phase'].split(':')[1] for r in rs}|set(flows)):
        prs=[r for r in rs if r['phase'].split(':')[1]==phase]
        phases[phase]={'raw':len(prs),'by_method_endpoint':counts(prs),'max_in_flight':concurrency(prs),'max_apply_in_flight':concurrency([r for r in prs if r['path'].endswith('/apply-edits')]),'by_target':{row['filename']:counts([r for r in prs if '/'+row['id'] in r['path']]) for row in v['rows']}}
    assert phases['category_copy']['raw']==0
    for phase in ['category_apply','preset_apply']:
        assert phases[phase]['by_method_endpoint']=={'GET /api/images/{id}/thumbnail':6,'POST /api/images/{id}/apply-edits':6}
    assert phases['active_develop_apply']['by_method_endpoint']=={'GET /api/images/{id}/thumbnail':1,'POST /api/images/{id}/apply-edits':1,'POST /api/images/{id}/preview':1}
    assert concurrency([r for r in rs if r['path'].endswith('/apply-edits')])==v['maxApplyInFlight']==1
    cancel=next(c for c in v['checks'] if c['kind']=='cancel')
    assert len(cancel['requests'])==1 and cancel['remainingPreserved']
    thumbs=[r for r in rs if r['path'].endswith('/thumbnail')]
    features.append({'width':v['width'],'flows':flows,'requests':len(rs),'by_method_endpoint':counts(rs),'thumbnail_raw':len(thumbs),'thumbnail_unique':len({r['path'] for r in thumbs}),'catalog_list':sum(r['method']=='GET' and r['path']=='/api/images' for r in rs),'preset_list':sum(r['method']=='GET' and r['path']=='/api/presets' for r in rs),'max_apply_in_flight':v['maxApplyInFlight'],'max_browser_in_flight':concurrency(rs),'phases':phases,'transport_events':[r for r in rs if r.get('error')],'console_errors':v['consoleErrors'],'page_errors':v['errors'],'checks':v['checks'],'original_hashes':v['originalAfter'],'apply_http_duration_excluding_hold_and_injected_failure':stats(r['durationMs'] for r in rs if r['path'].endswith('/apply-edits') and r.get('status')==200 and r['phase'].split(':')[1]!='cancel')})
geometry=[]
for width in [1440,1280,390]:
    l=read(OUT/f'layout-verification/layout/layout-{width}.json'); p=l['probes']
    assert not l['pageErrors'] and l['bundle']==f['bundleBefore'] and len(l['requests'])==1 and l['navigationBefore']==l['navigationAfter']
    for workspace in ['Develop','Catalog']:
        for key in ['menu','Copy edits','Paste edits','Presets','preset-title','preset-close','preset-cancel','preset-first-field']:
            assert p[f'{workspace}-{key}']['contained'] and p[f'{workspace}-{key}']['hit']
        assert p[f'{workspace}-preset-dialog']['scrollTop']==0 and p[f'{workspace}-preset-cancel']['focused']
    for key in ['cancel-on-admission','cancel-on-reopen','reopen-before-click','preset-close-after-body-scroll','preset-cancel-after-body-scroll']:
        assert p[key]['contained'] and p[key]['hit']
    assert l['admissionScrollY']==p['cancel-on-reopen']['scrollY']==0
    old=next(v for v in oldf['viewports'] if v['width']==width)
    def oldcontrol(s,n): return next(c for c in old['geometry'][s]['controls'] if c['name']==n)
    geometry.append({'width':width,'prefinal_develop_copy':oldcontrol('menu-before-control-scroll','Copy edits'),'prefinal_preset_dialog':old['geometry']['presets-before-control-scroll']['elements']['dialog[open]'][0],'prefinal_cancel':oldcontrol('cancel-before-control-scroll','Cancel applying'),'final_probes':p,'final_photo':l['photo'],'baseline_scroll_photo':l.get('baselineScrollPhoto'),'navigation_preserved':True,'admitted_requests':l['requests'],'cleanup':l['cleanup']})
long=read(OUT/'layout-verification/layout/long-results.json')
assert len(long['requests'])==1 and long['reopened']['scrollY']==long['scrolled']['scrollY']==400
assert all(long[k]['contained'] and long[k]['hit'] for k in ['admission','scrolled','reopened','last','close'])
assert long['list']['scrollHeight']>long['list']['clientHeight']
backend={}
for phase in ad['summary']:
    before=[r['ms'] for r in bd['requests'] if r['phase']==phase]; final=[r['ms'] for r in ad['requests'] if r['phase']==phase]
    backend[phase]={**pair(before,final),'before_native_decodes':bd['decode_totals'][phase],'final_native_decodes':ad['decode_totals'][phase]}
assert all(r['status']==200 for r in ad['requests'])
resources={'backend':{'before_peak_rss_bytes':max(r['sampled_peak_rss_bytes'] for r in bd['requests']),'final_peak_rss_bytes':max(r['sampled_peak_rss_bytes'] for r in ad['requests']),'final_post_request_rss_range_bytes':[min(r['rss_after_bytes'] for r in ad['requests']),max(r['rss_after_bytes'] for r in ad['requests'])],'sample_interval_ms':20,'cache_bytes_before':sorted({r['cache_bytes'] for r in bd['requests']}),'cache_bytes_final':sorted({r['cache_bytes'] for r in ad['requests']}),'cache_files_final':sorted({n for r in ad['requests'] for n in r['cache_files']})},'browser_server':{'before':be['rss_summary'],'final':e['rss_summary'],'sample_interval_ms':20},'feature_server':{'samples':len(f['resources']),'sample_interval_ms':50,'disk_interval_ms':250,'max_rss_bytes':max(r['rssBytes'] for r in f['resources']),'max_managed_disk_bytes':max(r['diskBytes'] for r in f['resources']),'disk_before_scratch_removal_bytes':f['diskBeforeRemoval']},'scope':'Linux current RSS; browser/feature sampling covers uvicorn only, excludes Chromium and child decoders. Sampled maxima are not hard bounds; feature disk includes managed files, backend disk is detail cache including descriptors. No unchanged-browser total disk sampler or baseline browser concurrency measurement.'}
server_logs={}
for name in ['server.log','feature/server.log']:
    text=(OUT/name).read_text(); reqs=re.findall(r'"(\S+) (\S+) HTTP/[^\"]+" (\d+)',text)
    server_logs[name]={'requests_including_setup_readback_cleanup':len(reqs),'status_counts':dict(Counter(status for _,_,status in reqs)),'method_endpoint_counts':dict(sorted(Counter(method+' '+normalized(url.split('?')[0]) for method,url,status in reqs).items())),'non_info_messages':dict(Counter(l for l in text.splitlines() if l and not l.startswith('INFO:')))}
pids=[e['backend_pid'],e['browser_pid'],e['server_pid'],f['serverPid']]
listeners=subprocess.check_output(['ss','-ltnp','sport = :8000'],text=True)
with socket.socket() as sock:
    sock.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);sock.bind(('127.0.0.1',8000))
uvicorn=[]
for p in Path('/proc').glob('[0-9]*/cmdline'):
    try:
        cmd=p.read_bytes().split(b'\0')
        if any(x==b'uvicorn' or x==b'raw_studio.app:app' for x in cmd): uvicorn.append({'pid':int(p.parent.name),'command':[x.decode(errors='replace') for x in cmd if x]})
    except (FileNotFoundError,PermissionError,ProcessLookupError): pass
cleanup={'recorded_pids':pids,'recorded_pids_gone':all(not Path(f'/proc/{p}').exists() for p in pids),'live_uvicorn':uvicorn,'port_8000_reuse_bind':True,'listener_output':listeners,'baseline_scratch_before':e['scratch_before'],'baseline_scratch_after':e['scratch_after'],'feature_scratch_removed':not Path(f['scratch']).exists(),'layout_storage_file_count':sum(p.is_file() for p in (OUT/'layout-verification/storage').rglob('*')),'prior_test_storage_restored_equal':iso['preserved_equal'],'harness_bundle_storage_identity_equal':identity==identity_after}
assert cleanup['recorded_pids_gone'] and not uvicorn and cleanup['feature_scratch_removed'] and cleanup['layout_storage_file_count']==0
save('cleanup.json',cleanup)
vision={'image':'feature/390-presets-before-control-scroll.png','success':False,'error':"Error analyzing image: An error occurred (ValidationException) when calling the Converse operation: This model doesn't support the temperature field. Remove temperature and try again.",'conclusion':'No visual-model or image-quality inspection claimed; use DOM/CSS/geometry/hit testing.'}
save('vision-attempt.json',vision)
result={'scope':'Final production-bundle audit only; no build, source edits, commit, full-suite rerun or final CI claim. Original baseline and feature harnesses unchanged; supplemental unchanged four-test layout file run separately. All probes serialized. Earlier evidence folders untouched.','bundle':f['bundleBefore'],'fixture_sha256':fixture_hash,'originals_unchanged':True,'identity_before_after_equal':True,'original_tracked_probes_equal_HEAD':True,'browser_deltas':paired,'browser_request_audit':browser,'browser_requests_before':sum(v['before']['raw'] for v in browser),'browser_requests_final':sum(v['final']['raw'] for v in browser),'browser_thumbnails_before':sum(v['before']['thumbnailRaw'] for v in browser),'browser_thumbnails_final':sum(v['final']['thumbnailRaw'] for v in browser),'actual_import_ms':{'n':1,'before':b['actualImport']['ms'],'final':a['actualImport']['ms']},'backend_deltas':backend,'backend_pair_sums':{phase:pair(bd['pair_summary'][phase]['samples_ms'],s['samples_ms']) for phase,s in ad['pair_summary'].items()},'feature':features,'feature_requests_total':sum(v['requests'] for v in features),'feature_samples':len(f['samples']),'resources':resources,'geometry':geometry,'paired_photo_geometry':photos,'layout_tests':suite['stats'],'long_results':long,'server_log_counts':server_logs,'cleanup':cleanup,'vision':vision,'failed_probe_attempts':[],'transport_note':'One DELETE preset requestfailed net::ERR_ABORTED after HTTP204 per feature viewport retained; collection absence and retained records verified by harness. No deletion failure observed.','screenshots':{'baseline':len(list(OUT.glob('*.png'))),'feature':len(list((OUT/'feature').glob('*.png'))),'layout':len(list((OUT/'layout-verification/layout').glob('*.png')))}}
result['observer_verification'] = read(OUT/'verification.json')
result['observer_failed_attempts'] = ['verification-attempt-1.txt: inline post-aggregation verifier SyntaxError before execution; corrected verifier passed; no product measurement discarded.']
save('aggregate.json',result)
lines=['# Final selective edit-reuse audit','','## Outcome and identity','','Unchanged backend/browser probes and the same feature harness completed on the final production bundle. Supplemental unchanged layout file: **4 passed, 0 failed/flaky/skipped**. Menu containment, Presets initial top/header/Cancel, mobile Cancel/hide/reopen and normalized photo coordinates all verified. This is an audit, **not a final CI/full-suite claim**. No source, harness, build or commit changes; previous evidence was not overwritten.','',*['- `'+k+'`: `'+v+'`' for k,v in f['bundleBefore'].items()],'- Canon source/import/linked copies unchanged: `'+fixture_hash+'` (24,130,245 bytes; 5796×3870). Synthetic managed originals also unchanged. Full before/after harness, bundle and preserved test-storage hashes match; original tracked probes equal HEAD.','','## Unchanged browser workload','','12 synthetic 960×640 PNGs plus actual Canon UI import, desktop → mobile → laptop; n=3 except retries/RAW Develop n=1. Service caches and edits carry across viewports. Action-to-DOM/image-ready, not compositor paint. All exact samples, medians, p95 maxima and deltas are in `aggregate.json`. Small-n p95 is the maximum, not a tail estimate.','','| Flow (median ms, before → final) | 1440×900 | 390×844 | 1280×720 |','|---|---:|---:|---:|']
for flow in dict.fromkeys(p['flow'] for p in paired):
    cells=[next(p for p in paired if p['width']==w and p['flow']==flow) for w in [1440,390,1280]]
    lines.append('| '+flow+' | '+' | '.join(f"{p['before']['median_ms']:.2f} → {p['final']['median_ms']:.2f}" for p in cells)+' |')
lines += ['',f"Actual RAW UI import n=1: {b['actualImport']['ms']:.2f} → {a['actualImport']['ms']:.2f} ms.",'',f"Requests **{result['browser_requests_before']} → {result['browser_requests_final']}** (93→95 per viewport); thumbnails **{result['browser_thumbnails_before']} → {result['browser_thumbnails_final']}** (55 raw / 13 unique per viewport). Exact added work: one target metadata GET after injected autosave failure and one before Retry save, per viewport. No added preview/detail/thumbnail requests in this workload. Three hidden Develop previews per Library reload sequence persist; search/culling still issue no image work. Baseline harness does not measure concurrency or per-request duration.",'']
return_delta=next(p for p in paired if p['width']==1440 and p['flow']=='back_to_library')
lines += [f"Desktop return-to-Library median increased **{return_delta['delta_median_ms']:.2f} ms / {return_delta['delta_median_pct']:.2f}%** (n=3); retain this observed regression, without causal/significance inference. Other small timing shifts are likewise uncontrolled-host observations.",'','## Backend cache / resources','','Three application-cache-cold cycles, two independent linked copies of one real Canon scene; fixed 512×512 regions at x/y1000. Not OS-cache cold, not two-scene quality evidence.','','| Phase | n | Before median / p95 ms | Final median / p95 ms | Native decodes |','|---|---:|---:|---:|---:|']
for phase,p in backend.items(): lines.append(f"| {phase} | {p['final']['n']} | {p['before']['median_ms']:.2f} / {p['before']['p95_ms']:.2f} | {p['final']['median_ms']:.2f} / {p['final']['p95_ms']:.2f} | {p['before_native_decodes']} → {p['final_native_decodes']} |")
lines += ['', 'Pair-sum medians n=3: '+ '; '.join(f"{phase} {p['before']['median_ms']:.2f}→{p['final']['median_ms']:.2f}ms" for phase,p in result['backend_pair_sums'].items())+'. No demonstrated native-decode slowdown in this finite probe; cold median slightly lower, warm alternating slightly higher, same-B slightly lower. This does not establish general performance equivalence.', '',f"Cache including descriptors remains {resources['backend']['cache_bytes_final']} bytes; `cache.json`, `cache-2.json`, `source.npy`, `source-2.npy`. Warm alternating and same-photo reads perform zero native decodes.",'',f"20ms-sampled backend peak RSS: {resources['backend']['before_peak_rss_bytes']:,}→{resources['backend']['final_peak_rss_bytes']:,} bytes; final post-request range {resources['backend']['final_post_request_rss_range_bytes']}. Browser uvicorn sampled maximum {e['rss_summary']['max_bytes']:,} bytes ({e['rss_summary']['samples']} samples at20ms). Feature uvicorn maximum {resources['feature_server']['max_rss_bytes']:,} bytes; managed disk sampled maximum {resources['feature_server']['max_managed_disk_bytes']:,} bytes ({resources['feature_server']['samples']} RSS samples at50ms, disk250ms). Browser/feature samples exclude Chromium/children; sampled peaks are not allocation bounds. Backend disk is cache-only; no unchanged-browser total-disk sampler.",'','## Feature workload','','Four fresh synthetic photos per size (desktop → laptop → mobile). Copy selects only Exposure; category/preset applies target B/C, with metadata readback. Timings include automation: Copy covers menu/dialog/category selection; preset-create includes name/category inputs and POST/readiness; applies cover Apply click to terminal two-target results, not image paint.','','| Size | Copy median / max ms | Apply median / max ms | Preset create median / max ms | Preset apply median / max ms |','|---|---:|---:|---:|---:|']
for v in features: lines.append('| '+str(v['width'])+' | '+' | '.join(f"{s['median_ms']:.2f} / {s['p95_ms']:.2f}" for s in v['flows'].values())+' |')
lines += ['', '**Each cell n=3; all36 timed samples retained.** Rename/export/import equality, canceled and confirmed deletion, retained preset after reload, selected-target/query/grid-scroll preservation and original hashes verified.','','| Size | Raw requests | Thumbnails raw / unique | Catalog / preset lists | Max apply / all browser in-flight |','|---|---:|---:|---:|---:|']
for v in features: lines.append(f"| {v['width']} | {v['requests']} | {v['thumbnail_raw']} / {v['thumbnail_unique']} | {v['catalog_list']} / {v['preset_list']} | {v['max_apply_in_flight']} / {v['max_browser_in_flight']} |")
lines += ['',f"Feature browser total **{result['feature_requests_total']}**. Per viewport: category copy0 requests; category applies6 apply+6 thumbnail; preset creates3 POST; preset applies6 apply+6 thumbnail. Active Develop apply:1 apply+1 preview+1 thumbnail, zero detail. Changed B/C get one thumbnail refetch per target/operation, not preview fan-out. Raw duplicate requests count; exact method/endpoint/phase/target totals and request-duration stats are retained. In-flight counts derive from browser request/start/finish events, not native parallelism. Browser totals exclude API-context fixtures/readbacks/cleanup; complete server-log request/status counts are separate in aggregate. No compare-swap refetch or large-library performance conclusion: neither is exercised here.",'','Injected422 partial failure preserves B, allows C. Held first request cancellation admits exactly1 request and preserves both skipped targets; the gate is before server dispatch, proving sequential UI admission, not native interruption.','','## Final geometry (before any control auto-scroll)','','| Size | Develop / Catalog Copy x | Presets scrollTop (both) | Cancel admission / reopen y |','|---|---:|---:|---:|']
for g in geometry:
    p=g['final_probes']; lines.append(f"| {g['width']} | {p['Develop-Copy edits']['x']:.0f} / {p['Catalog-Copy edits']['x']:.0f} | {p['Develop-preset-dialog']['scrollTop']} / {p['Catalog-preset-dialog']['scrollTop']} | {p['cancel-on-admission']['y']:.0f} / {p['cancel-on-reopen']['y']:.0f} |")
lines += ['', '- Every menu/item is contained and center-hit-testable in Develop and Catalog. Native Presets focus is the single Cancel; title/close/first selector/Cancel visible and hit-testable. Header/Cancel remain reachable after deliberate body scroll and real preset save.', '- Mobile Cancel is y707→747, initially and after hide/reopen at scrollY0. Separate13-target case keeps the toast, scrolls page to400, hides/reopens/cancels without additional page scroll; exactly1 admitted request, all13 metadata records checked,12 unchanged skipped records. All13 rows remain; independent list height202.546875/scrollHeight468; last row and Close hit-testable.', '- Original baseline and final photo geometry match **exactly at every size**. Mobile fitted373.9921875×249.328125: viewport y193.703125 at scrollY33, normalized document y226.703125. Separate final zero-scroll probe confirms y226.703125. Prefinal normalized y271.703125: the introduced45px row is gone, not an extra33px scroll artifact. Desktop688.5×459 and laptop418.5×279 unchanged.', '- Pre-existing friction remains: mobile Library first card y690→876.5 on844px screen; scroll-heavy footer, small laptop photo and hidden Library previews. Geometry/focus tests do not imply image-quality or physical-mobile validation.', '', '## Errors, evidence and cleanup', '', '- Baseline:0 page errors,0 transport failures;9 expected injected503 console messages. Feature:0 page errors,3 expected injected422 console messages. **Three DELETE-preset `net::ERR_ABORTED` transport events remain after HTTP204**, one per size; verified collection absence and retained records, no deletion failure observed. Full events retained, not filtered.', '- All measurement/layout runs succeeded first attempt; no failed product sample discarded. A later inline post-aggregation verifier had a syntax error before execution; its retained `verification-attempt-1.txt` and corrected passing `verification.json` distinguish this observer error from product results. Both browser server logs record12 `PNG file does not have exif data.` fixture messages; no server traceback. Vision attempt failed with `ValidationException: This model doesn\'t support the temperature field. Remove temperature and try again.` Exact error in `vision-attempt.json`; no visual-model/image-quality inspection claimed.', f"- Screenshots: {result['screenshots']['baseline']} unchanged workload + {result['screenshots']['feature']} feature + {result['screenshots']['layout']} layout. Raw JSON, request/status logs, exported presets and exact aggregate are retained. Linux ARM64/Node22/Chromium153; no throttling/cache flush or controlled host load. Not Mac, Safari, physical mobile or screen-reader evidence.", '- Bundle/harness hashes unchanged across all work. Baseline/feature scratch removed; feature image/preset catalogs read back empty. Layout owned images deleted/404 verified; retained layout storage has0 files, prior test storage restored hash-equal. Recorded backend/browser/server PIDs gone; no live uvicorn and no8000 listener; reuse-aware bind succeeds. `cleanup.json` and `layout-verification/isolation.json` retain proof. Port8000/native/browser ownership released.', '', '### Exact rerun commands (use a new directory; no build)', '', '```sh', '.venv/bin/python -c "from pathlib import Path; import runpy; out=Path(\'docs/audits/NEW\'); out.mkdir(exist_ok=False); d=runpy.run_path(\'docs/audits/reuse-baseline/run_baseline.py\'); d[\'main\'].__globals__[\'OUT\']=out.resolve(); d[\'main\']()"', '/tmp/raw-folder-node22/node_modules/node/bin/node docs/audits/reuse_feature_review.mjs docs/audits/NEW/feature', 'NODE22=/tmp/raw-folder-node22/node_modules/node/bin/node .venv/bin/python docs/audits/run_isolated_browser.py "$PWD/docs/audits/NEW/layout-verification" e2e/edit-reuse-layout.spec.js', '```']
(OUT/'report.md').write_text('\n'.join(lines)+'\n')
print(json.dumps({'report':str(OUT/'report.md'),'browser_requests':[result['browser_requests_before'],result['browser_requests_final']],'feature_samples':len(f['samples']),'feature_requests':result['feature_requests_total'],'layout_tests':suite['stats'],'resources':resources,'cleanup':cleanup},indent=2))
