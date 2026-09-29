"""Run the established real API contracts with radial fixture metadata.

Only the fixture factory changes: no renderer, transport, storage or native
processing is mocked. Retain the original linear tests independently.
"""
import pytest
import test_local_masks_export as snapshots
import test_local_masks_integration as pipeline
from test_radial_masks import radial


def ellipse_fixture(**changes):
    item = radial(**changes)
    # Existing linear fixtures can point upwards; radial stores ordered bounds.
    a, b = item["start"], item["end"]
    item["start"] = {axis: min(a[axis], b[axis]) for axis in ("x", "y")}
    item["end"] = {axis: max(a[axis], b[axis]) for axis in ("x", "y")}
    return item


@pytest.fixture(autouse=True)
def radial_factory(monkeypatch):
    monkeypatch.setattr(pipeline, "mask", ellipse_fixture)
    monkeypatch.setattr(snapshots, "mask", ellipse_fixture)


@pytest.mark.parametrize("scenario", [
    pipeline.test_current_masks_preview_histogram_guarded_save_reopen_thumbnail,
    pipeline.test_job_export_uses_current_mask_snapshot_without_saving,
    pipeline.test_legacy_mask_hydration_is_read_only_and_saved_masks_do_not_change_wb,
    pipeline.test_global_transfer_preserves_exact_target_masks_and_presets_reject_mask_category,
    pipeline.test_actual_cr2_local_masks_lens_detail_frame_png_parity_and_source_hashes,
])
def test_radial_real_pipeline(tmp_path, scenario):
    scenario(tmp_path)


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
def test_radial_lens_detail_adjacent_region_png_parity(tmp_path, rotation):
    pipeline.test_lens_detail_mask_frame_export_equals_adjacent_regions(tmp_path, rotation)


@pytest.mark.parametrize("kind", ["original", "hdr", "focus", "noise"])
@pytest.mark.parametrize("before", [False, True])
def test_radial_derived_masters_and_before(tmp_path, kind, before):
    pipeline.test_all_kinds_before_defaults_and_masked_regions_preserve_sources(tmp_path, kind, before)


@pytest.mark.parametrize("mode", ["hdr", "focus", "noise"])
def test_radial_does_not_change_stack_worker_source(tmp_path, mode):
    pipeline.test_actual_stack_worker_ignores_source_local_masks(tmp_path, mode)


def test_radial_bounded_preview_without_full_decode(tmp_path, monkeypatch):
    pipeline.test_reduced_mask_preview_and_thumbnail_use_bounded_tiles_without_full_decode(tmp_path, monkeypatch)


@pytest.mark.parametrize("changed", [False, True])
def test_radial_saved_export_snapshot_fences_changes(tmp_path, changed):
    snapshots.test_saved_nonempty_masks_export_only_the_matching_capture(tmp_path, changed)
