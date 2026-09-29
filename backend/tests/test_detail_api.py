"""Full-resolution detail-region API: export equality, bounds, admission and cache."""

import base64
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from test_api import make_client, upload
from test_frame_api import ramp_bytes


def region_pixels(payload):
    prefix, _, encoded = payload["image"].partition(",")
    assert prefix == "data:image/png;base64"
    return np.asarray(Image.open(BytesIO(base64.b64decode(encoded))).convert("RGB"))


def export_pixels(client, image_id, adjustments):
    response = client.post(
        f"/api/images/{image_id}/export", json={"format": "png", "adjustments": adjustments}
    )
    assert response.status_code == 200, response.text
    return np.asarray(Image.open(BytesIO(response.content)).convert("RGB"))


def test_identity_detail_region_matches_full_export_slice(tmp_path):
    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((300, 200))).json()
    url = f"/api/images/{record['id']}"
    adjustments = {"exposure": 0.3, "contrast": 12}
    full = export_pixels(client, record["id"], adjustments)
    assert full.shape == (200, 300, 3)
    response = client.post(
        url + "/detail",
        json={"adjustments": adjustments, "x": 37, "y": 51, "width": 128, "height": 96},
    )
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    payload = response.json()
    assert payload["representation"] == "edited"
    assert (payload["x"], payload["y"], payload["width"], payload["height"]) == (37, 51, 128, 96)
    assert (payload["output_width"], payload["output_height"]) == (300, 200)
    assert (payload["source_width"], payload["source_height"]) == (300, 200)
    region = region_pixels(payload)
    assert region.shape == (96, 128, 3)
    np.testing.assert_array_equal(region, full[51:147, 37:165])


FRAMES = {
    "identity": {},
    "crop": {"crop": {"x": 0.13, "y": 0.21, "width": 0.61, "height": 0.53}},
    "quarter_turn": {"rotation": 90},
    "three_quarter_turn": {"rotation": 270, "crop": {"x": 0.1, "y": 0.05, "width": 0.8, "height": 0.7}},
    "flip": {"flip_horizontal": True, "flip_vertical": True},
    "straighten": {"straighten": 11.3, "crop": {"x": 0.05, "y": 0.07, "width": 0.8, "height": 0.77}},
}


