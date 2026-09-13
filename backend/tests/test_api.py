import importlib.util
from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from PIL import Image


def make_client(tmp_path):
    assert importlib.util.find_spec("raw_studio.app"), "Application factory is not implemented"
    from raw_studio.app import create_app

    return TestClient(create_app(tmp_path), base_url="http://127.0.0.1:8000")


def image_bytes(size=(12, 8), color=(64, 128, 192), format="PNG", **kwargs):
    stream = BytesIO()
    Image.new("RGB", size, color).save(stream, format=format, **kwargs)
    return stream.getvalue()


def upload(client, data=None, name="photo.png"):
    return client.post("/api/images", files={"file": (name, data or image_bytes())})


def test_import_persists_original_and_linear_preview(tmp_path):
    import json
    from uuid import UUID

    import numpy as np

    client = make_client(tmp_path)
    original = image_bytes(size=(1600, 800))
    response = upload(client, original)
    assert response.status_code == 201, response.text
    record = response.json()
    assert str(UUID(record["id"])) == record["id"]
    assert (record["width"], record["height"], record["is_raw"]) == (1600, 800, False)
    assert record["filename"] == "photo.png"
    assert record["adjustments"]["gamma"] == 1
    folder = tmp_path / record["id"]
    assert (folder / "original").read_bytes() == original
    assert json.loads((folder / "metadata.json").read_text()) == record
    cache = np.load(folder / "preview.npy", allow_pickle=False)
    assert cache.shape == (640, 1280, 3)
    assert cache.dtype == np.float32
    assert cache[0, 0, 0] == pytest.approx(0.05126946, abs=1e-6)


def test_preview_histogram_matches_actual_jpeg(tmp_path):
    import base64

    import numpy as np

    client = make_client(tmp_path)
    record = upload(client).json()
    response = client.post(f"/api/images/{record['id']}/preview", json={})
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert (body["width"], body["height"]) == (12, 8)
    rendered = np.asarray(Image.open(BytesIO(base64.b64decode(body["image"].split(",")[1]))))
    for i, channel in enumerate(("red", "green", "blue")):
        assert (
            body["histogram"][channel]
            == np.bincount(rendered[:, :, i].ravel(), minlength=256).tolist()
        )
    luma = np.rint(rendered @ np.array([0.2126, 0.7152, 0.0722])).astype("uint8")
    assert body["histogram"]["luminance"] == np.bincount(luma.ravel(), minlength=256).tolist()
    assert body["clipping"] == {"shadows": 0, "highlights": 0}
    assert abs(int(rendered[0, 0, 0]) - 64) <= 2


@pytest.mark.parametrize(
    "settings",
    [
        {"exposure": 5},
        {"contrast": -101},
        {"temperature": 101},
        {"tint": -101},
        {"saturation": 101},
        {"black_point": 0.5},
        {"white_point": 0.5},
        {"gamma": 0},
        {"unknown": 1},
        {"exposure": "NaN"},
        {"gamma": "Infinity"},
        {"curve": []},
        {"curve": [{"x": 0, "y": 0}]},
        {"curve": [{"x": 0.1, "y": 0}, {"x": 1, "y": 1}]},
        {"curve": [{"x": 0, "y": 0}, {"x": 0, "y": 0.5}, {"x": 1, "y": 1}]},
        {"curve": [{"x": 0, "y": -1}, {"x": 1, "y": 1}]},
        {"curve": [{"x": 0, "y": 0, "extra": 1}, {"x": 1, "y": 1}]},
    ],
)
def test_rejects_invalid_adjustments(tmp_path, settings):
    client = make_client(tmp_path)
    record = upload(client).json()
    response = client.post(f"/api/images/{record['id']}/preview", json=settings)
    assert response.status_code == 422, response.text


def test_saved_edits_reload_but_preview_does_not_save(tmp_path):
    client = make_client(tmp_path)
    first = upload(client).json()
    second = upload(client, name="other.png").json()
    url = f"/api/images/{first['id']}"
    saved = client.put(url + "/adjustments", json={"exposure": 1.25, "gamma": 1.2})
    assert saved.status_code == 200
    client.post(url + "/preview", json={}).raise_for_status()
    reloaded = make_client(tmp_path).get("/api/images")
    assert reloaded.status_code == 200
    assert [x["id"] for x in reloaded.json()] == [second["id"], first["id"]]
    assert reloaded.json()[1] == saved.json()
    assert saved.json()["adjustments"]["exposure"] == 1.25
    assert not list(tmp_path.rglob("*.tmp"))


