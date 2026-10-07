"""Payload bytes, not filesystem timestamp resolution, decide cache integrity."""

import hashlib
import json
import os

import numpy as np
import pytest
import raw_studio.source_cache as module
import test_comparison_cache

photos = test_comparison_cache.photos  # Reuse the real PNG decode and owned cache fixture.


def collide_payload_stats(monkeypatch, payload, old):
    """Model equal production stat observations, NOT a measured FS collision."""
    real_stat, real_fstat = os.stat, os.fstat

    def collide(info):
        return old if (info.st_ino, info.st_dev) == (old.st_ino, old.st_dev) else info

    monkeypatch.setattr(os, "stat", lambda *a, **kw: collide(real_stat(*a, **kw)))
    monkeypatch.setattr(os, "fstat", lambda *a, **kw: collide(real_fstat(*a, **kw)))
    assert module.source_identity(payload) == [
        old.st_size, old.st_mtime_ns, old.st_ino, old.st_dev, old.st_ctime_ns,
    ]


@pytest.mark.parametrize("victim,active", [("a", False), ("b", False), ("b", True)])
def test_same_stat_corruption_redecodes_only_victim(photos, monkeypatch, victim, active):
    cache, paths, expected, calls = photos
    originals = {name: hashlib.sha256(path.read_bytes()).hexdigest() for name, path in paths.items()}
    for name in "ab":
        cache.load(name, paths[name], False)
    previous = cache.mapping._mmap
    slot = 0 if victim == "a" else 1
    payload = cache.directory / module.SLOTS[slot][0]
    old = payload.stat()
    before = hashlib.sha256(payload.read_bytes()).hexdigest()
    np.save(payload, np.zeros_like(expected[victim]), allow_pickle=False)
    os.utime(payload, ns=(old.st_atime_ns, old.st_mtime_ns))
    assert payload.stat().st_size == old.st_size
    assert payload.stat().st_mtime_ns == old.st_mtime_ns
    assert hashlib.sha256(payload.read_bytes()).hexdigest() != before
    if not active:
        cache.discard()
    collide_payload_stats(monkeypatch, payload, old)
    calls.clear()
    for name in (victim, "b" if victim == "a" else "a", victim):
        np.testing.assert_array_equal(cache.load(name, paths[name], False), expected[name])
    assert previous.closed
    assert calls == [paths[victim]]
    assert {name: hashlib.sha256(path.read_bytes()).hexdigest() for name, path in paths.items()} == originals


@pytest.mark.parametrize("boundary", ["save", "rename"])
def test_publication_never_certifies_damaged_written_payload(photos, monkeypatch, boundary):
    cache, paths, expected, calls = photos
    real_save, real_replace = np.save, os.replace

    def damage(path):
        real_save(path, np.zeros_like(expected["a"]), allow_pickle=False)

    def save(stream, linear, **kwargs):
        real_save(stream, linear, **kwargs)
        stream.flush()
        if boundary == "save":
            damage(cache.directory / module.SOURCE_TEMP)

    def replace(source, target):
        real_replace(source, target)
        if boundary == "rename" and target.suffix == ".npy":
            damage(target)

    with monkeypatch.context() as patch:
        patch.setattr(np, "save", save)
        patch.setattr(os, "replace", replace)
        result = cache.load("a", paths["a"], False)
        np.testing.assert_array_equal(result, expected["a"])
        assert cache.mapping is None
        assert cache.key is None
        assert cache.payload_identity is None
    assert not (cache.directory / module.SOURCE_TEMP).exists()
    assert not (cache.directory / module.DESCRIPTOR_TEMP).exists()
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])
    assert calls == [paths["a"], paths["a"]]