@pytest.mark.parametrize("name", sorted(FRAMES))
def test_detail_region_matches_export_slice_for_every_frame(tmp_path, name):
    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((257, 193))).json()
    adjustments = {"frame": FRAMES[name], "exposure": -0.4, "saturation": 20, "gamma": 1.2}
    full = export_pixels(client, record["id"], adjustments)
    height, width = full.shape[:2]
    x, y = min(29, width - 1), min(37, height - 1)
    w, h = min(64, width - x), min(48, height - y)
    response = client.post(
        f"/api/images/{record['id']}/detail",
        json={"adjustments": adjustments, "x": x, "y": y, "width": w, "height": h},
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert (payload["output_width"], payload["output_height"]) == (width, height)
    np.testing.assert_array_equal(region_pixels(payload), full[y : y + h, x : x + w])


def make_master(client, tmp_path, kind, size=(211, 157)):
    """Publish a derived-master record with a real float32 master.tif."""
    import tifffile
    from raw_studio.storage import save_record

    record = upload(client, ramp_bytes(size)).json()
    folder = tmp_path / record["id"]
    rng = np.random.default_rng(21)
    source = rng.uniform(0.02, 3.5, (size[1], size[0], 3)).astype(np.float32)
    tifffile.imwrite(folder / "master.tif", source, photometric="rgb")
    record["kind"] = kind
    record["adjustments"] = {**record["adjustments"], "tone_mapping": "reinhard"}
    save_record(folder, record)
    return record, source


@pytest.mark.parametrize("kind", ["hdr", "focus", "noise"])
@pytest.mark.parametrize("before", [False, True])
def test_detail_matches_export_for_derived_masters_and_before(tmp_path, kind, before):
    client = make_client(tmp_path)
    record, _ = make_master(client, tmp_path, kind)
    edits = {
        "tone_mapping": "reinhard",
        "hdr_white_point": 6,
        "exposure": 0.7,
        "contrast": -15,
        "frame": {"rotation": 180, "straighten": -7.5,
                  "crop": {"x": 0.11, "y": 0.09, "width": 0.72, "height": 0.68}},
    }
    # Before ignores the requested edits and uses kind-specific defaults.
    effective = {"tone_mapping": "reinhard"} if (before and kind == "hdr") else ({} if before else edits)
    full = export_pixels(client, record["id"], effective)
    height, width = full.shape[:2]
    x, y, w, h = 23, 19, min(96, width - 23), min(72, height - 19)
    response = client.post(
        f"/api/images/{record['id']}/detail",
        json={"adjustments": edits, "before": before, "x": x, "y": y, "width": w, "height": h},
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["representation"] == ("before" if before else "edited")
    assert (payload["output_width"], payload["output_height"]) == (width, height)
    np.testing.assert_array_equal(region_pixels(payload), full[y : y + h, x : x + w])


@pytest.mark.parametrize("before", [False, True])
def test_before_ignores_requested_edits_for_originals(tmp_path, before):
    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((150, 120))).json()
    edits = {"exposure": 2.5, "frame": {"rotation": 90}}
    full = export_pixels(client, record["id"], {} if before else edits)
    height, width = full.shape[:2]
    response = client.post(
        f"/api/images/{record['id']}/detail",
        json={"adjustments": edits, "before": before, "x": 5, "y": 7, "width": 64, "height": 48},
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert (payload["output_width"], payload["output_height"]) == (width, height)
    np.testing.assert_array_equal(region_pixels(payload), full[7:55, 5:69])


def pattern_bytes(kind, size=(320, 240)):
    """Synthetic patterns that expose resampling and tiling errors."""
    width, height = size
    y, x = np.mgrid[:height, :width]
    if kind == "checker":
        base = ((x + y) % 2) * 255.0
        pixels = np.stack([base, (x % 2) * 255.0, (y % 2) * 255.0], axis=-1)
    elif kind == "noise":
        pixels = np.random.default_rng(4242).integers(0, 256, (height, width, 3)).astype(float)
    elif kind == "halo":
        r = np.hypot(x - width / 2, y - height / 2)
        ring = np.clip(255 - np.abs(r - min(width, height) / 3) * 14, 0, 255)
        pixels = np.stack([ring, 255 - ring, np.clip(ring * 2, 0, 255)], axis=-1)
    elif kind == "star":
        angle = np.arctan2(y - height / 2, x - width / 2)
        spokes = (np.cos(angle * 16) > 0.72) * 255.0
        pixels = np.stack([spokes, spokes * 0.4, 255 - spokes], axis=-1)
    else:
        raise AssertionError(kind)
    stream = BytesIO()
    Image.fromarray(pixels.astype(np.uint8)).save(stream, "PNG")
    return stream.getvalue()


@pytest.mark.parametrize("pattern", ["checker", "noise", "halo", "star"])
@pytest.mark.parametrize("name", ["identity", "straighten", "quarter_turn"])
def test_adjacent_detail_regions_compose_seamlessly_and_match_export(tmp_path, pattern, name):
    client = make_client(tmp_path)
    record = upload(client, pattern_bytes(pattern)).json()
    adjustments = {"frame": FRAMES[name], "contrast": 25, "saturation": -10}
    full = export_pixels(client, record["id"], adjustments)
    height, width = full.shape[:2]
    tile = min(70, (width - 11) // 2, (height - 13) // 2)
    x0, y0 = 11, 13
    assert tile >= 32
    composite = np.zeros((tile * 2, tile * 2, 3), dtype=np.uint8)
    assert x0 + tile * 2 <= width and y0 + tile * 2 <= height
    for row in range(2):
        for column in range(2):
            x, y = x0 + column * tile, y0 + row * tile
            response = client.post(
                f"/api/images/{record['id']}/detail",
                json={"adjustments": adjustments, "x": x, "y": y,
                      "width": tile, "height": tile},
            )
            assert response.status_code == 200, response.text
            piece = region_pixels(response.json())
            assert piece.shape == (tile, tile, 3)
            composite[row * tile : (row + 1) * tile, column * tile : (column + 1) * tile] = piece
    expected = full[y0 : y0 + tile * 2, x0 : x0 + tile * 2]
    np.testing.assert_array_equal(composite, expected)


@pytest.mark.parametrize("pattern", ["checker", "star"])
def test_detail_region_is_tiled_but_seamless_beyond_one_sampling_tile(tmp_path, pattern):
    client = make_client(tmp_path)
    record = upload(client, pattern_bytes(pattern, (700, 600))).json()
    adjustments = {"frame": {"straighten": 6.25}}
    full = export_pixels(client, record["id"], adjustments)
    height, width = full.shape[:2]
    # A large region spans several 256-pixel sampling tiles in both axes.
    w, h = min(600, width - 40), min(520, height - 30)
    assert w > 256 and h > 256
    response = client.post(
        f"/api/images/{record['id']}/detail",
        json={"adjustments": adjustments, "x": 40, "y": 30, "width": w, "height": h},
    )
    assert response.status_code == 200, response.text
    np.testing.assert_array_equal(region_pixels(response.json()), full[30 : 30 + h, 40 : 40 + w])


@pytest.mark.parametrize(
    "body",
    [
        {"x": 0, "y": 0, "width": 64},
        {"x": 0, "y": 0, "height": 64},
        {"x": 0, "y": 0, "width": 0, "height": 64},
        {"x": 0, "y": 0, "width": 64, "height": 0},
        {"x": 0, "y": 0, "width": 1025, "height": 64},
        {"x": 0, "y": 0, "width": 64, "height": 1025},
        {"x": 0.5, "y": 0, "width": 64, "height": 64},
        {"x": 0, "y": 1.5, "width": 64, "height": 64},
        {"x": 0, "y": 0, "width": 64.0, "height": 64},
        {"x": 0, "y": 0, "width": "64", "height": 64},
        {"x": True, "y": 0, "width": 64, "height": 64},
        {"x": 0, "y": 0, "width": True, "height": 64},
        {"x": -1, "y": 0, "width": 64, "height": 64},
        {"x": 0, "y": -3, "width": 64, "height": 64},
        {"x": float("nan"), "y": 0, "width": 64, "height": 64},
        {"x": float("inf"), "y": 0, "width": 64, "height": 64},
        {"x": 0, "y": 0, "width": 64, "height": 64, "unknown": 1},
        {"x": 0, "y": 0, "width": 64, "height": 64, "before": "true"},
        {"x": 0, "y": 0, "width": 64, "height": 64, "before": 1},
        {"x": 0, "y": 0, "width": 64, "height": 64, "adjustments": {"nope": 1}},
        {"x": 0, "y": 0, "width": 64, "height": 64, "adjustments": {"frame": {"rotation": 45}}},
        {"x": 0, "y": 0, "width": 64, "height": 64, "adjustments": {"exposure": float("nan")}},
    ],
)
def test_invalid_detail_body_is_rejected_without_leaks(tmp_path, body):
    import json

    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((300, 200))).json()
    response = client.request(
        "post",
        f"/api/images/{record['id']}/detail",
        content=json.dumps(body, allow_nan=True),
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422, response.text
    assert str(tmp_path) not in response.text
    assert "Traceback" not in response.text
    assert client.get("/api/images").json()[0] == record


@pytest.mark.parametrize(
    "x,y,width,height",
    [(300, 0, 1, 1), (0, 200, 1, 1), (250, 0, 64, 64), (0, 180, 64, 64), (299, 199, 2, 2)],
)
def test_rectangle_beyond_effective_output_is_422_not_clamped(tmp_path, x, y, width, height):
    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((300, 200))).json()
    response = client.post(
        f"/api/images/{record['id']}/detail",
        json={"x": x, "y": y, "width": width, "height": height},
    )
    assert response.status_code == 422, response.text
    assert str(tmp_path) not in response.text
    assert "300x200" in response.text


def test_rectangle_beyond_cropped_output_is_422_even_when_inside_source(tmp_path):
    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((300, 200))).json()
    adjustments = {"frame": {"crop": {"x": 0, "y": 0, "width": 0.5, "height": 0.5}}}
    inside = client.post(
        f"/api/images/{record['id']}/detail",
        json={"adjustments": adjustments, "x": 100, "y": 60, "width": 50, "height": 40},
    )
    assert inside.status_code == 200, inside.text
    assert (inside.json()["output_width"], inside.json()["output_height"]) == (150, 100)
    assert (inside.json()["source_width"], inside.json()["source_height"]) == (300, 200)
    outside = client.post(
        f"/api/images/{record['id']}/detail",
        json={"adjustments": adjustments, "x": 140, "y": 60, "width": 50, "height": 40},
    )
    assert outside.status_code == 422, outside.text
    assert "150x100" in outside.text


def test_detail_for_unknown_uuid_is_404_without_leaks(tmp_path):
    client = make_client(tmp_path)
    response = client.post(
        "/api/images/6f1b1c1e-0000-4000-8000-000000000000/detail",
        json={"x": 0, "y": 0, "width": 8, "height": 8},
    )
    assert response.status_code == 404, response.text
    assert response.json() == {"detail": "Image not found"}
    assert str(tmp_path) not in response.text
    assert client.post(
        "/api/images/not-a-uuid/detail", json={"x": 0, "y": 0, "width": 8, "height": 8}
    ).status_code == 422


def test_detail_rejects_foreign_origin_and_never_writes(tmp_path):
    import hashlib

    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((120, 90))).json()
    folder = tmp_path / record["id"]
    before = {
        name: hashlib.sha256((folder / name).read_bytes()).hexdigest()
        for name in ("original", "preview.npy", "metadata.json")
    }
    rejected = client.post(
        f"/api/images/{record['id']}/detail",
        json={"x": 0, "y": 0, "width": 16, "height": 16},
        headers={"Origin": "http://evil.example"},
    )
    assert rejected.status_code == 403, rejected.text
    allowed = client.post(
        f"/api/images/{record['id']}/detail",
        json={"x": 0, "y": 0, "width": 16, "height": 16},
        headers={"Origin": "http://localhost:5173"},
    )
    assert allowed.status_code == 200, allowed.text
    assert {
        name: hashlib.sha256((folder / name).read_bytes()).hexdigest() for name in before
    } == before
    assert client.get("/api/images").json()[0] == record


