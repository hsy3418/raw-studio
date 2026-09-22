from io import BytesIO

import numpy as np
import pytest
import rawpy
from fastapi import HTTPException
from PIL import Image, ImageCms
from raw_studio.browsing_previews import render_browsing_preview


def colored_image():
    pixels = np.zeros((40, 60, 3), dtype=np.uint8)
    pixels[:20, :30] = [255, 0, 0]
    pixels[:20, 30:] = [0, 255, 0]
    pixels[20:, :30] = [0, 0, 255]
    pixels[20:, 30:] = [240, 240, 240]
    return Image.fromarray(pixels)


TRANSFORMS = [
    None,
    Image.Transpose.FLIP_LEFT_RIGHT,
    Image.Transpose.ROTATE_180,
    Image.Transpose.FLIP_TOP_BOTTOM,
    Image.Transpose.TRANSPOSE,
    Image.Transpose.ROTATE_270,
    Image.Transpose.TRANSVERSE,
    Image.Transpose.ROTATE_90,
]


@pytest.mark.parametrize("format", ["JPEG", "PNG", "TIFF"])
@pytest.mark.parametrize("orientation", range(1, 9))
def test_rendered_preview_all_exif_orientation_transforms(tmp_path, orientation, format):
    source = tmp_path / ("photo." + format.lower())
    image = colored_image()
    exif = Image.Exif()
    exif[274] = orientation
    image.save(source, format, exif=exif, quality=100, subsampling=0)
    output = Image.open(BytesIO(render_browsing_preview(source, source.name)))
    expected = image if orientation == 1 else image.transpose(TRANSFORMS[orientation - 1])
    assert output.size == expected.size
    np.testing.assert_allclose(
        np.asarray(output)[5::30, 5::30], np.asarray(expected)[5::30, 5::30], atol=6
    )
    assert output.getexif().get(274, 1) == 1


@pytest.mark.parametrize("raw_source", [False, True])
def test_jpeg_is_decoded_only_in_worker_and_preserves_icc(tmp_path, monkeypatch, raw_source):
    from PIL import JpegImagePlugin

    source = tmp_path / ("photo.cr2" if raw_source else "photo.jpg")
    if raw_source:
        fake_raw(monkeypatch)
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    Image.new("RGB", (1600, 1000), (80, 120, 200)).save(source, "JPEG", icc_profile=profile)
    original_load = JpegImagePlugin.JpegImageFile.load
    decoded_sizes = []

    def load(image, *args, **kwargs):
        decoded_sizes.append(image.size)
        return original_load(image, *args, **kwargs)

    monkeypatch.setattr(JpegImagePlugin.JpegImageFile, "load", load)
    content = render_browsing_preview(source, source.name)
    assert decoded_sizes == [], "service process must not load even a drafted JPEG"
    result = Image.open(BytesIO(content))
    assert result.info.get("icc_profile")
    assert result.size == (320, 200)
    np.testing.assert_allclose(np.asarray(result)[100, 100], [80, 120, 200], atol=3)


@pytest.mark.parametrize(
    "case,status",
    [
        ("missing", 422),
        ("corrupt", 422),
        ("huge-raw", 413),
        ("zero-raw", 422),
        ("huge-jpeg", 413),
        ("bytes", 413),
        ("bad-icc", 422),
        ("bitmap", 422),
        ("bad-bitmap", 422),
    ],
)
def test_preview_failure_is_bounded_and_never_full_decodes(
    tmp_path, monkeypatch, worker_limits, case, status,
):

    source = tmp_path / "photo.cr2"
    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG", **({"icc_profile": b"broken"} if case == "bad-icc" else {}))
    data = jpeg.getvalue()
    if case == "missing":
        data = b"RAW without a thumbnail"
    elif case == "corrupt":
        data = b"not a jpeg"
    elif case in {"huge-raw", "zero-raw", "huge-jpeg"}:
        # Real hostile embedded SOF dimensions, not mocked LibRaw metadata.
        sof = data.index(b"\xff\xc0")
        data = data[:sof + 7] + (0 if case == "zero-raw" else 65535).to_bytes(2, "big") + data[sof + 9:]
    elif case == "bytes":
        worker_limits(jpeg=100)
    elif case in {"bitmap", "bad-bitmap"}:
        bitmap = BytesIO()
        colored_image().save(bitmap, "TIFF")
        data = bitmap.getvalue() if case == "bitmap" else np.zeros((3, 2), dtype="f4").tobytes()
    source.write_bytes(data)
    fake_raw(monkeypatch)
    with pytest.raises(HTTPException) as failure:
        render_browsing_preview(source, source.name)
    assert failure.value.status_code == status
    if status == 422:
        assert "add photo" in failure.value.detail.lower()


