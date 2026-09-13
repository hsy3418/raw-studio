from io import BytesIO
from pathlib import Path

import pytest
import rawpy
from PIL import Image
from test_api import make_client

SAMPLES = sorted((Path(__file__).resolve().parents[2] / "test-data" / "cr2" / "single").glob("*"))
SAMPLES = [path for path in SAMPLES if path.suffix.lower() == ".cr2"]


def test_rawpy_native_library_available():
    assert rawpy.libraw_version
    with rawpy.RawPy() as raw:
        assert callable(raw.open_file)
        assert callable(raw.unpack)
        assert callable(raw.postprocess)


@pytest.mark.parametrize("sample", SAMPLES or [None], ids=lambda p: p.name if p else "no-real-cr2")
def test_real_cr2_import_preview_and_export(tmp_path, sample):
    if sample is None:
        pytest.skip("No real CR2 in test-data/cr2/single; RAW success remains unverified")
    original = sample.read_bytes()
    client = make_client(tmp_path)
    response = client.post("/api/images", files={"file": (sample.name, original)})
    assert response.status_code == 201, response.text
    record = response.json()
    assert record["is_raw"] is True
    assert record["width"] > 0 and record["height"] > 0
    assert (tmp_path / record["id"] / "original").read_bytes() == original
    preview = client.post(f"/api/images/{record['id']}/preview", json={})
    assert preview.status_code == 200
    assert max(preview.json()["width"], preview.json()["height"]) <= 1280
    for format in ("jpeg", "png"):
        result = client.post(
            f"/api/images/{record['id']}/export",
            json={
                "adjustments": {},
                "format": format,
            },
        )
        assert result.status_code == 200
        with Image.open(BytesIO(result.content)) as image:
            assert image.size == (record["width"], record["height"])
            assert image.info["icc_profile"]
            assert not image.getexif()
    assert sample.read_bytes() == original