def test_detail_conflicts_with_held_heavy_lock_and_recovers(tmp_path):
    import threading
    import time
    from concurrent.futures import ThreadPoolExecutor

    from raw_studio.app import HEAVY_LOCK

    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((200, 150))).json()
    body = {"x": 0, "y": 0, "width": 64, "height": 64}
    url = f"/api/images/{record['id']}/detail"
    with ThreadPoolExecutor() as pool:
        HEAVY_LOCK.acquire()
        try:
            busy = pool.submit(client.post, url, json=body).result(timeout=5)
            assert busy.status_code == 409, busy.text
            assert busy.headers["cache-control"] == "no-store"
            assert "retry" in busy.json()["detail"].lower()
            assert str(tmp_path) not in busy.text
            # Library and status browsing must stay responsive while blocked.
            listed = pool.submit(client.get, "/api/images").result(timeout=5)
            assert listed.status_code == 200
            jobs = pool.submit(
                client.get, "/api/hdr/jobs/6f1b1c1e-0000-4000-8000-000000000000"
            ).result(timeout=5)
            assert jobs.status_code == 404
        finally:
            HEAVY_LOCK.release()
    assert not HEAVY_LOCK.locked()
    threading.Event().wait(0)
    assert time.monotonic() > 0
    recovered = client.post(url, json=body)
    assert recovered.status_code == 200, recovered.text