@pytest.mark.parametrize("field,value", [
    ("sha256", None), ("sha256", ""), ("sha256", "0" * 63),
    ("sha256", "G" * 64), ("sha256", "A" * 64), ("sha256", [0] * 64),
    ("payload_stat", None), ("payload_stat", [1]),
    ("payload_stat", [True] * 5), ("stat", [1]), ("stat", [False] * 5),
    ("shape", [90, 120, 4]), ("shape", [0, 120, 3]),
    ("shape", [True, 120, 3]), ("shape", [10**100, 120, 3]),
    ("bytes", True), ("bytes", -1), ("bytes", 10**100),
    ("image_id", "x" * 129), ("version", "inspection-source-v1"),
])
@pytest.mark.parametrize("active", [False, True])
def test_invalid_descriptor_rejected_before_payload_read(photos, monkeypatch, field, value, active):
    cache, paths, expected, calls = photos
    cache.load("a", paths["a"], False)
    if not active:
        cache.discard()
    descriptor = cache.directory / module.DESCRIPTOR
    entry = json.loads(descriptor.read_text())
    if value is None:
        entry.pop(field)
    else:
        entry[field] = value
    descriptor.write_text(json.dumps(entry))
    assert cache._read_descriptor(0) is None
    calls.clear()
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])
    assert calls == [paths["a"]]


@pytest.mark.parametrize("active", [False, True])
@pytest.mark.parametrize("mutation", ["replace", "rewrite"])
def test_payload_change_during_validation_is_rejected(photos, monkeypatch, active, mutation):
    cache, paths, expected, calls = photos
    cache.load("a", paths["a"], False)
    previous = cache.mapping._mmap
    if not active:
        cache.discard()
    payload = cache.directory / module.SOURCE
    real_digest = module.payload_digest
    damaged = []

    def changing_digest(stream, size):
        digest = real_digest(stream, size)
        if not damaged:
            damaged.append(True)
            if mutation == "replace":
                replacement = cache.directory / "replacement.npy"
                np.save(replacement, np.zeros_like(expected["a"]), allow_pickle=False)
                os.replace(replacement, payload)
            else:
                # An extent change makes the post-fstat mismatch deterministic,
                # without timing assumptions or truncating a live mapping.
                with payload.open("ab") as writer:
                    writer.write(b"damage")
        return digest

    monkeypatch.setattr(module, "payload_digest", changing_digest)
    calls.clear()
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])
    assert damaged == [True]
    assert previous.closed
    assert calls == [paths["a"]]


def test_publication_checks_posthash_identity_before_descriptor(photos, monkeypatch):
    cache, paths, expected, _calls = photos
    real_digest = module.payload_digest
    observed = []

    def mutate_after_hash(stream, size):
        result = real_digest(stream, size)
        if not observed:
            observed.append(True)
            with (cache.directory / module.SOURCE).open("ab") as writer:
                writer.write(b"damage")
        return result

    monkeypatch.setattr(module, "payload_digest", mutate_after_hash)
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])
    assert observed == [True]
    assert cache.mapping is None
    assert cache.key is None
    assert cache.payload_stream is None
    assert not (cache.directory / module.DESCRIPTOR).exists()
    assert not (cache.directory / module.DESCRIPTOR_TEMP).exists()
    assert not (cache.directory / module.SOURCE_TEMP).exists()


def test_oversized_npy_header_rejected_before_header_allocation(photos, monkeypatch):
    cache, paths, _expected, _calls = photos
    cache.load("a", paths["a"], False)
    cache.discard()
    payload = cache.directory / module.SOURCE
    with payload.open("r+b") as writer:
        writer.seek(8)
        writer.write((65535).to_bytes(2, "little"))
    entry = json.loads((cache.directory / module.DESCRIPTOR).read_text())
    entry["payload_stat"] = module.source_identity(payload)
    entry["sha256"] = hashlib.sha256(payload.read_bytes()).hexdigest()
    real_open, real_digest = cache._open_payload, module.payload_digest
    reading_header = []

    class Guard:
        def __init__(self, stream):
            self.stream = stream

        def __getattr__(self, name):
            return getattr(self.stream, name)

        def read(self, size=-1):
            if reading_header:
                assert 0 <= size <= 4096, "bound the NPY header BEFORE reading it"
            return self.stream.read(size)

    def digest(stream, size):
        value = real_digest(stream, size)
        reading_header.append(True)
        return value

    monkeypatch.setattr(cache, "_open_payload", lambda slot: Guard(real_open(slot)))
    monkeypatch.setattr(module, "payload_digest", digest)
    assert cache._load_published(0, entry) is None
    assert reading_header
    assert cache.mapping is None
    assert cache.payload_stream is None


