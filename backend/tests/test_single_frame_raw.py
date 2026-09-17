"""Supplied CR2 pipeline evidence, not camera/noise quality ground truth."""

import hashlib
import time
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from test_api import make_client, upload
from test_detail_api import region_pixels


def test_actual_cr2_detail_lens_frame_export_preserves_source(tmp_path):
    path = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    if not path.exists():
        pytest.skip("supplied Canon RAW fixture is not installed")
    digest = hashlib.sha256(path.read_bytes()).digest()
    client = make_client(tmp_path)
    started = time.monotonic()
    response = upload(client, path.read_bytes(), path.name)
    assert response.status_code == 201, response.text
    imported = time.monotonic()
    record = response.json()
    url = f"/api/images/{record['id']}"
    profile = client.get(url + "/lens-profiles").json()["matched_profile"]
    settings = {
        "detail": {"luminance": 70, "color": 85, "sharpening": 55},
        "lens": {"profile": profile, "distortion": True},
        "frame": {
            "rotation": 90,
            "straighten": 5,
            "crop": {"x": 0.15, "y": 0.17, "width": 0.4, "height": 0.4},
        },
    }
    plain = {**settings, "detail": {"luminance": 0, "color": 0, "sharpening": 0}}
    baseline = client.post(url + "/preview", json=plain)
    preview = client.post(url + "/preview", json=settings)
    assert preview.status_code == baseline.status_code == 200
    assert preview.json()["image"] != baseline.json()["image"]
    assert client.put(url + "/adjustments", json=settings).status_code == 200
    reloaded = make_client(tmp_path).get("/api/images").json()[0]
    assert reloaded["adjustments"]["detail"] == settings["detail"]
    before_region = time.monotonic()
    region = client.post(
        url + "/detail",
        json={"adjustments": settings, "x": 100, "y": 200, "width": 128, "height": 96},
    )
    cold = time.monotonic()
    assert region.status_code == 200, region.text
    warm = client.post(
        url + "/detail",
        json={"adjustments": settings, "x": 228, "y": 200, "width": 128, "height": 96},
    )
    warmed = time.monotonic()
    assert warm.status_code == 200, warm.text
    export = client.post(url + "/export", json={"adjustments": settings, "format": "png"})
    finished = time.monotonic()
    assert export.status_code == 200, export.text[:100]
    full = np.asarray(Image.open(BytesIO(export.content)))
    assert full.shape[:2] == (preview.json()["output_height"], preview.json()["output_width"])
    np.testing.assert_array_equal(region_pixels(region.json()), full[200:296, 100:228])
    np.testing.assert_array_equal(region_pixels(warm.json()), full[200:296, 228:356])
    folder = tmp_path / record["id"]
    assert hashlib.sha256((folder / "original").read_bytes()).digest() == digest
    assert hashlib.sha256(path.read_bytes()).digest() == digest
    print(
        {
            "source": [record["width"], record["height"]],
            "export": [full.shape[1], full.shape[0]],
            "import_s": imported - started,
            "cold_detail_s": cold - before_region,
            "warm_detail_s": warmed - cold,
            "cropped_export_s": finished - warmed,
        }
    )
    client.app.state.source_cache.discard(remove=True)
    # This native fixture is large: remove only this test-owned import immediately.
    assert client.delete(url).status_code == 204