def test_second_admitted_detail_request_conflicts_and_slot_is_released(tmp_path):
    import threading
    from concurrent.futures import ThreadPoolExecutor

    import raw_studio.app as module

    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((200, 150))).json()
    url = f"/api/images/{record['id']}/detail"
    body = {"x": 0, "y": 0, "width": 64, "height": 64}
    entered, release = threading.Event(), threading.Event()
    real_payload = module.detail_payload

    def slow_payload(*args, **kwargs):
        entered.set()
        assert release.wait(10)
        return real_payload(*args, **kwargs)

    module.detail_payload = slow_payload
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(client.post, url, json=body)
            assert entered.wait(10)
            second = pool.submit(client.post, url, json=body).result(timeout=10)
            assert second.status_code == 409, second.text
            assert "retry" in second.json()["detail"].lower()
            release.set()
            assert first.result(timeout=20).status_code == 200
    finally:
        module.detail_payload = real_payload
        release.set()
    assert client.post(url, json=body).status_code == 200


def test_detail_slot_is_released_after_rendering_failure(tmp_path):
    import raw_studio.app as module

    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((200, 150))).json()
    url = f"/api/images/{record['id']}/detail"
    body = {"x": 0, "y": 0, "width": 64, "height": 64}
    real_payload = module.detail_payload

    def broken_payload(*args, **kwargs):
        raise MemoryError("synthetic native failure")

    module.detail_payload = broken_payload
    try:
        with pytest.raises(MemoryError):
            client.post(url, json=body)
    finally:
        module.detail_payload = real_payload
    from raw_studio.app import HEAVY_LOCK

    assert not HEAVY_LOCK.locked()
    assert client.post(url, json=body).status_code == 200


def test_detail_runs_off_the_event_loop_under_the_heavy_lock(tmp_path):
    import asyncio

    import raw_studio.app as module

    observations = []
    real_payload = module.detail_payload

    def observe(*args, **kwargs):
        try:
            asyncio.get_running_loop()
            off_loop = False
        except RuntimeError:
            off_loop = True
        observations.append((module.HEAVY_LOCK.locked(), off_loop))
        return real_payload(*args, **kwargs)

    module.detail_payload = observe
    try:
        client = make_client(tmp_path)
        record = upload(client, ramp_bytes((160, 120))).json()
        response = client.post(
            f"/api/images/{record['id']}/detail",
            json={"x": 0, "y": 0, "width": 32, "height": 32},
        )
        assert response.status_code == 200, response.text
    finally:
        module.detail_payload = real_payload
    assert observations == [(True, True)]


CACHE = ".inspection-cache"


def cache_files(tmp_path):
    return sorted(p.name for p in (tmp_path / CACHE).iterdir()) if (tmp_path / CACHE).is_dir() else []


def test_repeated_detail_requests_reuse_bounded_disposable_cache_slots(tmp_path):
    client = make_client(tmp_path)
    first = upload(client, ramp_bytes((240, 180))).json()
    second = upload(client, ramp_bytes((160, 120))).json()
    body = {"x": 0, "y": 0, "width": 32, "height": 32}
    assert client.post(f"/api/images/{first['id']}/detail", json=body).status_code == 200
    assert cache_files(tmp_path) == ["cache.json", "source.npy"]
    # Never metadata.json: the catalog glob would otherwise scan this directory.
    assert "metadata.json" not in cache_files(tmp_path)
    assert not list(tmp_path.glob(f"{CACHE}/metadata.json"))
    assert len(client.get("/api/images").json()) == 2
    payload = np.load(tmp_path / CACHE / "source.npy", mmap_mode="r", allow_pickle=False)
    assert payload.shape == (180, 240, 3)
    assert payload.dtype == np.float32
    size = (tmp_path / CACHE / "source.npy").stat().st_size
    assert size <= 180 * 240 * 3 * 4 + 4096
    del payload
    assert client.post(f"/api/images/{first['id']}/detail", json=body).status_code == 200
    assert cache_files(tmp_path) == ["cache.json", "source.npy"]
    assert (tmp_path / CACHE / "source.npy").stat().st_size == size
    # A second photo occupies the other fixed slot within the shared budget.
    assert client.post(f"/api/images/{second['id']}/detail", json=body).status_code == 200
    assert cache_files(tmp_path) == ["cache-2.json", "cache.json", "source-2.npy", "source.npy"]
    switched = np.load(tmp_path / CACHE / "source-2.npy", mmap_mode="r", allow_pickle=False)
    assert switched.shape == (120, 160, 3)
    del switched
    from raw_studio.source_cache import MAX_PAYLOAD_BYTES

    assert sum(p.stat().st_size for p in (tmp_path / CACHE).glob("*.npy")) <= MAX_PAYLOAD_BYTES


