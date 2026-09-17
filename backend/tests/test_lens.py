"""Pinned native lens corrections: synthetic numerical and contract regressions."""

import pytest
from pydantic import ValidationError
from raw_studio.models import Adjustments, WhiteBalanceRequest
from test_api import make_client, upload


def lens_image(
    *,
    lens="EF24-105mm f/4L IS USM",
    orientation=1,
    focal=35,
    aperture=4,
    camera="Canon EOS 5D Mark III",
    size=(120, 80),
):
    from io import BytesIO

    import numpy as np
    from PIL import Image

    y, x = np.indices(size[::-1])
    pixels = np.stack([40 + (x * 7) % 160, 40 + (y * 7) % 160, 40 + (x + y) % 160], -1)
    image = Image.fromarray(pixels.astype(np.uint8))
    exif = Image.Exif()
    exif[271], exif[272], exif[274] = "Canon", camera, orientation
    exif[34665] = {42036: lens, 37386: focal, 33437: aperture}
    stream = BytesIO()
    image.save(stream, "PNG", exif=exif)
    return stream.getvalue()


def test_import_reads_capture_and_exposes_pinned_independent_profiles(tmp_path):
    client = make_client(tmp_path)
    original = lens_image()
    record = upload(client, original).json()
    response = client.get(f"/api/images/{record['id']}/lens-profiles")
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {
        "status",
        "reason",
        "camera",
        "lens",
        "focal_length",
        "aperture",
        "matched_profile",
        "profiles",
    }
    assert body["status"] == "ready"
    assert body["camera"] == "Canon EOS 5D Mark III"
    assert body["lens"] == "EF24-105mm f/4L IS USM"
    assert body["focal_length"] == 35
    assert body["aperture"] == 4
    profile = next(p for p in body["profiles"] if p["id"] == body["matched_profile"])
    assert set(profile) == {"id", "label", "distortion", "vignetting", "tca"}
    assert all(profile[k] for k in ("distortion", "vignetting", "tca"))
    assert len({p["id"] for p in body["profiles"]}) == len(body["profiles"])
    assert client.get(f"/api/images/{record['id']}/lens-profiles").json() == body
    assert record["adjustments"]["lens"]["profile"] is None
    assert (tmp_path / record["id"] / "original").read_bytes() == original


@pytest.mark.parametrize("route", ["adjustments", "preview", "export", "detail", "white-balance"])
def test_invalid_enabled_profile_fails_every_entry_point(tmp_path, route):
    client = make_client(tmp_path)
    record = upload(client, lens_image()).json()
    lens = {"profile": "missing-version", "distortion": True}
    edits = {"lens": lens}
    payload = edits
    if route == "export":
        payload = {"adjustments": edits, "format": "png"}
    elif route == "detail":
        payload = {"adjustments": edits, "x": 0, "y": 0, "width": 10, "height": 10}
    elif route == "white-balance":
        payload = {"lens": lens, "frame": {}, "x": 0.5, "y": 0.5}
    response = getattr(client, "put" if route == "adjustments" else "post")(
        f"/api/images/{record['id']}/{route}", json=payload
    )
    assert response.status_code == 422, response.text
    assert "profile" in response.json()["detail"].lower()
    assert client.get("/api/images").json()[0]["adjustments"]["lens"]["profile"] is None


