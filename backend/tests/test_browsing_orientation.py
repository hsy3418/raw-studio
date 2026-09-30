"""Preallocation and work bounds for untrusted browsing metadata."""

import json
import os
import struct
import subprocess
from pathlib import Path

import pytest
from fastapi import HTTPException
from raw_studio import browsing_previews
from raw_studio.browsing_previews import source_orientation
from raw_studio.sources import MAX_SOURCE_BYTES, DescriptorSource


class GuardedSource(DescriptorSource):
    def __init__(self, fd, *, max_read=MAX_SOURCE_BYTES, check_seeks=True):
        super().__init__(fd)
        self.max_read = max_read
        self.check_seeks = check_seeks
        self.admitted_size = os.fstat(fd).st_size
        self.reads = []
        self.seeks = []

    def open(self, mode="rb"):
        stream = super().open(mode)
        read, seek = stream.read, stream.seek

        def guarded_read(size=-1):
            self.reads.append(size)
            assert 0 <= size <= self.max_read, f"unbounded source read({size})"
            return read(size)

        def guarded_seek(offset, whence=0):
            self.seeks.append((offset, whence))
            if self.check_seeks:
                assert whence == 0 and 0 <= offset <= self.admitted_size
            return seek(offset, whence)

        stream.read, stream.seek = guarded_read, guarded_seek
        return stream


def test_actual_cr2_unrelated_model_count_cannot_allocate_before_orientation(tmp_path, monkeypatch):
    fixture = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    if not fixture.exists():
        pytest.skip("supplied CR2 not installed")
    data = bytearray(fixture.read_bytes())
    assert struct.unpack_from("<HHI", data, 16 + 2 + 12 * 5) == (272, 2, 22)
    struct.pack_into("<I", data, 16 + 2 + 12 * 5 + 4, 0xFFFFFFFF)
    # Preserve a non-identity orientation even when unrelated metadata is hostile.
    assert struct.unpack_from("<H", data, 16 + 2 + 12 * 7)[0] == 274
    struct.pack_into("<H", data, 16 + 2 + 12 * 7 + 8, 7)
    path = tmp_path / "hostile.cr2"
    path.write_bytes(data)
    with path.open("rb") as held:
        source = GuardedSource(held.fileno())
        assert source_orientation(source, 1) == 7
        assert max(source.reads) <= 12
        assert sum(source.reads) <= 8 + 2 + 256 * 12

    # The same hostile actual CR2 renders in the capped worker. No native RAW
    # metadata open or rich EXIF parser is permitted in the service process.
    from io import BytesIO

    import rawpy
    from PIL import Image
    from raw_studio.browsing_previews import render_browsing_preview

    monkeypatch.setattr(rawpy, "RawPy", lambda: pytest.fail("parent RAW parsing forbidden"))
    with path.open("rb") as held:
        source = GuardedSource(held.fileno())
        content = render_browsing_preview(source, path.name)
        assert source.reads == [], "only the child reads decoder input"
    assert Image.open(BytesIO(content)).size == (213, 320)


def test_orientation_rejects_oversized_source_before_read(tmp_path):
    path = tmp_path / "large.cr2"
    with path.open("wb") as stream:
        stream.truncate(MAX_SOURCE_BYTES + 1)
    with path.open("rb") as held:
        source = GuardedSource(held.fileno())
        with pytest.raises(HTTPException) as failure:
            source_orientation(source, 6)
        assert failure.value.status_code == 413
        assert source.reads == []


def test_orientation_io_error_is_not_metadata_fallback(tmp_path, monkeypatch):
    import errno

    path = tmp_path / "photo.cr2"
    path.write_bytes(b"II*\x00\x08\x00\x00\x00")
    with path.open("rb") as held:
        source = GuardedSource(held.fileno())

        def failed_open(mode):
            raise OSError(errno.EIO, "source read failed")

        monkeypatch.setattr(source, "open", failed_open)
        with pytest.raises(HTTPException) as failure:
            source_orientation(source, 6)
        assert failure.value.status_code == 503


def tiff(entries, *, endian="<", offset=8, next_ifd=0):
    marker = b"II" if endian == "<" else b"MM"
    return (
        marker + struct.pack(endian + "HI", 42, offset)
        + struct.pack(endian + "H", len(entries))
        + b"".join(struct.pack(endian + "HHI4s", *entry) for entry in entries)
        + struct.pack(endian + "I", next_ifd)
    )