def test_cached_detail_pixels_still_match_export_after_reuse(tmp_path):
    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("noise", (260, 200))).json()
    adjustments = {"frame": {"straighten": 9.5}, "exposure": 0.25}
    full = export_pixels(client, record["id"], adjustments)
    height, width = full.shape[:2]
    for _ in range(3):
        response = client.post(
            f"/api/images/{record['id']}/detail",
            json={"adjustments": adjustments, "x": 12, "y": 9, "width": 64, "height": 48},
        )
        assert response.status_code == 200, response.text
        np.testing.assert_array_equal(region_pixels(response.json()), full[9:57, 12:76])
    assert (width, height) == (full.shape[1], full.shape[0])


@pytest.mark.parametrize("damage", ["truncated", "garbage", "missing_descriptor", "stale_stat",
                                    "wrong_shape", "bad_json", "missing_source", "leftover_temp"])
def test_corrupt_incomplete_or_stale_cache_recovers_without_wrong_pixels(tmp_path, damage):
    import json

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("checker", (200, 150))).json()
    body = {"x": 4, "y": 6, "width": 48, "height": 40}
    full = export_pixels(client, record["id"], {})
    assert client.post(f"/api/images/{record['id']}/detail", json=body).status_code == 200
    cache = tmp_path / CACHE
    source, descriptor = cache / "source.npy", cache / "cache.json"
    if damage == "truncated":
        source.write_bytes(source.read_bytes()[: len(source.read_bytes()) // 3])
    elif damage == "garbage":
        source.write_bytes(b"\x00not an npy file at all" * 50)
    elif damage == "missing_descriptor":
        descriptor.unlink()
    elif damage == "stale_stat":
        entry = json.loads(descriptor.read_text())
        entry["stat"] = [1, 2, 3]
        descriptor.write_text(json.dumps(entry))
    elif damage == "wrong_shape":
        np.save(source, np.zeros((7, 5, 3), dtype=np.float32), allow_pickle=False)
    elif damage == "bad_json":
        descriptor.write_text("{not json")
    elif damage == "missing_source":
        source.unlink()
    elif damage == "leftover_temp":
        (cache / "source.tmp.npy").write_bytes(b"incomplete")
        (cache / "cache.tmp.json").write_text("incomplete")
    response = client.post(f"/api/images/{record['id']}/detail", json=body)
    assert response.status_code == 200, response.text
    np.testing.assert_array_equal(region_pixels(response.json()), full[6:46, 4:52])
    # A fresh process must also clear incomplete data rather than trusting it.
    restarted = make_client(tmp_path)
    again = restarted.post(f"/api/images/{record['id']}/detail", json=body)
    assert again.status_code == 200, again.text
    np.testing.assert_array_equal(region_pixels(again.json()), full[6:46, 4:52])
    assert cache_files(tmp_path) == ["cache.json", "source.npy"]


def test_source_deletion_invalidates_cache_and_never_serves_deleted_pixels(tmp_path):
    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("star", (200, 150))).json()
    other = upload(client, pattern_bytes("halo", (200, 150))).json()
    body = {"x": 0, "y": 0, "width": 64, "height": 64}
    first = client.post(f"/api/images/{record['id']}/detail", json=body)
    assert first.status_code == 200, first.text
    assert client.delete(f"/api/images/{record['id']}").status_code == 204
    gone = client.post(f"/api/images/{record['id']}/detail", json=body)
    assert gone.status_code == 404, gone.text
    # The other photograph must be decoded fresh, never served the stale entry.
    expected = export_pixels(client, other["id"], {})
    served = client.post(f"/api/images/{other['id']}/detail", json=body)
    assert served.status_code == 200, served.text
    np.testing.assert_array_equal(region_pixels(served.json()), expected[0:64, 0:64])
    assert region_pixels(served.json()).tobytes() != region_pixels(first.json()).tobytes()


def test_unwritable_cache_directory_still_serves_correct_detail(tmp_path):
    import os
    import stat

    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((180, 140))).json()
    body = {"x": 3, "y": 5, "width": 48, "height": 32}
    full = export_pixels(client, record["id"], {})
    original = (tmp_path / record["id"] / "original").read_bytes()
    cache = tmp_path / CACHE
    cache.mkdir(exist_ok=True)
    os.chmod(cache, stat.S_IRUSR | stat.S_IXUSR)
    try:
        response = client.post(f"/api/images/{record['id']}/detail", json=body)
        assert response.status_code == 200, response.text
        np.testing.assert_array_equal(region_pixels(response.json()), full[5:37, 3:51])
    finally:
        os.chmod(cache, stat.S_IRWXU)
    assert (tmp_path / record["id"] / "original").read_bytes() == original
    ok = client.post(f"/api/images/{record['id']}/detail", json=body)
    assert ok.status_code == 200, ok.text
    np.testing.assert_array_equal(region_pixels(ok.json()), full[5:37, 3:51])


def test_derived_masters_do_not_create_a_duplicate_source_cache(tmp_path):
    client = make_client(tmp_path)
    record, _ = make_master(client, tmp_path, "hdr", (150, 110))
    response = client.post(
        f"/api/images/{record['id']}/detail", json={"x": 0, "y": 0, "width": 32, "height": 32}
    )
    assert response.status_code == 200, response.text
    assert cache_files(tmp_path) == []