@pytest.mark.parametrize("orientation", range(1, 9))
def test_raw_source_metadata_orientation_fallback(tmp_path, monkeypatch, orientation):
    # A TIFF container under a RAW extension supplies real EXIF orientation;
    # JPEG bytes are embedded directly; all native parent parsing is forbidden.
    source = tmp_path / "photo.cr2"
    exif = Image.Exif()
    exif[274] = orientation
    colored_image().save(source, "TIFF", exif=exif)
    stream = BytesIO()
    colored_image().save(stream, "JPEG", quality=100, subsampling=0)
    source.write_bytes(source.read_bytes() + stream.getvalue())
    fake_raw(monkeypatch, flip=0)
    result = Image.open(BytesIO(render_browsing_preview(source, source.name)))
    expected = colored_image()
    if orientation != 1:
        expected = expected.transpose(TRANSFORMS[orientation - 1])
    assert result.size == expected.size
    np.testing.assert_allclose(
        np.asarray(result)[5::30, 5::30], np.asarray(expected)[5::30, 5::30], atol=6
    )


@pytest.mark.parametrize("orientation", range(1, 9))
def test_embedded_exif_wins_over_source_and_libraw(tmp_path, monkeypatch, orientation):
    source = tmp_path / "photo.cr2"
    outer = Image.Exif()
    outer[274] = 3
    colored_image().save(source, "TIFF", exif=outer)
    embedded = Image.Exif()
    embedded[274] = orientation
    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG", exif=embedded, quality=100, subsampling=0)
    source.write_bytes(source.read_bytes() + jpeg.getvalue())
    fake_raw(monkeypatch, flip=5)
    result = Image.open(BytesIO(render_browsing_preview(source, source.name)))
    expected = colored_image()
    if orientation != 1:
        expected = expected.transpose(TRANSFORMS[orientation - 1])
    assert result.size == expected.size
    np.testing.assert_allclose(
        np.asarray(result)[5::30, 5::30], np.asarray(expected)[5::30, 5::30], atol=6
    )
    assert result.getexif().get(274, 1) == 1


@pytest.mark.parametrize("progressive", [False, True])
def test_embedded_segment_payload_is_not_marker_framing(tmp_path, monkeypatch, progressive):
    from raw_studio.browsing_previews import MAX_EMBEDDED_BYTES, check_preview_size
    from raw_studio.embedded_jpeg import embedded_jpeg

    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG", progressive=progressive)
    # An APP payload can contain fake SOI/EOI/oversized SOF bytes, not frames.
    payload = b"\xff\xd8\xff\xd9\xff\xc0\x00\x11\x08\xff\xff\xff\xff"
    data = jpeg.getvalue()
    data = data[:2] + b"\xff\xef" + (len(payload) + 2).to_bytes(2, "big") + payload + data[2:]
    source = tmp_path / "photo.cr2"
    source.write_bytes(b"header" + data + b"tail")
    assert embedded_jpeg(source, MAX_EMBEDDED_BYTES, check_preview_size) == data
    fake_raw(monkeypatch)
    assert Image.open(BytesIO(render_browsing_preview(source, source.name))).size == (60, 40)


@pytest.mark.parametrize("oversized", [False, True])
def test_source_read_has_exact_bound_before_allocation(tmp_path, monkeypatch, oversized):
    from raw_studio import embedded_jpeg
    from raw_studio.browsing_previews import MAX_EMBEDDED_BYTES, check_preview_size

    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG")
    data = jpeg.getvalue()
    source = tmp_path / "photo.cr2"
    source.write_bytes(data)
    monkeypatch.setattr(embedded_jpeg, "MAX_SOURCE_BYTES", len(data) - int(oversized))
    reads = []

    class HeldSource:
        def open(self, mode):
            assert mode == "rb"
            reader = source.open(mode)
            original = reader.read

            def read(size=-1):
                assert 0 <= size <= embedded_jpeg.MAX_SOURCE_BYTES
                reads.append(size)
                return original(size)

            reader.read = read
            return reader

    if oversized:
        with pytest.raises(HTTPException) as failure:
            embedded_jpeg.embedded_jpeg(HeldSource(), MAX_EMBEDDED_BYTES, check_preview_size)
        assert failure.value.status_code == 413
        assert reads == []
    else:
        assert embedded_jpeg.embedded_jpeg(HeldSource(), len(data), check_preview_size) == data
        assert reads == [len(data)]