def test_before_detail_ignores_unavailable_enabled_lens_edits(tmp_path):
    import base64
    from io import BytesIO

    import numpy as np
    from PIL import Image

    client = make_client(tmp_path)
    record = upload(client, lens_image()).json()
    url = f"/api/images/{record['id']}"
    exported = client.post(url + "/export", json={"adjustments": {}, "format": "png"})
    assert exported.status_code == 200, exported.text
    original = np.asarray(Image.open(BytesIO(exported.content)))
    response = client.post(
        url + "/detail",
        json={
            "adjustments": {
                "lens": {"profile": "missing-version", "distortion": True,
                         "vignetting": True, "tca": True},
                "exposure": 1,
                "frame": {"rotation": 90},
            },
            "before": True,
            "x": 5, "y": 7, "width": 64, "height": 48,
        },
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["representation"] == "before"
    assert (payload["output_width"], payload["output_height"]) == (120, 80)
    region = np.asarray(Image.open(BytesIO(base64.b64decode(payload["image"].split(",")[1]))))
    np.testing.assert_array_equal(region, original[7:55, 5:69])


@pytest.mark.parametrize("operation", ["distortion", "tca", "vignetting"])
def test_each_operation_changes_export_and_shared_derivatives(tmp_path, operation):
    import base64
    from io import BytesIO

    import numpy as np
    from PIL import Image

    client = make_client(tmp_path)
    record = upload(client, lens_image(size=(340, 230))).json()
    url = f"/api/images/{record['id']}"
    profile = client.get(url + "/lens-profiles").json()["matched_profile"]
    edits = {
        "lens": {"profile": profile, operation: True},
        "frame": {
            "rotation": 90,
            "flip_horizontal": True,
            "straighten": 4,
            "crop": {"x": 0.05, "y": 0.1, "width": 0.8, "height": 0.8},
        },
    }

    def exported(settings):
        response = client.post(url + "/export", json={"adjustments": settings, "format": "png"})
        assert response.status_code == 200
        return np.asarray(Image.open(BytesIO(response.content)))

    pixels = exported(edits)
    baseline = exported({"frame": edits["frame"]})
    assert not np.array_equal(pixels, baseline)
    for x, width in [(2, 60), (62, 33)]:
        response = client.post(
            url + "/detail",
            json={"adjustments": edits, "x": x, "y": 3, "width": width, "height": 51},
        )
        assert response.status_code == 200, response.text
        region = np.asarray(
            Image.open(BytesIO(base64.b64decode(response.json()["image"].split(",")[1])))
        )
        np.testing.assert_array_equal(region, pixels[3:54, x : x + width])
    preview = client.post(url + "/preview", json=edits).json()
    plain = client.post(url + "/preview", json={"frame": edits["frame"]}).json()
    assert preview["image"] != plain["image"]
    previous = client.get(url + "/thumbnail").content
    assert client.put(url + "/adjustments", json=edits).status_code == 200
    assert client.get(url + "/thumbnail").content != previous


@pytest.mark.parametrize(
    "size,crop,focal,aperture",
    [
        ((121, 81), 1, 35, 4),
        ((120, 80), 1, 24, 8),
        ((161, 81), 1, 70, 5.6),
        ((101, 151), 1.6, 50, 4),
    ],
)
def test_bounded_pa_gains_match_native_engine(size, crop, focal, aperture):
    from types import SimpleNamespace

    import lensfunpy as lf
    import numpy as np
    from raw_studio.lens import database
    from raw_studio.lens_sampler import LensSampler

    db = database()
    camera = db.find_cameras("Canon", "Canon EOS 5D Mark III")[0]
    profile = next(p for p in db.find_lenses(camera) if p.model == "Canon EF 24-105mm f/4L IS USM")
    width, height = size
    source = np.ones((height, width, 3), dtype=np.float32)
    context = (
        SimpleNamespace(crop_factor=crop),
        profile,
        {"focal_length": focal, "aperture": aperture},
    )
    sampler = LensSampler(source, Adjustments(lens={"vignetting": True}).lens, context)
    modifier = lf.Modifier(profile, crop, width, height)
    modifier.initialize(
        focal, aperture, 1000, scale=1, pixel_format=np.float32, flags=lf.ModifyFlags.VIGNETTING
    )
    native = source.copy()
    assert modifier.apply_color_modification(native)
    y, x = np.indices((height, width))
    np.testing.assert_allclose(sampler.gains(x, y), native[..., 0], rtol=3e-5, atol=3e-5)


def test_white_balance_samples_current_corrected_linear_frame(tmp_path):
    from io import BytesIO

    import numpy as np
    from PIL import Image
    from raw_studio.imaging import correction_renderer, decode
    from raw_studio.lens import validate_lens

    image = Image.open(BytesIO(lens_image(size=(340, 230))))
    y, x = np.indices((230, 340))
    pixels = np.stack([80 + x / 10, 90 + y / 20, 85 + x / 15], axis=-1).astype(np.uint8)
    stream = BytesIO()
    Image.fromarray(pixels).save(stream, "PNG", exif=image.getexif())
    client = make_client(tmp_path)
    record = upload(client, stream.getvalue()).json()
    url = f"/api/images/{record['id']}"
    profile = client.get(url + "/lens-profiles").json()["matched_profile"]
    settings = Adjustments(
        lens={"profile": profile, "distortion": True, "tca": True, "vignetting": True},
        frame={"rotation": 270},
    )
    response = client.post(
        url + "/white-balance",
        json={
            "lens": settings.lens.model_dump(),
            "frame": settings.frame.model_dump(),
            "x": 0.1,
            "y": 0.2,
        },
    )
    assert response.status_code == 200, response.text
    folder = tmp_path / record["id"]
    linear = decode(folder / "original")
    renderer = correction_renderer(
        linear, settings, lens_context=validate_lens(folder, record, settings.lens)
    )
    samples = next(renderer.region_tiles(19, 64, 9, 9))[2]
    np.testing.assert_allclose(
        response.json()["sample_rgb"], samples.mean((0, 1), dtype=np.float64)
    )
    plain = client.post(
        url + "/white-balance", json={"frame": settings.frame.model_dump(), "x": 0.1, "y": 0.2}
    ).json()
    assert plain["sample_rgb"] != response.json()["sample_rgb"]


def test_missing_engine_is_recoverable_and_warm_thumbnail_revalidates(tmp_path, monkeypatch):
    from raw_studio import lens

    client = make_client(tmp_path)
    record = upload(client, lens_image()).json()
    url = f"/api/images/{record['id']}"
    profile = client.get(url + "/lens-profiles").json()["matched_profile"]
    assert (
        client.put(
            url + "/adjustments", json={"lens": {"profile": profile, "distortion": True}}
        ).status_code
        == 200
    )
    assert client.get(url + "/thumbnail").status_code == 200

    def missing():
        raise ImportError("native engine unavailable")

    monkeypatch.setattr(lens, "database", missing)
    assert client.get(url + "/lens-profiles").json()["status"] == "unsupported"
    assert client.get(url + "/thumbnail").status_code == 422
    assert client.put(url + "/adjustments", json={}).status_code == 200
    assert client.get(url + "/thumbnail").status_code == 200


def test_missing_wrapper_reports_unsupported_without_breaking_legacy(tmp_path, monkeypatch):
    import sys

    client = make_client(tmp_path)
    record = upload(client, lens_image()).json()
    url = f"/api/images/{record['id']}"
    monkeypatch.setitem(sys.modules, "lensfunpy", None)
    response = client.get(url + "/lens-profiles")
    assert response.status_code == 200
    assert response.json()["status"] == "unsupported"
    assert "unavailable" in response.json()["reason"]
    assert client.post(url + "/preview", json={}).status_code == 200


def test_legacy_lens_defaults_and_strict_public_schema():
    defaults = {"profile": None, "distortion": False, "vignetting": False, "tca": False}
    assert Adjustments().model_dump().get("lens") == defaults
    assert WhiteBalanceRequest(frame={}, x=0.5, y=0.5).model_dump()["lens"] == defaults
    for field in ("distortion", "vignetting", "tca"):
        for invalid in (1, 0, "true", None):
            with pytest.raises(ValidationError):
                Adjustments(lens={field: invalid})
    with pytest.raises(ValidationError):
        Adjustments(lens={"profile": 123})
    with pytest.raises(ValidationError):
        Adjustments(lens={"coefficient": 0.1})