def test_cache_is_invalidated_when_the_original_file_changes_on_disk(tmp_path):
    """A replaced original must never be served from the previous entry."""
    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("star", (200, 150))).json()
    body = {"x": 0, "y": 0, "width": 64, "height": 64}
    first = client.post(f"/api/images/{record['id']}/detail", json=body)
    assert first.status_code == 200, first.text
    assert (tmp_path / CACHE / "source.npy").exists()
    # Same dimensions, entirely different pixels, written in place.
    (tmp_path / record["id"] / "original").write_bytes(pattern_bytes("halo", (200, 150)))
    expected = export_pixels(client, record["id"], {})
    served = client.post(f"/api/images/{record['id']}/detail", json=body)
    assert served.status_code == 200, served.text
    np.testing.assert_array_equal(region_pixels(served.json()), expected[0:64, 0:64])
    assert region_pixels(served.json()).tobytes() != region_pixels(first.json()).tobytes()


def test_stale_descriptor_for_a_changed_original_is_not_trusted(tmp_path):
    """Forge a descriptor that still points at old pixels for the live stat."""
    import json

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("star", (200, 150))).json()
    body = {"x": 0, "y": 0, "width": 64, "height": 64}
    assert client.post(f"/api/images/{record['id']}/detail", json=body).status_code == 200
    stale = np.load(tmp_path / CACHE / "source.npy", allow_pickle=False).copy()
    original = tmp_path / record["id"] / "original"
    original.write_bytes(pattern_bytes("halo", (200, 150)))
    expected = export_pixels(client, record["id"], {})
    # Descriptor claims the *new* stat while source.npy still holds old pixels.
    info = original.stat()
    descriptor = json.loads((tmp_path / CACHE / "cache.json").read_text())
    descriptor["stat"] = [info.st_size, int(info.st_mtime_ns), info.st_ino]
    (tmp_path / CACHE / "cache.json").write_text(json.dumps(descriptor))
    restarted = make_client(tmp_path)
    served = restarted.post(f"/api/images/{record['id']}/detail", json=body)
    assert served.status_code == 200, served.text
    # Startup recovery must have cleared the unverifiable entry, not served it.
    np.testing.assert_array_equal(region_pixels(served.json()), expected[0:64, 0:64])
    fresh = np.load(tmp_path / CACHE / "source.npy", allow_pickle=False)
    assert not np.array_equal(fresh, stale)


def test_cache_directory_blocked_by_a_file_still_serves_correct_detail(tmp_path):
    """Publication failures must fall back to a plain decode, never 500."""
    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((180, 140))).json()
    body = {"x": 3, "y": 5, "width": 48, "height": 32}
    full = export_pixels(client, record["id"], {})
    original = (tmp_path / record["id"] / "original").read_bytes()
    blocker = tmp_path / CACHE
    blocker.write_bytes(b"not a directory")
    for _ in range(2):
        response = client.post(f"/api/images/{record['id']}/detail", json=body)
        assert response.status_code == 200, response.text
        np.testing.assert_array_equal(region_pixels(response.json()), full[5:37, 3:51])
    assert blocker.is_file()
    assert (tmp_path / record["id"] / "original").read_bytes() == original


def test_cache_never_serves_one_photographs_pixels_for_another(tmp_path):
    """Directly exercise identity validation with a forged image_id."""
    import json

    from raw_studio.source_cache import SourceCache

    client = make_client(tmp_path)
    first = upload(client, pattern_bytes("star", (120, 90))).json()
    second = upload(client, pattern_bytes("halo", (120, 90))).json()
    cache = SourceCache(tmp_path)
    a = np.asarray(cache.load(first["id"], tmp_path / first["id"] / "original", False)).copy()
    descriptor = tmp_path / CACHE / "cache.json"
    entry = json.loads(descriptor.read_text())
    # Same stat identity, wrong image: only the image_id can reject this.
    info = (tmp_path / second["id"] / "original").stat()
    entry["stat"] = [info.st_size, int(info.st_mtime_ns), info.st_ino]
    descriptor.write_text(json.dumps(entry))
    cache.discard()
    b = np.asarray(
        cache.load(second["id"], tmp_path / second["id"] / "original", False)
    ).copy()
    cache.discard(remove=True)
    assert not np.array_equal(a, b)
    from raw_studio.imaging import decode

    np.testing.assert_array_equal(b, decode(tmp_path / second["id"] / "original", False))


def test_payload_rewritten_at_a_different_length_is_rejected(tmp_path):
    """The descriptor records the exact payload length, so tampering is caught."""
    from raw_studio.imaging import decode
    from raw_studio.source_cache import SourceCache

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("star", (200, 150))).json()
    path = tmp_path / record["id"] / "original"
    cache = SourceCache(tmp_path)
    try:
        expected = np.asarray(cache.load(record["id"], path, False)).copy()
        cache.discard()  # close mappings, keep the published entry on disk
        source = tmp_path / CACHE / "source.npy"
        # Same shape and dtype, wrong pixels, longer file: only the recorded byte
        # length distinguishes this from a legitimately published payload.
        with source.open("wb") as stream:
            np.save(stream, np.zeros((150, 200, 3), dtype=np.float32), allow_pickle=False)
            stream.write(b"\x00" * 64)
        served = np.asarray(cache.load(record["id"], path, False)).copy()
    finally:
        cache.discard(remove=True)
    np.testing.assert_array_equal(served, expected)
    np.testing.assert_array_equal(served, decode(path, False))


