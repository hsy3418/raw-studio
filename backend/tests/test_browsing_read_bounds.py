"""Untrusted image parsing belongs only to the isolated, bounded worker."""

import errno
from io import BytesIO

import pytest
from fastapi import HTTPException
from PIL import Image
from raw_studio import browsing_previews as previews
from test_browsing_orientation import GuardedSource, orientation_entry, tiff
from test_browsing_previews import setup_photo
from test_browsing_render import fake_raw


@pytest.mark.parametrize("format", ["JPEG", "PNG", "TIFF", "WEBP"])
def test_real_raster_formats_produce_bounded_jpeg(tmp_path, format):
    path = tmp_path / ("photo." + format.lower())
    Image.new("RGB", (640, 400), (80, 120, 200)).save(path, format)
    content = previews.render_browsing_preview(path, path.name)
    output = Image.open(BytesIO(content))
    assert output.format == "JPEG" and output.size == (320, 200)
    assert len(content) <= 256 * 1024
    assert output.getexif().get(274, 1) == 1
    assert all(abs(a - b) <= 4 for a, b in zip(output.getpixel((160, 100)), (80, 120, 200)))


def test_overlapping_tiff_metadata_never_expands_in_service_process(tmp_path, monkeypatch):
    import struct
    import tracemalloc

    # Many declared ASCII values alias one payload. This is finite input, but
    # eager rich-metadata parsing can copy the same large value for every tag.
    count = 140
    payload_size = 1024 * 1024
    payload_offset = 8 + 2 + 12 * count + 4
    pixels_offset = payload_offset + payload_size
    entries = [
        (256, 4, 1, struct.pack("<I", 30)),
        (257, 4, 1, struct.pack("<I", 20)),
        (258, 3, 1, struct.pack("<I", 8)),
        (259, 3, 1, struct.pack("<I", 1)),
        (262, 3, 1, struct.pack("<I", 1)),
        (273, 4, 1, struct.pack("<I", pixels_offset)),
        (277, 3, 1, struct.pack("<I", 1)),
        (278, 4, 1, struct.pack("<I", 20)),
        (279, 4, 1, struct.pack("<I", 600)),
        orientation_entry(6),
    ]
    entries += [(40000 + i, 2, payload_size, struct.pack("<I", payload_offset))
                for i in range(count - len(entries))]
    path = tmp_path / "overlapping.tiff"
    path.write_bytes(tiff(entries) + b'A' * (payload_size - 1) + b'\x00' + b'\x80' * 600)
    monkeypatch.setattr(Image, "open", lambda *a, **k: pytest.fail("parent metadata allocation"))
    tracemalloc.start()
    try:
        try:
            content = previews.render_browsing_preview(path, path.name)
        except HTTPException as failure:
            assert failure.status_code in {413, 422}
        else:
            assert content.startswith(b"\xff\xd8") and len(content) <= 256 * 1024
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 4 * 1024 * 1024


@pytest.mark.parametrize("format", ["JPEG", "PNG", "TIFF", "WEBP"])
def test_raster_never_reaches_parent_pillow(tmp_path, monkeypatch, format):
    path = tmp_path / ("photo." + format.lower())
    Image.new("RGB", (30, 20), "red").save(path, format)
    original_open = Image.open
    with path.open("rb") as held:
        source = GuardedSource(held.fileno())

        def image_open(stream, *args, **kwargs):
            pytest.fail("Pillow must never parse browsing input/output in the service")

        monkeypatch.setattr(Image, "open", image_open)
        content = previews.render_browsing_preview(source, path.name)
        assert source.reads == []
    assert original_open(BytesIO(content)).size == (30, 20)


def test_webp_decoder_cannot_request_unbounded_file_read(tmp_path):
    Image.init()
    path = tmp_path / "photo.webp"
    Image.new("RGB", (30, 20), "red").save(path, "WEBP")
    with path.open("rb") as held:
        source = GuardedSource(held.fileno(), check_seeks=False)
        content = previews.render_browsing_preview(source, path.name)
    assert Image.open(BytesIO(content)).size == (30, 20)


@pytest.mark.parametrize("when", ["before", "during"])
def test_raster_size_limit_checked_before_publication(tmp_path, monkeypatch, when):
    from raw_studio import preview_process

    path = tmp_path / "photo.png"
    Image.new("RGB", (30, 20), "red").save(path)
    size = path.stat().st_size
    monkeypatch.setattr(preview_process, "MAX_SOURCE_BYTES", size)
    if when == "before":
        with path.open("ab") as writer:
            writer.write(b"x")
    else:
        collect = preview_process._collect
        def grow(*args):
            output = collect(*args)
            with path.open("ab") as writer:
                writer.write(b"x")
            return output
        monkeypatch.setattr(preview_process, "_collect", grow)
    monkeypatch.setattr(Image, "open", lambda *a, **k: pytest.fail("parent image parsing"))
    with path.open("rb") as held, pytest.raises(HTTPException) as failure:
        source = GuardedSource(held.fileno())
        previews.render_browsing_preview(source, path.name)
    assert failure.value.status_code == 413
    assert source.reads == []