def test_embedded_icc_byte_limit_precedes_pixel_load(tmp_path, monkeypatch, worker_limits):
    from PIL import JpegImagePlugin

    source = tmp_path / "photo.cr2"
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    colored_image().save(source, "JPEG", icc_profile=profile)
    fake_raw(monkeypatch)
    worker_limits(icc=len(profile) - 1)
    monkeypatch.setattr(
        JpegImagePlugin.JpegImageFile, "load", lambda *a, **k: pytest.fail("ICC before load")
    )
    with pytest.raises(HTTPException) as failure:
        render_browsing_preview(source, source.name)
    assert failure.value.status_code == 413


def test_real_missing_worker_dependency_is_actionable_503(tmp_path, monkeypatch):
    import shutil
    from pathlib import Path

    from raw_studio import preview_process

    # Copy the real entry/modules, deliberately without node_modules. Import
    # resolution must fail in the child, not in a mocked Python collector.
    original = Path(__file__).resolve().parents[2] / "frontend/preview-worker"
    worker = tmp_path / "missing-dependency" / "preview-worker"
    worker.mkdir(parents=True)
    for module in original.glob("*.mjs"):
        shutil.copyfile(module, worker / module.name)
    source = tmp_path / "photo.png"
    colored_image().save(source, "PNG")
    monkeypatch.setattr(preview_process, "WORKER_PATH", worker / "decoder.mjs")
    monkeypatch.setattr(Image, "open", lambda *a, **k: pytest.fail("unsafe fallback"))
    fake_raw(monkeypatch)
    with pytest.raises(HTTPException) as failure:
        render_browsing_preview(source, source.name)
    assert failure.value.status_code == 503
    assert "npm --prefix frontend ci" in failure.value.detail


def fake_raw(monkeypatch, **unused):
    # Historical fixture name retained for imports; now forbids ALL native RAW
    # parsing, including metadata-only open. Only the child may parse images.
    monkeypatch.setattr(rawpy, "RawPy", lambda: pytest.fail("parent native RAW decoder"))

@pytest.mark.parametrize(
    "damage", ["late-marker", "missing-sos", "duplicate-sof", "short-sof", "truncated"]
)
def test_malformed_embedded_jpeg_rejected_before_pillow(tmp_path, monkeypatch, damage):
    source = tmp_path / "photo.cr2"
    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG")
    data = jpeg.getvalue()
    sof = data.index(b"\xff\xc0")
    sos = data.index(b"\xff\xda")
    if damage == "late-marker":
        data = data[:sos] + b"\xff\xe0\x00\x01\xff\xd9"
    elif damage == "missing-sos":
        data = data[:sos] + b"\xff\xd9"
    elif damage == "duplicate-sof":
        data = data[:sos] + data[sof : sof + 19] + data[sos:]
    elif damage == "short-sof":
        data = data[: sof + 2] + b"\x00\x02" + data[sof + 4 :]
    else:
        data = data[:-2]
    source.write_bytes(data)
    fake_raw(monkeypatch)
    monkeypatch.setattr(Image, "open", lambda *a, **k: pytest.fail("malformed JPEG opened"))
    with pytest.raises(HTTPException) as failure:
        render_browsing_preview(source, source.name)
    assert failure.value.status_code == 422


@pytest.mark.parametrize("kind", ["segments", "fill", "across-candidates"])
def test_embedded_marker_work_cap_precedes_pillow(tmp_path, monkeypatch, worker_limits, kind):

    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG")
    data = jpeg.getvalue()
    if kind == "segments":
        data = data[:2] + b"\xff\xfe\x00\x02" * 20 + data[2:]
    elif kind == "fill":
        data = data[:2] + b"\xff" * 20 + data[2:]
    else:
        data = (b"\xff\xd8" + b"\xff\xfe\x00\x02" * 8 + b"bad") * 3 + data
    source = tmp_path / "photo.cr2"
    source.write_bytes(data)
    worker_limits(markers=20)
    fake_raw(monkeypatch)
    monkeypatch.setattr(Image, "open", lambda *a, **k: pytest.fail("marker cap bypassed"))
    with pytest.raises(HTTPException) as failure:
        render_browsing_preview(source, source.name)
    assert failure.value.status_code == 413


