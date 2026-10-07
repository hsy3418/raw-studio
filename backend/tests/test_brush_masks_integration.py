"""Real storage, native decode and PNG parity with brush/erase fixtures."""
import hashlib
import json
import pytest
import test_local_masks_integration as pipeline
import test_local_masks_export as snapshots
from test_brush_masks import brush, stroke


def brush_fixture(**changes):
    a=changes.pop('start',{'x':.15,'y':.5}); b=changes.pop('end',{'x':.85,'y':.5})
    points=[{axis:round(p[axis]*1e6) for axis in ('x','y')} for p in (a,b)]
    return brush([stroke(points=points),stroke(points=[{'x':500000,'y':500000}],operation='erase',radius=.04,feather=.8)],**changes)


@pytest.fixture(autouse=True)
def fixture_factory(monkeypatch):
    monkeypatch.setattr(pipeline,'mask',brush_fixture)
    monkeypatch.setattr(snapshots,'mask',brush_fixture)


@pytest.mark.parametrize('scenario',[
    pipeline.test_current_masks_preview_histogram_guarded_save_reopen_thumbnail,
    pipeline.test_job_export_uses_current_mask_snapshot_without_saving,
    pipeline.test_legacy_mask_hydration_is_read_only_and_saved_masks_do_not_change_wb,
    pipeline.test_global_transfer_preserves_exact_target_masks_and_presets_reject_mask_category,
    pipeline.test_actual_cr2_local_masks_lens_detail_frame_png_parity_and_source_hashes,
])
def test_brush_real_pipeline(tmp_path,scenario):
    scenario(tmp_path)


@pytest.mark.parametrize('rotation',[0,90,180,270])
def test_brush_lens_detail_adjacent_region_png_parity(tmp_path,rotation):
    pipeline.test_lens_detail_mask_frame_export_equals_adjacent_regions(tmp_path,rotation)


@pytest.mark.parametrize('kind',['original','hdr','focus','noise'])
@pytest.mark.parametrize('before',[False,True])
def test_brush_derived_master_and_before(tmp_path,kind,before):
    pipeline.test_all_kinds_before_defaults_and_masked_regions_preserve_sources(tmp_path,kind,before)


@pytest.mark.parametrize('mode',['hdr','focus','noise'])
def test_brush_leaves_stack_sources_unchanged(tmp_path,mode):
    pipeline.test_actual_stack_worker_ignores_source_local_masks(tmp_path,mode)


def test_brush_bounded_preview_without_full_decode(tmp_path,monkeypatch):
    pipeline.test_reduced_mask_preview_and_thumbnail_use_bounded_tiles_without_full_decode(tmp_path,monkeypatch)


@pytest.mark.parametrize('changed',[False,True])
def test_saved_brush_export_snapshot_fences_changes(tmp_path,changed):
    snapshots.test_saved_nonempty_masks_export_only_the_matching_capture(tmp_path,changed)


@pytest.mark.parametrize('route',['adjustments','preview','export','detail'])
def test_over_budget_route_rejection_preserves_saved_metadata(tmp_path,route):
    from test_api import make_client,upload
    from raw_studio.models import Adjustments
    client=make_client(tmp_path); record=upload(client).json();url=f"/api/images/{record['id']}"
    folder=tmp_path/record['id'];before=(folder/'metadata.json').read_bytes()
    edits=Adjustments().model_dump();edits['local_masks']['items']=[brush([stroke(points=[dict(x=1,y=1)]*33)]),brush([stroke(points=[dict(x=1,y=1)]*32)],enabled=False)]
    body={'format':'png','adjustments':edits} if route=='export' else {'adjustments':edits,'x':0,'y':0,'width':2,'height':2} if route=='detail' else edits
    response=getattr(client,'put' if route=='adjustments' else 'post')(url+'/'+route,json=body)
    assert response.status_code==422,response.text
    assert (folder/'metadata.json').read_bytes()==before


def test_strict_complete_brush_snapshot_and_legacy_exclusion():
    from raw_studio.models import Adjustments
    from raw_studio.export_models import ExportTarget
    from pydantic import ValidationError
    from test_local_masks_export import target
    edits=Adjustments().model_dump();edits['local_masks']['items']=[brush_fixture()]
    assert ExportTarget.model_validate(target(edits)).adjustments.model_dump()==edits
    del edits['local_masks']['items'][0]['strokes'][0]['feather']
    with pytest.raises(ValidationError):ExportTarget.model_validate(target(edits))


def test_brush_cache_version_invalidates_normalized_v6_key(tmp_path):
    from raw_studio.models import Adjustments
    from raw_studio.lens import ENGINE_VERSION
    from raw_studio.storage import record_token
    from raw_studio.thumbnails import cache_key
    from test_api import make_client,upload
    record=upload(make_client(tmp_path)).json()
    edits=Adjustments(**record['adjustments']).model_dump()
    old=['thumbnail-v6-linear-local-masks',ENGINE_VERSION,record['id'],edits,record_token(record)]
    assert cache_key(record) != hashlib.sha256(json.dumps(old,sort_keys=True).encode()).hexdigest().encode()