@pytest.mark.parametrize("phase", ["publication", "first_map", "cold_reuse", "active_reuse"])
@pytest.mark.parametrize("failure", ["read_error", "digest_mismatch"])
def test_digest_failure_returns_clean_uncached_pixels(photos, monkeypatch, phase, failure):
    cache, paths, expected, _calls = photos
    previous = None
    if phase.endswith("reuse"):
        previous = cache.load("a", paths["a"], False)._mmap
        if phase == "cold_reuse":
            cache.discard()
    real_digest = module.payload_digest
    attempts = []

    def failed_digest(stream, size):
        attempts.append(stream.fileno())
        if phase == "first_map" and len(attempts) == 1:
            return real_digest(stream, size)
        if failure == "read_error":
            raise OSError("injected payload digest read failure")
        return "0" * 64

    with monkeypatch.context() as patch:
        patch.setattr(module, "payload_digest", failed_digest)
        result = cache.load("a", paths["a"], False)
        np.testing.assert_array_equal(result, expected["a"])
        assert not isinstance(result, np.memmap)
        assert cache.mapping is None
        assert cache.payload_stream is None
        assert cache.key is None
        assert cache.payload_identity is None
        assert cache.slot is None
        if previous is not None:
            assert previous.closed
        assert not (cache.directory / module.SOURCE_TEMP).exists()
        assert not (cache.directory / module.DESCRIPTOR_TEMP).exists()
    assert attempts
    for fd in attempts:
        with pytest.raises(OSError):
            os.fstat(fd)
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])


def test_digest_mismatch_rejected_before_any_mapping(photos, monkeypatch):
    cache, paths, _expected, _calls = photos
    cache.load("a", paths["a"], False)
    entry = dict(cache.key, sha256="0" * 64)
    cache.discard()

    def forbidden(*args, **kwargs):
        pytest.fail("digest mismatch must reject before mmap")

    monkeypatch.setattr(np, "memmap", forbidden)
    assert cache._load_published(0, entry) is None
    assert cache.payload_stream is None


def test_mapping_uses_the_hashed_descriptor_not_reopened_path(photos, monkeypatch):
    cache, paths, expected, _calls = photos
    cache.load("a", paths["a"], False)
    entry = cache.key.copy()
    cache.discard()
    real_memmap = np.memmap
    mapped = []

    def replace_before_map(stream, **kwargs):
        assert hasattr(stream, "fileno"), "mapping must use the held descriptor"
        assert os.fstat(stream.fileno()).st_ino == entry["payload_stat"][2]
        replacement = cache.directory / "replacement.npy"
        np.save(replacement, np.zeros_like(expected["a"]), allow_pickle=False)
        os.replace(replacement, cache.directory / module.SOURCE)
        result = real_memmap(stream, **kwargs)
        np.testing.assert_array_equal(result, expected["a"])
        mapped.append(result._mmap)
        return result

    monkeypatch.setattr(np, "memmap", replace_before_map)
    assert cache._load_published(0, entry) is None  # Post-map pathname check rejects.
    assert len(mapped) == 1 and mapped[0].closed
    assert cache.payload_stream is None