def test_embedded_entropy_work_cap_precedes_pillow(tmp_path, monkeypatch, worker_limits):

    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG")
    source = tmp_path / "photo.cr2"
    source.write_bytes(jpeg.getvalue())
    worker_limits(scan=1)
    fake_raw(monkeypatch)
    monkeypatch.setattr(Image, "open", lambda *a, **k: pytest.fail("entropy cap bypassed"))
    with pytest.raises(HTTPException) as failure:
        render_browsing_preview(source, source.name)
    assert failure.value.status_code == 413


def test_embedded_header_byte_work_cap_precedes_pillow(tmp_path, monkeypatch, worker_limits):

    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG")
    source = tmp_path / "photo.cr2"
    source.write_bytes(jpeg.getvalue())
    worker_limits(headers=100)
    fake_raw(monkeypatch)
    monkeypatch.setattr(Image, "open", lambda *a, **k: pytest.fail("header cap bypassed"))
    with pytest.raises(HTTPException) as failure:
        render_browsing_preview(source, source.name)
    assert failure.value.status_code == 413


def test_embedded_candidate_work_cap_fails_closed(tmp_path, monkeypatch, worker_limits):

    source = tmp_path / "photo.cr2"
    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG")
    source.write_bytes(b"\xff\xd8bad" * 3 + jpeg.getvalue())
    worker_limits(candidates=3)
    fake_raw(monkeypatch)
    monkeypatch.setattr(Image, "open", lambda *a, **k: pytest.fail("candidate cap bypassed"))
    with pytest.raises(HTTPException) as failure:
        render_browsing_preview(source, source.name)
    assert failure.value.status_code == 413


def test_raw_source_byte_limit_precedes_read_or_native_open(tmp_path, monkeypatch):
    from raw_studio import preview_process

    source = tmp_path / "photo.cr2"
    source.write_bytes(b"x" * 101)
    monkeypatch.setattr(preview_process, "MAX_SOURCE_BYTES", 100)
    monkeypatch.setattr(rawpy, "RawPy", lambda: pytest.fail("native open before source bound"))
    with pytest.raises(HTTPException) as failure:
        render_browsing_preview(source, source.name)
    assert failure.value.status_code == 413


def test_embedded_byte_limit_precedes_pillow_open(tmp_path, monkeypatch, worker_limits):

    source = tmp_path / "photo.cr2"
    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG")
    source.write_bytes(jpeg.getvalue())
    fake_raw(monkeypatch)
    worker_limits(jpeg=len(jpeg.getvalue()) - 1)
    monkeypatch.setattr(Image, "open", lambda *a, **k: pytest.fail("decode before byte bound"))
    with pytest.raises(HTTPException) as failure:
        render_browsing_preview(source, source.name)
    assert failure.value.status_code == 413


def test_embedded_sof_limit_precedes_pillow_open(tmp_path, monkeypatch, worker_limits):

    source = tmp_path / "photo.cr2"
    jpeg = BytesIO()
    Image.new("RGB", (20, 20)).save(jpeg, "JPEG")
    source.write_bytes(jpeg.getvalue())
    fake_raw(monkeypatch, sizes=(10, 10))
    worker_limits(dimension=10)

    def forbidden(*args, **kwargs):
        pytest.fail("Pillow must not even open an oversized embedded image")

    monkeypatch.setattr(Image, "open", forbidden)
    with pytest.raises(HTTPException) as failure:
        render_browsing_preview(source, source.name)
    assert failure.value.status_code == 413


def test_raw_reads_embedded_jpeg_without_native_thumbnail_allocation(tmp_path, monkeypatch):
    source = tmp_path / "photo.cr2"
    jpeg = BytesIO()
    colored_image().save(jpeg, "JPEG")
    source.write_bytes(b"raw header" + jpeg.getvalue() + b"raw sensor data")
    fake_raw(monkeypatch)
    content = render_browsing_preview(source, source.name)
    assert Image.open(BytesIO(content)).size == (60, 40)


def test_missing_raw_orientation_uses_identity_without_native_fallback(tmp_path, monkeypatch):
    image = colored_image()
    jpeg = BytesIO()
    image.save(jpeg, "JPEG", quality=100, subsampling=0)
    fake_raw(monkeypatch)
    source = tmp_path / "photo.cr2"
    source.write_bytes(b"raw metadata unavailable" + jpeg.getvalue())
    result = Image.open(BytesIO(render_browsing_preview(source, source.name)))
    expected = image
    assert result.size == expected.size
    np.testing.assert_allclose(
        np.asarray(result)[5::30, 5::30], np.asarray(expected)[5::30, 5::30], atol=6
    )
