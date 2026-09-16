"""Neutral sampling always reads the decoded original/master, never saved edits."""

import hashlib
from io import BytesIO

import numpy as np
from PIL import Image
from raw_studio.imaging import srgb_to_linear
from test_api import make_client, upload
from test_detail_api import export_pixels


def cast_bytes(size=(40, 30), color=(100, 130, 160)):
    stream = BytesIO()
    Image.new("RGB", size, color).save(stream, "PNG")
    return stream.getvalue()


def hashes(folder):
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.iterdir() if p.is_file()}


def test_sampler_returns_original_linear_correction_without_saving_or_accumulating(tmp_path):
    client = make_client(tmp_path)
    record = upload(client, cast_bytes()).json()
    url = f"/api/images/{record['id']}"
    folder = tmp_path / record["id"]
    original_hashes = hashes(folder)
    body = {"frame": {}, "x": 0.5, "y": 0.5}
    response = client.post(url + "/white-balance", json=body)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    payload = response.json()
    assert set(payload) == {
        "white_balance_red", "white_balance_blue", "sample_rgb", "sample_count", "basis"
    }
    base = srgb_to_linear(np.array([[[100, 130, 160]]], dtype=np.uint8))[0, 0]
    np.testing.assert_allclose(payload["sample_rgb"], base, rtol=1e-6)
    np.testing.assert_allclose(
        [payload["white_balance_red"], payload["white_balance_blue"]], base[1] / base[[0, 2]],
        rtol=1e-6,
    )
    assert payload["sample_count"] == 81
    assert payload["basis"] == "decoded-linear-srgb"
    assert hashes(folder) == original_hashes
    edits = {key: payload[key] for key in ("white_balance_red", "white_balance_blue")}
    pixels = export_pixels(client, record["id"], edits)
    np.testing.assert_array_equal(pixels, np.full_like(pixels, 130))
    assert client.put(url + "/adjustments", json={**edits, "exposure": 1}).status_code == 200
    saved_hashes = hashes(folder)
    assert client.post(url + "/white-balance", json=body).json() == payload
    assert hashes(folder) == saved_hashes