def test_warm_hashes_only_requested_photo_and_reuses_active_mapping(photos, monkeypatch):
    cache, paths, expected, calls = photos
    inodes = {}
    for name in "ab":
        cache.load(name, paths[name], False)
        inodes[name] = cache.payload_identity[2]
    real_digest = module.payload_digest
    seen = []

    def observed(stream, size):
        seen.append(os.fstat(stream.fileno()).st_ino)
        return real_digest(stream, size)

    monkeypatch.setattr(module, "payload_digest", observed)
    calls.clear()
    for name in "abba":
        previous = cache.mapping
        previous_fd = cache.payload_stream.fileno()
        previous_name = cache.key["image_id"]
        start = len(seen)
        result = cache.load(name, paths[name], False)
        np.testing.assert_array_equal(result, expected[name])
        assert seen[start:] == [inodes[name]]
        if name == previous_name:
            assert result is previous
            assert cache.payload_stream.fileno() == previous_fd
        else:
            assert previous._mmap.closed
    assert calls == []


@pytest.mark.parametrize("layout", ["C", "F", "strided"])
def test_intended_digest_matches_npy_in_bounded_chunks(monkeypatch, layout):
    from io import BytesIO

    linear = np.arange(600 * 500 * 3, dtype=np.float32).reshape(600, 500, 3)
    if layout == "F":
        linear = np.asfortranarray(linear)
    elif layout == "strided":
        linear = linear[::-1, ::2, :]
    header = BytesIO()
    np.lib.format.write_array_header_1_0(header, np.lib.format.header_data_from_array_1_0(linear))
    serialized = BytesIO()
    np.save(serialized, linear, allow_pickle=False)
    real_sha = hashlib.sha256
    want = real_sha(serialized.getbuffer()).hexdigest()
    updates = []

    class GuardedHash:
        def __init__(self, data=b""):
            self.digest = real_sha(data)

        def update(self, data):
            assert len(data) <= module.HASH_CHUNK_BYTES
            updates.append(len(data))
            self.digest.update(data)

        def hexdigest(self):
            return self.digest.hexdigest()

    monkeypatch.setattr(module.hashlib, "sha256", GuardedHash)
    assert module.array_digest(linear, header) == want
    assert sum(updates) == linear.nbytes
    reads = []

    class GuardedReader(BytesIO):
        def read(self, size=-1):
            assert 0 < size <= module.HASH_CHUNK_BYTES
            reads.append(size)
            return super().read(size)

    assert module.payload_digest(GuardedReader(serialized.getvalue()), serialized.tell()) == want
    assert max(reads) <= module.HASH_CHUNK_BYTES


@pytest.mark.parametrize("damage", ["short", "extra"])
def test_digest_requires_exact_extent(damage):
    from io import BytesIO

    with pytest.raises(OSError):
        module.payload_digest(BytesIO(b"1234"), 5 if damage == "short" else 3)


@pytest.mark.parametrize("kind", ["symlink", "fifo"])
def test_nonregular_payload_is_not_read_or_mapped(photos, kind):
    cache, paths, expected, calls = photos
    cache.load("a", paths["a"], False)
    cache.discard()
    payload = cache.directory / module.SOURCE
    payload.unlink()
    if kind == "symlink":
        payload.symlink_to(paths["a"])
    else:
        os.mkfifo(payload)
    calls.clear()
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])
    assert calls == [paths["a"]]


def test_active_reuse_hashes_fresh_bytes_in_header_read_buffer(photos, monkeypatch):
    cache, paths, expected, calls = photos
    cache.load("a", paths["a"], False)
    payload = cache.directory / module.SOURCE
    old = payload.stat()
    with payload.open("r+b") as stream:
        # The first pixel lies in BufferedReader's header read-ahead window.
        stream.seek(cache.mapping.offset)
        stream.write(np.array([0.125, 0.25, 0.5], dtype=np.float32).tobytes())
    os.utime(payload, ns=(old.st_atime_ns, old.st_mtime_ns))
    collide_payload_stats(monkeypatch, payload, old)
    calls.clear()
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])
    assert calls == [paths["a"]]
