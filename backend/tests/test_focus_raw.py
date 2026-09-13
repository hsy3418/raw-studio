"""Native LibRaw tests with SYNTHETIC CFA DNGs, not camera quality fixtures."""

import hashlib

import numpy as np
import pytest
import tifffile
from test_api import make_client, upload
from test_focus_api import wait_job
from test_hdr_raw import synthetic_dng


@pytest.mark.parametrize("wb", [[1, 1, 1, 1], None], ids=["common-wb", "missing-wb"])
def test_native_focus_decode_has_stable_white_level_and_preserves_sources(
    tmp_path, monkeypatch, wb
):
    from raw_studio import focus_jobs, imaging

    samples = np.broadcast_to(np.linspace(500, 4000, 128).astype("u2"), (128, 128)).copy()
    peaked = samples.copy()
    peaked[:16, :16] = 8000  # only this frame crosses default LibRaw maximum threshold
    client = make_client(tmp_path)
    ids = []
    for i, frame in enumerate([samples, peaked]):
        response = upload(client, synthetic_dng(frame), f"synthetic-focus-{i}.dng")
        assert response.status_code == 201, response.text
        ids.append(response.json()["id"])
    originals = {
        p: hashlib.sha256(p.read_bytes()).hexdigest() for i in ids for p in (tmp_path / i).iterdir()
    }
    ordinary = [imaging.decode(tmp_path / i / "original", True, wb) for i in ids]
    center = np.s_[32:96, 32:96, :]
    assert np.median(ordinary[1][center] / ordinary[0][center]) == pytest.approx(1.25, rel=0.003)
    decoded, options = [], []
    native = focus_jobs.decode

    def observe(*args, **kwargs):
        frame = native(*args, **kwargs)  # real decoder; no synthesized return values
        decoded.append(frame)
        options.append(kwargs)
        return frame

    monkeypatch.setattr(focus_jobs, "decode", observe)
    monkeypatch.setattr(focus_jobs, "reference_camera_wb", lambda _: wb)
    response = client.post(
        "/api/focus/jobs",
        json={
            "image_ids": ids,
            "reference_id": ids[0],
            "align": False,
        },
    )
    assert response.status_code == 202, response.text
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded", job
    assert all(o["hdr"] is True and o["camera_wb"] == wb for o in options)
    np.testing.assert_allclose(decoded[0][center], decoded[1][center], atol=1e-5)
    master = tifffile.imread(tmp_path / job["result_id"] / "master.tif")
    np.testing.assert_allclose(master[center], decoded[0][center], atol=1e-5)
    for path, digest in originals.items():
        assert hashlib.sha256(path.read_bytes()).hexdigest() == digest