@pytest.mark.parametrize("error,status", [(errno.EIO, 503), (errno.ENODEV, 409)])
def test_orientation_read_failure_never_returns_cached_offline(tmp_path, monkeypatch, error, status):
    jpeg = BytesIO()
    Image.new("RGB", (30, 20)).save(jpeg, "JPEG")
    data = tiff([orientation_entry(6)]) + jpeg.getvalue()
    fake_raw(monkeypatch)
    client, root, _, url = setup_photo(tmp_path, "photo.cr2", data)
    first = client.get(url + "/thumbnail", params={"path": "photo.cr2"})
    assert first.status_code == 200
    (root / "photo.cr2").write_bytes(data + b"new generation")
    from raw_studio import sources
    original = sources.fingerprint_fd
    hashes = []

    def failed_posthash(fd):
        hashes.append(1)
        if len(hashes) == 2:
            raise OSError(error, "source disconnected during child work")
        return original(fd)

    monkeypatch.setattr(sources, "fingerprint_fd", failed_posthash)
    response = client.get(url + "/thumbnail", params={"path": "photo.cr2"})
    assert response.status_code == status
    assert response.headers.get("x-source-status") != "offline"
    assert not client.app.state.browsing_cache.entries
    assert len(hashes) == 2


@pytest.mark.parametrize("endian", ["<", ">"])
@pytest.mark.parametrize("type_", [1, 2, 3, 4, 5, 7, 9, 10, 11, 12])
def test_hostile_embedded_exif_reads_only_bounded_memory(tmp_path, monkeypatch, endian, type_):
    import struct
    import tracemalloc

    from PIL import ImageFile

    # Rich EXIF fields (all TIFF types, hostile multi-GiB counts) must never
    # reach Pillow/the parent allocator. The real child handles them under cap.
    hostile = (272, type_, 0xFFFFFFFF, struct.pack(endian + "I", 38))
    exif = b"Exif\x00\x00" + tiff([orientation_entry(6, endian), hostile], endian=endian)
    jpeg = BytesIO()
    Image.new("RGB", (30, 20)).save(jpeg, "JPEG", exif=exif)
    path = tmp_path / "photo.cr2"
    path.write_bytes(tiff([orientation_entry(3)]) + jpeg.getvalue())
    fake_raw(monkeypatch)
    # Both guards cover the entire production call, but not the independent
    # test-only output decode (JPEG APP parsing itself uses _safe_read).
    with monkeypatch.context() as guard:
        guard.setattr(ImageFile, "_safe_read", lambda *a, **k: pytest.fail("parent EXIF read"))
        guard.setattr(Image, "open", lambda *a, **k: pytest.fail("parent decode"))
        with path.open("rb") as held:
            source = GuardedSource(held.fileno())
            tracemalloc.start()
            try:
                content = previews.render_browsing_preview(source, path.name)
                _, peak = tracemalloc.get_traced_memory()
            finally:
                tracemalloc.stop()
            assert source.reads == []
    assert peak < 4 * 1024 * 1024
    assert Image.open(BytesIO(content)).size == (20, 30)


@pytest.mark.parametrize("invalid", [0, 9, 65535])
@pytest.mark.parametrize("source_value", [None, 6])
def test_invalid_embedded_orientation_retains_source_or_identity_fallback(
    tmp_path, monkeypatch, invalid, source_value,
):
    import numpy as np
    from test_browsing_render import TRANSFORMS, colored_image

    jpeg = BytesIO()
    exif = Image.Exif()
    exif[274] = invalid
    colored_image().save(jpeg, "JPEG", exif=exif, quality=100, subsampling=0)
    path = tmp_path / "photo.cr2"
    entries = [] if source_value is None else [orientation_entry(source_value)]
    path.write_bytes(tiff(entries) + jpeg.getvalue())
    fake_raw(monkeypatch, flip=5)
    content = previews.render_browsing_preview(path, path.name)
    result = Image.open(BytesIO(content))
    expected = colored_image()
    if source_value is not None:
        expected = expected.transpose(TRANSFORMS[source_value - 1])
    assert result.size == expected.size
    np.testing.assert_allclose(
        np.asarray(result)[5::30, 5::30], np.asarray(expected)[5::30, 5::30], atol=6,
    )
