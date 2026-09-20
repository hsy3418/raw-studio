"""Actual supplied Canon CR2 through linked-source native handles, not a copy."""

import hashlib
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
from fastapi import HTTPException
from PIL import Image
from raw_studio.models import WhiteBalanceRequest
from raw_studio.sources import source_context
from raw_studio.white_balance import white_balance_payload
from test_api import make_client
from test_detail_api import region_pixels
from test_folders import register


def test_actual_cr2_linked_index_lens_wb_detail_export_delete(tmp_path):
    source = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    if not source.exists():
        pytest.skip("supplied Canon CR2 fixture not installed")
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    client = make_client(tmp_path)
    root = register(client, source.parent)
    folder_url = f"/api/folders/{root['id']}"
    listing = client.get(folder_url + "/entries").json()
    assert source.name in {entry["name"] for entry in listing["entries"]}
    assert client.get("/api/images").json() == []
    thumbnail = client.get(folder_url + "/thumbnail", params={"path": source.name})
    assert thumbnail.status_code == 200, thumbnail.text
    response = client.post(folder_url + "/open", json={"path": source.name})
    assert response.status_code == 200, response.text
    record = response.json()
    assert record["is_raw"] and record["lens_metadata"]
    assert record["source"]["fingerprint"]["sha256"] == digest
    folder = tmp_path / record["id"]
    assert not (folder / "original").exists()
    url = f"/api/images/{record['id']}"
    profiles = client.get(url + "/lens-profiles")
    assert profiles.status_code == 200 and profiles.json()["matched_profile"]
    # Real native source cache through the exact central held-descriptor path.
    with source_context(folder, record) as path:
        linear = client.app.state.source_cache.load(record["id"], path, True)
        chosen = None
        for y in np.linspace(0.1, 0.9, 20):
            for x in np.linspace(0.1, 0.9, 20):
                try:
                    chosen = {"frame": {}, "x": float(x), "y": float(y)}
                    white_balance_payload(linear, WhiteBalanceRequest(**chosen), record)
                    break
                except HTTPException:
                    chosen = None
            if chosen:
                break
        assert chosen is not None
    wb = client.post(url + "/white-balance", json=chosen)
    assert wb.status_code == 200, wb.text
    sample = wb.json()
    corrected = np.array(sample["sample_rgb"]) * [
        sample["white_balance_red"],
        1,
        sample["white_balance_blue"],
    ]
    np.testing.assert_allclose(corrected, np.repeat(corrected[1], 3), rtol=1e-6)
    settings = {
        "exposure": 0.3,
        "white_balance_red": sample["white_balance_red"],
        "white_balance_blue": sample["white_balance_blue"],
        "lens": {"profile": profiles.json()["matched_profile"], "distortion": True},
        "frame": {"crop": {"x": 0.2, "y": 0.2, "width": 0.4, "height": 0.4}},
    }
    assert client.put(url + "/adjustments", json=settings).status_code == 200
    preview = client.post(url + "/preview", json=settings)
    assert preview.status_code == 200
    region = client.post(
        url + "/detail", json={"adjustments": settings, "x": 80, "y": 90, "width": 64, "height": 48}
    )
    assert region.status_code == 200, region.text
    exported = client.post(url + "/export", json={"format": "png", "adjustments": settings})
    assert exported.status_code == 200, exported.text[:200]
    pixels = np.asarray(Image.open(BytesIO(exported.content)))
    np.testing.assert_array_equal(region_pixels(region.json()), pixels[90:138, 80:144])
    assert pixels.shape[:2] == (preview.json()["output_height"], preview.json()["output_width"])
    assert hashlib.sha256(source.read_bytes()).hexdigest() == digest
    assert not any(p.is_symlink() for p in tmp_path.rglob("*"))
    assert client.delete(url).status_code == 204
    assert hashlib.sha256(source.read_bytes()).hexdigest() == digest
    assert not folder.exists()
    print(
        {
            "source": source.name,
            "dimensions": [record["width"], record["height"]],
            "export_dimensions": [pixels.shape[1], pixels.shape[0]],
            "source_sha256": digest,
        }
    )


def test_actual_cr2_linked_noise_stack_shared_offsets(tmp_path, monkeypatch):
    """Two links to one fixture test I/O, not real burst/noise quality."""
    import os
    import time

    import rawpy
    import tifffile

    source = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    if not source.exists():
        pytest.skip("supplied Canon CR2 fixture not installed")
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    client = make_client(tmp_path)
    real_open, native_raw = Path.open, rawpy.RawPy
    offsets = []

    def shared_open(path, *args, **kwargs):
        if str(path.parent) in {"/proc/self/fd", "/dev/fd"}:
            return os.fdopen(os.dup(int(path.name)), "rb")
        return real_open(path, *args, **kwargs)

    class ObservedRaw:
        def __enter__(self):
            self.raw = native_raw()
            return self

        def open_file(self, path):
            fd = int(Path(path).name)
            offsets.append(os.lseek(fd, 0, os.SEEK_CUR))
            assert offsets[-1] == 0, "RAW reader inherited EXIF/native offset"
            return self.raw.open_file(path)

        def __getattr__(self, name):
            return getattr(self.raw, name)

        def __exit__(self, *args):
            self.raw.close()

    monkeypatch.setattr(Path, "open", shared_open)
    monkeypatch.setattr(rawpy, "RawPy", ObservedRaw)
    records = []
    # Overlapping registrations provide distinct IDs without copying/writing originals.
    for root in [source.parent, source.parent.parent]:
        registered = register(client, root)
        response = client.post(
            f"/api/folders/{registered['id']}/open",
            json={"path": source.relative_to(root).as_posix()},
        )
        assert response.status_code == 200, response.text
        records.append(response.json())
    ids = [record["id"] for record in records]
    assert len(set(ids)) == 2
    offsets.clear()
    response = client.post(
        "/api/noise/jobs",
        json={"image_ids": ids, "reference_id": ids[0], "align": False},
    )
    assert response.status_code == 202, response.text
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        job = client.get(f"/api/noise/jobs/{response.json()['id']}").json()
        if job["status"] in {"succeeded", "failed", "cancelled"}:
            break
        time.sleep(0.05)
    assert job["status"] == "succeeded", job
    assert offsets == [0, 0, 0]  # reference WB, then the two actual LibRaw decodes
    master = tifffile.memmap(tmp_path / job["result_id"] / "master.tif", mode="r")
    assert master.shape == (records[0]["height"], records[0]["width"], 3)
    assert np.isfinite(master).all()
    del master
    assert not any((tmp_path / image_id / "original").exists() for image_id in ids)
    assert hashlib.sha256(source.read_bytes()).hexdigest() == digest
    assert not list(tmp_path.glob(".noise-*"))
