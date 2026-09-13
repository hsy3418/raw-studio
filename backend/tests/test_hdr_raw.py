"""Native rawpy regression with synthetic CFA DNGs, not camera-quality validation."""

from io import BytesIO

import numpy as np
import pytest
import tifffile
from test_api import make_client, upload
from test_hdr_api import wait_job


def synthetic_dng(samples):
    stream = BytesIO()
    tifffile.imwrite(
        stream,
        samples,
        photometric=32803,  # CFA
        metadata=None,
        extratags=[
            (271, "s", 0, "Synthetic", False),  # Make
            (272, "s", 0, "HDR regression", False),  # Model
            (33421, "H", 2, (2, 2), False),  # CFARepeatPatternDim
            (33422, "B", 4, (0, 1, 1, 2), False),  # RGGB
            (50706, "B", 4, (1, 4, 0, 0), False),  # DNGVersion
            (50707, "B", 4, (1, 1, 0, 0), False),  # DNGBackwardVersion
            (50708, "s", 0, "Synthetic HDR regression", False),
            (50714, "H", 1, 0, False),  # BlackLevel
            (50717, "I", 1, 10000, False),  # WhiteLevel
            (50721, "2i", 9, (1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1), False),
            (50728, "2I", 3, (1, 1, 1, 1, 1, 1), False),  # AsShotNeutral
            (50778, "H", 1, 21, False),  # CalibrationIlluminant1: D65
        ],
    )
    return stream.getvalue()


@pytest.mark.parametrize("reference_wb", [[1, 1, 1, 1], None], ids=["common-wb", "missing-wb"])
def test_native_raw_hdr_preserves_exposure_ratio_and_radiance(tmp_path, monkeypatch, reference_wb):
    from raw_studio import hdr_jobs, imaging

    # The long frame crosses LibRaw's default 0.75 maximum-adjustment threshold;
    # the short frame does not. Both have the same declared black/white levels.
    short = np.broadcast_to(np.linspace(500, 4000, 128).astype("u2"), (128, 128)).copy()
    client = make_client(tmp_path)
    ids = []
    ordinary = []
    for name, samples in [("short", short), ("long", short * 2)]:
        response = upload(client, synthetic_dng(samples), f"{name}.dng")
        assert response.status_code == 201, response.text
        record = response.json()
        assert record["is_raw"] is True
        ids.append(record["id"])
        ordinary.append(imaging.decode(tmp_path / record["id"] / "original", True, [1] * 4))

    # Keep the existing single-image rendering behavior, including its default
    # maximum adjustment. This is precisely why HDR needs a separate decode mode.
    center = np.s_[32:96, 32:96, :]
    assert float(np.median(ordinary[1][center] / ordinary[0][center])) == pytest.approx(
        2.5, rel=0.003
    )

    decoded = []
    native_decode = hdr_jobs.decode

    def observe_decode(*args, **kwargs):
        frame = native_decode(*args, **kwargs)  # real rawpy/LibRaw, not fake pixels
        decoded.append(frame)
        return frame

    monkeypatch.setattr(hdr_jobs, "decode", observe_decode)
    monkeypatch.setattr(hdr_jobs, "reference_camera_wb", lambda path: reference_wb)
    response = client.post(
        "/api/hdr/jobs",
        json={
            "image_ids": ids,
            "exposure_evs": [-1, 0],
            "reference_id": ids[1],
            "align": False,
            "deghost": "off",
        },
    )
    assert response.status_code == 202, response.text
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded", job
    assert len(decoded) == 2
    ratio = float(np.median(decoded[1][center] / decoded[0][center]))
    assert ratio == pytest.approx(2, rel=0.003), f"HDR long/short ratio was {ratio}"
    np.testing.assert_allclose(decoded[1][center], decoded[0][center] * 2, rtol=0.003, atol=0.001)

    master = tifffile.imread(tmp_path / job["result_id"] / "master.tif")
    # The short frame never triggered maximum adjustment, so it independently
    # anchors expected radiance in the long/reference exposure's units.
    np.testing.assert_allclose(master[center], ordinary[0][center] * 2, rtol=0.003, atol=0.001)