def test_published_entry_is_reused_across_a_photo_switch_and_back(tmp_path):
    """Exercise the on-disk descriptor path, not just the live mapping."""
    from raw_studio.source_cache import SourceCache

    client = make_client(tmp_path)
    first = upload(client, pattern_bytes("star", (140, 100))).json()
    second = upload(client, pattern_bytes("halo", (140, 100))).json()
    cache = SourceCache(tmp_path)
    try:
        paths = {r["id"]: tmp_path / r["id"] / "original" for r in (first, second)}
        a = np.asarray(cache.load(first["id"], paths[first["id"]], False)).copy()
        b = np.asarray(cache.load(second["id"], paths[second["id"]], False)).copy()
        cache.discard()
        again = np.asarray(cache.load(second["id"], paths[second["id"]], False)).copy()
    finally:
        cache.discard(remove=True)
    assert not np.array_equal(a, b)
    np.testing.assert_array_equal(again, b)


def test_transposed_cached_shape_is_rejected_despite_identical_byte_length(tmp_path):
    """Shape is validated explicitly; byte length alone cannot catch a transpose."""
    from raw_studio.imaging import decode
    from raw_studio.source_cache import SourceCache

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("star", (200, 150))).json()
    path = tmp_path / record["id"] / "original"
    cache = SourceCache(tmp_path)
    try:
        expected = np.asarray(cache.load(record["id"], path, False)).copy()
        assert expected.shape == (150, 200, 3)
        cache.discard()
        source = tmp_path / CACHE / "source.npy"
        before = source.stat().st_size
        np.save(source, np.zeros((200, 150, 3), dtype=np.float32), allow_pickle=False)
        assert source.stat().st_size == before  # identical length, wrong shape
        served = np.asarray(cache.load(record["id"], path, False)).copy()
    finally:
        cache.discard(remove=True)
    assert served.shape == (150, 200, 3)
    np.testing.assert_array_equal(served, decode(path, False))


def test_discard_closes_the_memory_mapping_before_eviction(tmp_path):
    from raw_studio.source_cache import SourceCache

    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((120, 90))).json()
    cache = SourceCache(tmp_path)
    try:
        mapped = cache.load(record["id"], tmp_path / record["id"] / "original", False)
        mapping = getattr(mapped, "_mmap", None)
        assert mapping is not None, "published entry should be a read-only memmap"
        assert not mapping.closed
        assert not mapped.flags.writeable
        cache.discard(remove=True)
        assert mapping.closed
        assert cache.mapping is None
        assert not (tmp_path / CACHE).exists()
    finally:
        cache.discard(remove=True)


def test_detail_never_reads_preview_pixels(tmp_path):
    """Detail must decode the original, never the reduced preview cache."""
    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("checker", (400, 300))).json()
    full = export_pixels(client, record["id"], {})
    # Poison the reduced preview: any use of it would change the pixels served.
    preview = tmp_path / record["id"] / "preview.npy"
    np.save(preview, np.zeros_like(np.load(preview, allow_pickle=False)), allow_pickle=False)
    response = client.post(
        f"/api/images/{record['id']}/detail",
        json={"x": 10, "y": 12, "width": 64, "height": 48},
    )
    assert response.status_code == 200, response.text
    region = region_pixels(response.json())
    np.testing.assert_array_equal(region, full[12:60, 10:74])
    assert region.any(), "poisoned preview must not be the source of detail pixels"


def test_detail_renders_only_the_region_in_bounded_tiles(tmp_path):
    """No full framed uint8 image, no full-image coordinate grids."""
    from raw_studio import imaging

    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("noise", (900, 700))).json()
    shapes = []
    real_tile = imaging._render_tile

    def observe(linear, adjustments, **kwargs):
        shapes.append(tuple(linear.shape[:2]))
        return real_tile(linear, adjustments, **kwargs)

    imaging._render_tile = observe
    try:
        response = client.post(
            f"/api/images/{record['id']}/detail",
            json={
                "adjustments": {"frame": {"straighten": 5.5}},
                "x": 300,
                "y": 220,
                "width": 300,
                "height": 260,
            },
        )
        assert response.status_code == 200, response.text
    finally:
        imaging._render_tile = real_tile
    assert shapes, "region rendering should sample tiles"
    assert max(max(shape) for shape in shapes) <= 256
    # 300x260 in <=256 tiles is 2x2 tiles; a whole-frame render would be far more.
    assert len(shapes) == 4
    assert sum(h * w for h, w in shapes) == 300 * 260


