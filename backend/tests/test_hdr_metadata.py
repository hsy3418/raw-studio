"""Synthetic EXIF and RAW decoder parameter tests, not a camera bracket test."""

import math
from io import BytesIO

import numpy as np
import pytest
from PIL import Image
from test_api import make_client, upload


def exif_image(seconds=1 / 100, aperture=4, iso=100):
    exif = Image.Exif()
    exif[33434], exif[33437], exif[34855] = seconds, aperture, iso
    stream = BytesIO()
    Image.new("RGB", (12, 8)).save(stream, "JPEG", exif=exif)
    return stream.getvalue()


def test_import_extracts_exposure_ev_or_null(tmp_path):
    client = make_client(tmp_path)
    record = upload(client, exif_image(), "exif.jpg").json()
    assert record.get("kind") == "original"
    assert record.get("exposure_ev") == pytest.approx(math.log2(0.01 * 100 / 16))
    missing = upload(client).json()
    assert "exposure_ev" in missing and missing["exposure_ev"] is None
    invalid = upload(client, exif_image(aperture=0), "invalid.jpg").json()
    assert invalid["exposure_ev"] is None


def test_raw_decode_accepts_common_reference_white_balance(monkeypatch, tmp_path):
    from raw_studio import imaging

    calls = []

    class FakeRaw:
        sizes = type("Sizes", (), {"raw_width": 4, "raw_height": 3})()

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def open_file(self, path):
            pass

        def unpack(self):
            pass

        def postprocess(self, **kwargs):
            calls.append(kwargs)
            return np.full((3, 4, 3), 1234, dtype="u2")

    monkeypatch.setattr(imaging.rawpy, "RawPy", FakeRaw)
    imaging.decode(tmp_path / "synthetic.cr2", True, camera_wb=[2, 1, 1.5, 1])
    assert calls[0]["user_wb"] == [2, 1, 1.5, 1]
    assert calls[0]["use_camera_wb"] is False
    assert calls[0]["no_auto_bright"] is True
    assert calls[0]["gamma"] == (1, 1)


def test_worker_uses_reference_raw_wb_and_warns_on_capture_mismatch(tmp_path, monkeypatch):
    from raw_studio import hdr_jobs
    from raw_studio.storage import load_record, save_record
    from test_hdr_api import bracket, wait_job

    client = make_client(tmp_path)
    request = bracket(client)
    assert hasattr(hdr_jobs, "reference_camera_wb"), "Worker common RAW WB missing"
    for image_id in request["image_ids"]:
        record = load_record(tmp_path / image_id)
        record["is_raw"] = True  # synthetic RAW boundary only; bytes remain PNG
        save_record(tmp_path / image_id, record)
    seen = []

    def wb(path):
        assert path.parent.name == request["reference_id"]
        return [2, 1, 1.5, 1]

    def metadata(path):
        return {
            "iso": 100 if path.parent.name == request["reference_id"] else 200,
            "aperture": 4,
            "exposure_ev": 999,
        }

    original_decode = hdr_jobs.decode

    def fake_raw_decode(path, is_raw, camera_wb=None, *, hdr=False):
        assert hdr is True
        seen.append(camera_wb)
        return original_decode(path, False)

    monkeypatch.setattr(hdr_jobs, "reference_camera_wb", wb)
    monkeypatch.setattr(hdr_jobs, "capture_metadata", metadata)
    monkeypatch.setattr(hdr_jobs, "decode", fake_raw_decode)
    response = client.post("/api/hdr/jobs", json=request)
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded", job
    assert seen == [[2, 1, 1.5, 1]] * 3
    result = next(r for r in client.get("/api/images").json() if r["id"] == job["result_id"])
    assert any("ISO" in w for w in result["hdr"]["warnings"])
    assert result["hdr"]["exposure_evs"] == [-3, 0, 2]  # explicit EVs override metadata