def orientation_entry(value, endian="<", *, type_=3, count=1):
    return (274, type_, count, struct.pack(endian + "H", value) + b"\x00\x00")


@pytest.mark.parametrize("endian", ["<", ">"])
@pytest.mark.parametrize("orientation", range(1, 9))
def test_only_inline_orientation_is_read(tmp_path, endian, orientation):
    # All unrelated field types and pointer tags have hostile counts/offsets.
    unrelated = [(512 + i, i, 0xFFFFFFFF, b"\xff" * 4) for i in range(1, 19)]
    unrelated += [(tag, 4, 0xFFFFFFFF, b"\xff" * 4) for tag in (330, 34665, 34853, 37500)]
    path = tmp_path / "photo.cr2"
    path.write_bytes(tiff([*unrelated, orientation_entry(orientation, endian)], endian=endian))
    with path.open("rb") as held:
        source = GuardedSource(held.fileno(), max_read=12)
        assert source_orientation(source, 3) == orientation
        assert source.reads == [8, 2] + [12] * (len(unrelated) + 1)
        assert source.seeks == [(8, 0)]


@pytest.mark.parametrize("endian", ["<", ">"])
@pytest.mark.parametrize("type_,count,value", [
    (1, 1, 6), (4, 1, 6), (3, 0, 6), (3, 2, 6), (3, 0xFFFFFFFF, 6),
    (3, 1, 0), (3, 1, 9), (3, 1, 65535),
])
def test_malformed_orientation_uses_fallback(tmp_path, endian, type_, count, value):
    path = tmp_path / "photo.cr2"
    path.write_bytes(tiff([orientation_entry(value, endian, type_=type_, count=count)], endian=endian))
    with path.open("rb") as held:
        assert source_orientation(GuardedSource(held.fileno(), max_read=12), 8) == 8


@pytest.mark.parametrize("offset", [0, 1, 7, 25, MAX_SOURCE_BYTES - 1, MAX_SOURCE_BYTES, 0xFFFFFFFF])
def test_invalid_ifd_offset_is_rejected_before_seek(tmp_path, offset):
    path = tmp_path / "photo.cr2"
    path.write_bytes(tiff([orientation_entry(6)], offset=offset))
    with path.open("rb") as held:
        source = GuardedSource(held.fileno(), max_read=12)
        assert source_orientation(source, 8) == 8
        assert source.seeks == []
        assert source.reads == [8]


@pytest.mark.parametrize("length", range(22))
def test_truncated_header_count_or_entry_uses_fallback(tmp_path, length):
    path = tmp_path / "photo.cr2"
    path.write_bytes(tiff([orientation_entry(6)])[:length])
    with path.open("rb") as held:
        assert source_orientation(GuardedSource(held.fileno(), max_read=12), 8) == 8


@pytest.mark.parametrize("header", [
    b"MM\x00+\x00\x08\x00\x00", b"II+\x00\x08\x00\x00\x00",
    b"FUJIFILMCCD-RAW", b"II\x00*\x08\x00\x00\x00", b"abcdefgh",
])
def test_unsupported_header_uses_fallback_without_seek(tmp_path, header):
    path = tmp_path / "photo.raw"
    path.write_bytes(header + tiff([orientation_entry(6)]))
    with path.open("rb") as held:
        source = GuardedSource(held.fileno(), max_read=12)
        assert source_orientation(source, 8) == 8
        assert source.reads == [8]
        assert source.seeks == []


@pytest.mark.parametrize("count", [0, 256, 257, 65535])
def test_ifd_entry_count_has_fixed_total_work_bound(tmp_path, count):
    path = tmp_path / "photo.cr2"
    entries = [(272, 2, 0xFFFFFFFF, b"\xff" * 4)] * max(0, count - 1)
    if count:
        entries.append(orientation_entry(6))
    path.write_bytes(tiff(entries))
    with path.open("rb") as held:
        source = GuardedSource(held.fileno(), max_read=12)
        assert source_orientation(source, 8) == (6 if count == 256 else 8)
        assert source.reads == [8, 2] + ([12] * count if count <= 256 else [])
        assert sum(source.reads) <= 3082