@pytest.mark.parametrize("format", ["jpeg", "png"])
def test_export_full_resolution_profile_without_source_metadata(tmp_path, format):
    from PIL import ImageCms

    client = make_client(tmp_path)
    exif = Image.Exif()
    exif[0x010E] = "PRIVATE original metadata"
    exif[0x8825] = {1: "N", 2: (51.0, 30.0, 0.0), 3: "W", 4: (0.0, 1.0, 0.0)}
    original = image_bytes(size=(1400, 700), exif=exif)
    record = upload(client, original, name='../../unsafe"name.png').json()
    response = client.post(
        f"/api/images/{record['id']}/export",
        json={
            "adjustments": {"exposure": 1},
            "format": format,
        },
    )
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-type"] == "image/" + format
    disposition = response.headers["content-disposition"]
    assert disposition.startswith("attachment;")
    assert "../" not in disposition and "unsafe" not in disposition
    with Image.open(BytesIO(response.content)) as output:
        assert output.size == (1400, 700)
        assert output.mode == "RGB"
        assert len(output.getexif()) == 0
        profile = ImageCms.ImageCmsProfile(BytesIO(output.info["icc_profile"]))
        assert "sRGB" in ImageCms.getProfileName(profile)
        assert abs(output.getpixel((0, 0))[0] - 90) <= 2
    assert (tmp_path / record["id"] / "original").read_bytes() == original


def test_delete_only_managed_copy(tmp_path):
    source = tmp_path / "source.png"
    source.write_bytes(image_bytes())
    client = make_client(tmp_path / "data")
    record = upload(client, source.read_bytes()).json()
    response = client.delete(f"/api/images/{record['id']}")
    assert response.status_code == 204
    assert response.content == b""
    assert client.get("/api/images").json() == []
    assert not (tmp_path / "data" / record["id"]).exists()
    assert source.read_bytes() == image_bytes()


@pytest.mark.parametrize(
    ("name", "data", "status"),
    [
        ("no.txt", b"bad", 415),
        ("bad.png", b"bad", 400),
        ("bad.CR2", b"not raw", 400),
        ("disguised.cr2", image_bytes(), 400),
    ],
)
def test_failed_import_is_clear_and_clean(tmp_path, name, data, status):
    client = make_client(tmp_path)
    response = upload(client, data, name)
    assert response.status_code == status
    assert response.json()["detail"]
    assert str(tmp_path) not in response.text
    assert client.get("/api/images").json() == []
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize(
    ("method", "suffix", "body"),
    [
        ("post", "/preview", {}),
        ("put", "/adjustments", {}),
        ("post", "/export", {"adjustments": {}, "format": "png"}),
        ("delete", "", None),
    ],
)
@pytest.mark.parametrize(
    ("image_id", "status"),
    [
        ("not-an-id", 422),
        ("00000000-0000-4000-8000-000000000000", 404),
    ],
)
def test_missing_or_malformed_id(tmp_path, method, suffix, body, image_id, status):
    response = make_client(tmp_path).request(method, "/api/images/" + image_id + suffix, json=body)
    assert response.status_code == status
    assert str(tmp_path) not in response.text


def test_import_honors_exif_orientation(tmp_path):
    client = make_client(tmp_path)
    exif = Image.Exif()
    exif[274] = 6
    response = upload(client, image_bytes(format="JPEG", exif=exif), name="rotated.jpg")
    assert response.status_code == 201
    assert (response.json()["width"], response.json()["height"]) == (8, 12)


def test_converts_embedded_lab_profile_to_srgb(tmp_path):
    import numpy as np
    from PIL import ImageCms

    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("LAB", colorTemp=9000))
    image = Image.new("LAB", (2, 2), (128, 160, 160))
    stream = BytesIO()
    image.save(stream, "TIFF", icc_profile=profile.tobytes())
    expected = ImageCms.profileToProfile(
        image, profile, ImageCms.createProfile("sRGB"), outputMode="RGB"
    )
    client = make_client(tmp_path)
    response = upload(client, stream.getvalue(), "lab.tiff")
    assert response.status_code == 201
    output = client.post(
        f"/api/images/{response.json()['id']}/export",
        json={
            "adjustments": {},
            "format": "png",
        },
    )
    assert np.array_equal(np.asarray(Image.open(BytesIO(output.content))), np.asarray(expected))


def test_rejects_malformed_icc(tmp_path):
    client = make_client(tmp_path)
    response = upload(client, image_bytes(icc_profile=b"broken-profile"))
    assert response.status_code == 400
    assert "ICC" in response.json()["detail"]
    assert client.get("/api/images").json() == []


def test_health(tmp_path):
    response = make_client(tmp_path).get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "raw_supported": True, "version": "0.1.0"}
