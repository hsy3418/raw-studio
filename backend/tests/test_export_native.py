"""Serial native-export checks. Derived masters below are synthetic float TIFFs."""

import hashlib
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
import tifffile
from PIL import Image
from raw_studio.storage import load_record, save_record
from test_api import make_client
from test_export_jobs import payload, photo, wait_job


def derived(client, storage, kind):
    record = photo(client)
    folder = storage / record["id"]
    record = load_record(folder)
    record["kind"] = kind
    tifffile.imwrite(
        folder / "master.tif",
        np.linspace(0, 1, 17 * 11 * 3, dtype=np.float32).reshape(11, 17, 3),
        photometric="rgb",
    )
    save_record(folder, record)
    return record


@pytest.mark.parametrize("kind", ["hdr", "focus", "noise"])
def test_derived_map_closed_before_publication_and_master_unchanged(tmp_path, monkeypatch, kind):
    from raw_studio import export_jobs

    client = make_client(tmp_path)
    record = derived(client, tmp_path, kind)
    master = tmp_path / record["id"] / "master.tif"
    digest = hashlib.sha256(master.read_bytes()).hexdigest()
    manager = client.app.state.export_jobs
    mapping = []
    real_map = export_jobs.tifffile.memmap
    real_publish = manager.spool.publish

    def observed(*args, **kwargs):
        array = real_map(*args, **kwargs)
        mapping.append(array._mmap)
        return array

    def publish(*args, **kwargs):
        assert mapping and all(m.closed for m in mapping)
        return real_publish(*args, **kwargs)

    monkeypatch.setattr(export_jobs.tifffile, "memmap", observed)
    monkeypatch.setattr(manager.spool, "publish", publish)
    response = client.post("/api/export/jobs", json=payload(record))
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded", job
    assert mapping and all(m.closed for m in mapping)
    assert hashlib.sha256(master.read_bytes()).hexdigest() == digest
    assert client.delete(f"/api/export/jobs/{job['id']}").status_code == 204
    assert hashlib.sha256(master.read_bytes()).hexdigest() == digest


def test_legacy_export_closes_derived_map(tmp_path, monkeypatch):
    from raw_studio import app

    client = make_client(tmp_path)
    record = derived(client, tmp_path, "focus")
    real_map = app.tifffile.memmap
    mappings = []

    def observed(*args, **kwargs):
        array = real_map(*args, **kwargs)
        mappings.append(array._mmap)
        return array

    monkeypatch.setattr(app.tifffile, "memmap", observed)
    response = client.post(
        f"/api/images/{record['id']}/export", json={"format": "png", "adjustments": {}}
    )
    assert response.status_code == 200
    assert mappings and all(m.closed for m in mappings)


def test_actual_canon_cr2_cropped_resized_jpeg_png_and_source_hashes(tmp_path):
    import time

    fixture = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    assert fixture.is_file(), "Supplied Canon fixture required for native acceptance"
    source_bytes = fixture.read_bytes()
    digest = hashlib.sha256(source_bytes).hexdigest()
    client = make_client(tmp_path)
    start = time.monotonic()
    response = client.post("/api/images", files={"file": (fixture.name, source_bytes)})
    assert response.status_code == 201, response.text
    record = response.json()
    assert record["is_raw"]
    sizes = []
    for format in ("jpeg", "png"):
        request = payload(record)
        request["settings"].update(format=format, resize={"mode": "long_edge", "long_edge": 320})
        request["items"][0]["adjustments"]["frame"]["crop"] = {
            "x": 0.25,
            "y": 0.25,
            "width": 0.5,
            "height": 0.5,
        }
        response = client.post("/api/export/jobs", json=request)
        assert response.status_code == 202, response.text
        job = wait_job(client, response.json()["id"], timeout=120)
        assert job["status"] == "succeeded", job
        (item,) = job["items"]
        attachment = client.get(item["download_url"])
        with Image.open(BytesIO(attachment.content)) as image:
            image.load()
            assert image.size == (item["width"], item["height"])
            assert max(image.size) == 320
            assert image.format.lower() == format
            assert image.mode == "RGB" and image.info["icc_profile"] and not image.getexif()
            assert np.asarray(image).std() > 1
            sizes.append(image.size)
        assert client.delete(f"/api/export/jobs/{job['id']}").status_code == 204
    assert sizes[0] == sizes[1]
    assert hashlib.sha256(fixture.read_bytes()).hexdigest() == digest
    managed_digest = hashlib.sha256((tmp_path / record["id"] / "original").read_bytes()).hexdigest()
    assert managed_digest == digest
    print(
        {
            "fixture": fixture.name,
            "source_sha256": digest,
            "managed_sha256": managed_digest,
            "catalog_dimensions": [record["width"], record["height"]],
            "output_dimensions": sizes,
            "elapsed_seconds": round(time.monotonic() - start, 3),
        }
    )