@pytest.mark.parametrize("next_ifd", [8, 26, 0xFFFFFFFF])
def test_no_arbitrary_or_cyclic_ifd_chain_is_followed(tmp_path, next_ifd):
    path = tmp_path / "photo.cr2"
    first = tiff([(34665, 4, 1, struct.pack("<I", 8))], next_ifd=next_ifd)
    path.write_bytes(first + tiff([orientation_entry(6)])[8:])
    with path.open("rb") as held:
        source = GuardedSource(held.fileno(), max_read=12)
        assert source_orientation(source, 8) == 8
        assert source.reads == [8, 2, 12]
        assert source.seeks == [(8, 0)]


@pytest.mark.parametrize("read_number", [1, 2, 3])
def test_short_reads_do_not_become_partial_orientation(tmp_path, monkeypatch, read_number):
    path = tmp_path / "photo.cr2"
    path.write_bytes(tiff([orientation_entry(6)]))
    with path.open("rb") as held:
        source = GuardedSource(held.fileno(), max_read=12)
        original = source.open

        def short_open(mode):
            stream = original(mode)
            read = stream.read

            def short_read(size):
                data = read(size)
                return data[:-1] if len(source.reads) == read_number else data

            stream.read = short_read
            return stream

        monkeypatch.setattr(source, "open", short_open)
        assert source_orientation(source, 8) == 8


@pytest.mark.parametrize("change,status", [("grow", 413), ("shrink", 409), ("edit", 409)])
@pytest.mark.parametrize("supported", [True, False])
def test_source_rechecked_even_on_metadata_fallback(
    tmp_path, monkeypatch, capsys, change, status, supported,
):
    identities = []
    if change == "edit":
        original_identity = browsing_previews.stat_identity

        def record_identity(info):
            identity = original_identity(info)
            identities.append(identity)
            return identity

        # Observe the real pre/post fstat results only when the fence compares
        # them, AFTER the writer closes. Do not delay the initial write/read race.
        monkeypatch.setattr(browsing_previews, "stat_identity", record_identity)

    path = tmp_path / "photo.cr2"
    path.write_bytes(tiff([orientation_entry(6)]) if supported else b"abcdefgh")
    with path.open("rb") as held:
        source = GuardedSource(held.fileno(), max_read=12)
        original = source.open

        def changing_open(mode):
            stream = original(mode)
            read = stream.read

            def changing_read(size):
                data = read(size)
                if len(source.reads) == 1:
                    with path.open("r+b") as writer:
                        if change == "grow":
                            writer.truncate(MAX_SOURCE_BYTES + 1)
                        elif change == "shrink":
                            writer.truncate(0)
                        else:
                            writer.write(b"XX")
                return data

            stream.read = changing_read
            return stream

        monkeypatch.setattr(source, "open", changing_open)
        try:
            with pytest.raises(HTTPException) as failure:
                source_orientation(source, 8)
            assert failure.value.status_code == status
        finally:
            if change == "edit":
                # Temporary CodeBuild evidence, visible on both pass and failure
                # without changing pytest/CI gates. All I/O is after the fence.
                filesystem = {"status": "not-linux"}
                if os.uname().sysname == "Linux":
                    try:
                        result = subprocess.run(
                            ["stat", "-f", "-c", "%T", str(tmp_path)],
                            capture_output=True, text=True, timeout=5, check=False,
                        )
                        filesystem = {
                            "returncode": result.returncode,
                            "type": result.stdout.strip()[:128],
                        }
                    except (OSError, subprocess.TimeoutExpired) as exc:
                        filesystem = {"error": type(exc).__name__}
                with capsys.disabled():
                    print("ORIENTATION_TIMESTAMP_DIAGNOSTIC " + json.dumps({
                        "supported": supported,
                        "kernel_release": os.uname().release,
                        "tmp_path": str(tmp_path),
                        "filesystem": filesystem,
                        "identity_fields": ["dev", "ino", "size", "mtime_ns", "ctime_ns"],
                        "fence_identities": identities,
                        "final_bytes_hex": path.read_bytes().hex(),
                        "read_sizes": source.reads,
                        "seeks": source.seeks,
                    }, sort_keys=True), flush=True)