def test_detail_respects_the_fifty_million_pixel_decode_ceiling(tmp_path):
    from raw_studio import imaging

    client = make_client(tmp_path)
    record = upload(client, ramp_bytes((200, 150))).json()
    real_check = imaging.check_pixels
    imaging.check_pixels = lambda width, height: real_check(50_000_001, 1)
    try:
        response = client.post(
            f"/api/images/{record['id']}/detail", json={"x": 0, "y": 0, "width": 32, "height": 32}
        )
    finally:
        imaging.check_pixels = real_check
    assert response.status_code == 413, response.text
    assert "50 million pixel" in response.json()["detail"]
    assert str(tmp_path) not in response.text
    assert client.post(
        f"/api/images/{record['id']}/detail", json={"x": 0, "y": 0, "width": 32, "height": 32}
    ).status_code == 200


def test_real_raw_detail_region_matches_full_export_slice(tmp_path):
    """Camera-quality evidence, separate from the generated fixtures above."""
    from pathlib import Path

    samples = sorted((Path(__file__).resolve().parents[2] / "test-data" / "cr2" / "single").glob("*"))
    if not samples:
        pytest.skip("No real CR2 in test-data/cr2/single; RAW detail remains unverified")
    client = make_client(tmp_path)
    record = upload(client, samples[0].read_bytes(), samples[0].name).json()
    assert record["is_raw"] is True
    adjustments = {
        "exposure": 0.4,
        "contrast": 10,
        "frame": {"rotation": 90, "straighten": 3.5,
                  "crop": {"x": 0.2, "y": 0.15, "width": 0.5, "height": 0.5}},
    }
    full = export_pixels(client, record["id"], adjustments)
    height, width = full.shape[:2]
    x, y = width // 3, height // 4
    w, h = min(320, width - x), min(240, height - y)
    for _ in range(2):  # second pass exercises the published source cache
        response = client.post(
            f"/api/images/{record['id']}/detail",
            json={"adjustments": adjustments, "x": x, "y": y, "width": w, "height": h},
        )
        assert response.status_code == 200, response.text
        payload = response.json()
        assert (payload["output_width"], payload["output_height"]) == (width, height)
        assert (payload["source_width"], payload["source_height"]) == (
            record["width"],
            record["height"],
        )
        np.testing.assert_array_equal(region_pixels(payload), full[y : y + h, x : x + w])


RAW_SAMPLES = sorted(
    path
    for path in (Path(__file__).resolve().parents[2] / "test-data" / "cr2" / "single").glob("*")
    if path.suffix.lower() == ".cr2"
)


@pytest.mark.parametrize(
    "sample", RAW_SAMPLES or [None], ids=lambda p: p.name if p else "no-real-cr2"
)
def test_real_cr2_detail_region_matches_full_export_slice(tmp_path, sample):
    """Real RAW decode, not a synthetic fixture: region pixels must equal export."""
    if sample is None:
        pytest.skip("No real CR2 in test-data/cr2/single; RAW detail remains unverified")
    client = make_client(tmp_path)
    original = sample.read_bytes()
    record = client.post("/api/images", files={"file": (sample.name, original)}).json()
    assert record["is_raw"] is True
    adjustments = {"exposure": 0.35, "contrast": 10}
    full = export_pixels(client, record["id"], adjustments)
    assert full.shape[:2] == (record["height"], record["width"])
    # A high-detail interior rectangle, away from any border.
    x, y, w, h = record["width"] // 3, record["height"] // 3, 512, 384
    response = client.post(
        f"/api/images/{record['id']}/detail",
        json={"adjustments": adjustments, "x": x, "y": y, "width": w, "height": h},
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert (payload["source_width"], payload["source_height"]) == (
        record["width"],
        record["height"],
    )
    region = region_pixels(payload)
    np.testing.assert_array_equal(region, full[y : y + h, x : x + w])
    # Real RAW detail must carry genuine high-frequency variation, not flat mush.
    assert len(np.unique(region.reshape(-1, 3), axis=0)) > 500
    assert (tmp_path / record["id"] / "original").read_bytes() == original
    assert sample.read_bytes() == original


@pytest.mark.parametrize(
    "sample", RAW_SAMPLES or [None], ids=lambda p: p.name if p else "no-real-cr2"
)
def test_real_cr2_adjacent_regions_are_seamless_under_straighten(tmp_path, sample):
    if sample is None:
        pytest.skip("No real CR2 in test-data/cr2/single; RAW detail remains unverified")
    client = make_client(tmp_path)
    record = client.post(
        "/api/images", files={"file": (sample.name, sample.read_bytes())}
    ).json()
    adjustments = {"frame": {"straighten": 4.75}, "saturation": 15}
    full = export_pixels(client, record["id"], adjustments)
    height, width = full.shape[:2]
    tile = 256
    x0, y0 = width // 4, height // 4
    composite = np.zeros((tile * 2, tile * 2, 3), dtype=np.uint8)
    for row in range(2):
        for column in range(2):
            x, y = x0 + column * tile, y0 + row * tile
            piece = client.post(
                f"/api/images/{record['id']}/detail",
                json={"adjustments": adjustments, "x": x, "y": y,
                      "width": tile, "height": tile},
            )
            assert piece.status_code == 200, piece.text
            composite[row * tile : (row + 1) * tile, column * tile : (column + 1) * tile] = (
                region_pixels(piece.json())
            )
    np.testing.assert_array_equal(
        composite, full[y0 : y0 + tile * 2, x0 : x0 + tile * 2]
    )
