"""Measured alternating-photo cache: bounded disk LRU, one live mapping."""

import numpy as np
import pytest
import raw_studio.source_cache as module
from test_detail_api import pattern_bytes


@pytest.fixture
def photos(tmp_path, monkeypatch):
    paths = {}
    for name, pattern in zip("abc", ("star", "halo", "checker")):
        path = tmp_path / f"{name}.png"
        path.write_bytes(pattern_bytes(pattern, (120, 90)))
        paths[name] = path
    decode = module.decode
    expected = {name: decode(path, False) for name, path in paths.items()}
    calls = []

    def counted(path, is_raw):
        calls.append(path)
        return decode(path, is_raw)

    monkeypatch.setattr(module, "decode", counted)
    cache = module.SourceCache(tmp_path)
    yield cache, paths, expected, calls
    cache.discard(remove=True)


def test_alternating_pair_decodes_twice_then_zero_warm(photos):
    cache, paths, expected, calls = photos
    previous = None
    for name in "ab":
        pixels = cache.load(name, paths[name], False)
        if previous is not None:
            assert previous.closed
        np.testing.assert_array_equal(pixels, expected[name])
        assert not pixels.flags.writeable
        previous = pixels._mmap
    assert len(calls) == 2
    calls.clear()
    for name in "ababab":
        pixels = cache.load(name, paths[name], False)
        assert previous.closed
        np.testing.assert_array_equal(pixels, expected[name])
        previous = pixels._mmap
    assert len(calls) == 0, "alternating warm pair must not decode either original"


def test_third_photo_evicts_least_recently_used_not_first_slot(photos):
    cache, paths, expected, calls = photos
    for name in "abacac":
        pixels = cache.load(name, paths[name], False)
        np.testing.assert_array_equal(pixels, expected[name])
    assert calls == [paths[name] for name in "abc"]
    cache.load("b", paths["b"], False)
    assert calls == [paths[name] for name in "abcb"]
    assert sorted(p.name for p in cache.directory.iterdir()) == [
        "cache-2.json", "cache.json", "source-2.npy", "source.npy",
    ]


def test_failed_directory_sync_does_not_lose_slot_accounting(photos, monkeypatch):
    cache, paths, expected, calls = photos

    def fail_sync(*args):
        raise OSError("failed after descriptor publication")

    with monkeypatch.context() as patch:
        patch.setattr(module, "sync_directory", fail_sync)
        for name in "ab":
            np.testing.assert_array_equal(cache.load(name, paths[name], False), expected[name])
    np.testing.assert_array_equal(cache.load("c", paths["c"], False), expected["c"])
    assert calls == [paths[name] for name in "abc"]


def test_descriptor_reads_are_bounded_before_json_allocation(photos, monkeypatch):
    from pathlib import Path

    cache, paths, expected, _calls = photos
    cache.load("a", paths["a"], False)
    cache.discard()
    descriptor = cache.directory / "cache.json"
    descriptor.write_text(" " * 8192)
    real_open = Path.open
    reads = []

    class GuardedReader:
        def __enter__(self):
            self.stream = real_open(descriptor, "r", encoding="utf-8")
            return self

        def __exit__(self, *args):
            self.stream.close()

        def read(self, size=-1):
            assert 0 < size <= 4097, "descriptor must be bounded before allocation"
            reads.append(size)
            return self.stream.read(size)

    def guarded_open(path, mode="r", *args, **kwargs):
        if path == descriptor and mode == "r":
            return GuardedReader()
        return real_open(path, mode, *args, **kwargs)

    monkeypatch.setattr(Path, "open", guarded_open)
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])
    assert reads


@pytest.mark.parametrize("obstacle", ["directory_symlink", "undeletable_staging_symlink",
                                     "missing_storage"])
def test_cache_failure_never_writes_outside_cache(photos, monkeypatch, tmp_path, obstacle):
    from pathlib import Path

    cache, paths, expected, _calls = photos
    originals = {name: path.read_bytes() for name, path in paths.items()}
    outside = tmp_path / "outside"
    outside.mkdir()
    if obstacle == "directory_symlink":
        cache.directory.symlink_to(outside, target_is_directory=True)
    elif obstacle == "undeletable_staging_symlink":
        cache.directory.mkdir()
        staging = cache.directory / module.SOURCE_TEMP
        staging.symlink_to(paths["a"])
        real_unlink = Path.unlink

        def deny_staging(path, *args, **kwargs):
            if path == staging:
                raise PermissionError("cannot remove staging")
            return real_unlink(path, *args, **kwargs)

        monkeypatch.setattr(Path, "unlink", deny_staging)
    else:
        cache = module.SourceCache(tmp_path / "missing-storage")
    try:
        np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])
        assert not list(outside.iterdir()), "cache must not follow a directory symlink"
        assert not (tmp_path / "missing-storage").exists()
        assert {name: path.read_bytes() for name, path in paths.items()} == originals
    finally:
        cache.discard(remove=True)
        if obstacle == "directory_symlink":
            cache.directory.unlink()


def test_source_retry_releases_rejected_decode_before_allocating_again(photos, monkeypatch):
    import weakref

    cache, paths, expected, _calls = photos
    real_decode = module.decode
    references = []

    def changing_decode(path, is_raw):
        assert all(ref() is None for ref in references), "old full decode must be released"
        linear = real_decode(path, is_raw)
        references.append(weakref.ref(linear))
        if len(references) == 1:
            path.write_bytes(paths["b"].read_bytes())
        return linear

    monkeypatch.setattr(module, "decode", changing_decode)
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["b"])
    assert len(references) == 2


@pytest.mark.parametrize("fits_pair", [False, True])
@pytest.mark.parametrize("failure", [None, "save", "payload_rename", "descriptor_rename", "sync"])
def test_per_file_and_aggregate_budget_during_publication(photos, monkeypatch, fits_pair, failure):
    cache, paths, expected, calls = photos
    originals = {name: path.read_bytes() for name, path in paths.items()}
    cache.load("a", paths["a"], False)
    size = (cache.directory / "source.npy").stat().st_size
    budget = size * (2 if fits_pair else 1)
    monkeypatch.setattr(module, "MAX_PAYLOAD_BYTES", budget)
    previous = cache.mapping._mmap
    real_save, real_replace, real_sync = module.np.save, module.os.replace, module.sync_directory
    observations = []

    def observe():
        sizes = [path.stat().st_size for path in cache.directory.glob("*.npy")]
        assert all(size <= budget for size in sizes)
        assert sum(sizes) <= budget
        observations.append(sum(sizes))
        assert previous.closed
        assert cache.mapping is None

    def save(stream, linear, **kwargs):
        observe()
        real_save(stream, linear, **kwargs)
        stream.flush()
        observe()  # Still inside np.save, before cache code can evict/rename.
        if failure == "save":
            raise OSError("save failed after writing payload")

    def replace(source, target):
        observe()
        if ((failure == "payload_rename" and str(target).endswith(".npy"))
                or (failure == "descriptor_rename" and str(target).endswith(".json"))):
            raise OSError("publication failed")
        return real_replace(source, target)

    def sync(directory):
        observe()
        if failure == "sync":
            raise OSError("sync failed")
        return real_sync(directory)

    with monkeypatch.context() as patch:
        patch.setattr(module.np, "save", save)
        patch.setattr(module.os, "replace", replace)
        patch.setattr(module, "sync_directory", sync)
        np.testing.assert_array_equal(cache.load("b", paths["b"], False), expected["b"])
    assert observations
    assert not (cache.directory / module.SOURCE_TEMP).exists()
    assert not (cache.directory / module.DESCRIPTOR_TEMP).exists()
    assert sum(p.stat().st_size for p in cache.directory.glob("*.npy")) <= budget
    calls.clear()
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])
    assert len(calls) == (0 if fits_pair else 1)
    np.testing.assert_array_equal(cache.load("b", paths["b"], False), expected["b"])
    assert {name: path.read_bytes() for name, path in paths.items()} == originals
    assert all(p.stat().st_size <= 4096 for p in cache.directory.glob("*.json"))


@pytest.mark.parametrize("victim", ["a", "b"])
@pytest.mark.parametrize("damage", ["truncate", "same_size_rewrite", "missing_descriptor", "bad_json"])
def test_alternating_pair_rejects_corrupt_slot_before_mapping(photos, victim, damage):
    import os

    cache, paths, expected, calls = photos
    for name in "ab":
        cache.load(name, paths[name], False)
    slot = 0 if victim == "a" else 1
    source, descriptor = (cache.directory / name for name in module.SLOTS[slot])
    if damage == "truncate":
        # Covers closed A and currently mapped B; load must close B before access.
        with source.open("r+b") as stream:
            stream.truncate(64)
    elif damage == "same_size_rewrite":
        old = source.stat()
        np.save(source, np.zeros_like(expected[victim]), allow_pickle=False)
        os.utime(source, ns=(old.st_atime_ns, old.st_mtime_ns))
        assert source.stat().st_size == old.st_size
    elif damage == "missing_descriptor":
        descriptor.unlink()
    else:
        descriptor.write_text("{not json")
    # Reopening forces descriptor validation even when the payload is unchanged.
    cache.discard()
    calls.clear()
    for name in (victim, "b" if victim == "a" else "a", victim):
        np.testing.assert_array_equal(cache.load(name, paths[name], False), expected[name])
    assert calls == [paths[victim]]


@pytest.mark.parametrize("victim", ["a", "b"])
def test_pair_source_change_preserving_mtime_redecodes_only_changed_source(photos, victim):
    import os

    cache, paths, expected, calls = photos
    for name in "ab":
        cache.load(name, paths[name], False)
    old = paths[victim].stat()
    paths[victim].write_bytes(paths["c"].read_bytes())
    os.utime(paths[victim], ns=(old.st_atime_ns, old.st_mtime_ns))
    calls.clear()
    for name in "abab":
        want = expected["c"] if name == victim else expected[name]
        np.testing.assert_array_equal(cache.load(name, paths[name], False), want)
    assert calls == [paths[victim]]


@pytest.mark.parametrize("reset", ["close", "remove", "restart"])
def test_both_entries_close_reopen_or_clear_together(photos, reset):
    cache, paths, expected, calls = photos
    for name in "ab":
        cache.load(name, paths[name], False)
    previous = cache.mapping._mmap
    cache.discard(remove=reset == "remove")
    assert previous.closed
    assert cache.mapping is None
    if reset == "restart":
        cache = module.SourceCache(cache.storage)
    if reset != "close":
        assert not cache.directory.exists()
    calls.clear()
    try:
        for name in "aba":
            np.testing.assert_array_equal(cache.load(name, paths[name], False), expected[name])
        assert len(calls) == (0 if reset == "close" else 2)
    finally:
        cache.discard(remove=True)


def test_switch_closes_mapping_before_decode_and_before_reopen(photos, monkeypatch):
    cache, paths, expected, calls = photos
    previous = cache.load("a", paths["a"], False)._mmap
    real_decode, real_load = module.decode, module.np.load

    def decode(*args):
        assert previous.closed
        assert cache.mapping is None
        return real_decode(*args)

    def load(*args, **kwargs):
        assert previous.closed
        assert cache.mapping is None
        return real_load(*args, **kwargs)

    monkeypatch.setattr(module, "decode", decode)
    monkeypatch.setattr(module.np, "load", load)
    previous = cache.load("b", paths["b"], False)._mmap
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])
    assert calls == [paths[name] for name in "ab"]


def test_failed_removal_cannot_break_next_eviction_accounting(photos, monkeypatch):
    cache, paths, expected, _calls = photos
    for name in "ab":
        cache.load(name, paths[name], False)
    with monkeypatch.context() as patch:
        patch.setattr(module.shutil, "rmtree", lambda *args, **kwargs: None)
        cache.discard(remove=True)
    np.testing.assert_array_equal(cache.load("c", paths["c"], False), expected["c"])


def test_third_photo_evicts_before_staging_with_exact_pair_budget(photos, monkeypatch):
    cache, paths, expected, calls = photos
    for name in "aba":
        cache.load(name, paths[name], False)
    previous = cache.mapping._mmap
    budget = sum(path.stat().st_size for path in cache.directory.glob("*.npy"))
    monkeypatch.setattr(module, "MAX_PAYLOAD_BYTES", budget)
    real_save = module.np.save
    observed = []

    def save(stream, linear, **kwargs):
        assert previous.closed
        assert cache.mapping is None
        assert (cache.directory / "source.npy").exists(), "MRU A must survive"
        assert not (cache.directory / "source-2.npy").exists(), "LRU B must be evicted first"
        real_save(stream, linear, **kwargs)
        stream.flush()
        sizes = [path.stat().st_size for path in cache.directory.glob("*.npy")]
        assert max(sizes) <= budget
        assert sum(sizes) == budget
        observed.append(True)

    monkeypatch.setattr(module.np, "save", save)
    np.testing.assert_array_equal(cache.load("c", paths["c"], False), expected["c"])
    np.testing.assert_array_equal(cache.load("a", paths["a"], False), expected["a"])
    assert observed == [True]
    assert calls == [paths[name] for name in "abc"]


def test_descriptor_publication_is_bounded_for_nonstandard_identifier(photos):
    cache, paths, expected, _calls = photos
    np.testing.assert_array_equal(cache.load("x" * 8192, paths["a"], False), expected["a"])
    assert all(path.stat().st_size <= 4096 for path in cache.directory.glob("*.json"))


def test_actual_linked_cr2_pair_reopens_native_descriptors_without_warm_decode(tmp_path, monkeypatch):
    """Two linked IDs of one fixture prove native fd reuse, not two-scene quality."""
    import hashlib
    from pathlib import Path

    from test_api import make_client
    from test_detail_api import region_pixels
    from test_folders import register

    source = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    if not source.exists():
        pytest.skip("supplied Canon CR2 fixture not installed")
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    client = make_client(tmp_path)
    records = []
    for root in (source.parent, source.parent.parent):
        registered = register(client, root)
        opened = client.post(f"/api/folders/{registered['id']}/open",
                             json={"path": source.relative_to(root).as_posix()})
        assert opened.status_code == 200, opened.text
        records.append(opened.json())
    assert records[0]["id"] != records[1]["id"]
    real_decode = module.decode
    calls = []

    def decode(path, is_raw):
        from raw_studio.sources import DescriptorSource

        assert isinstance(path, DescriptorSource)
        assert str(path.path.parent) in {"/proc/self/fd", "/dev/fd"}
        assert is_raw
        calls.append(path.fd)  # Do not rewind the descriptor from instrumentation.
        return real_decode(path, is_raw)

    monkeypatch.setattr(module, "decode", decode)
    cache = client.app.state.source_cache
    try:
        pixels = []
        for index in (0, 1, 0, 1, 0, 1):
            response = client.post(f"/api/images/{records[index]['id']}/detail",
                                   json={"x": 16, "y": 20, "width": 32, "height": 32})
            assert response.status_code == 200, response.text
            pixels.append(region_pixels(response.json()))
        assert len(calls) == 2, "two cold native decodes; no alternating warm decode"
        for region in pixels[1:]:
            np.testing.assert_array_equal(region, pixels[0])
        assert len(list(cache.directory.glob("*.npy"))) == 2
        assert sum(p.stat().st_size for p in cache.directory.glob("*.npy")) <= module.MAX_PAYLOAD_BYTES
        assert all(not (tmp_path / record["id"] / "original").exists() for record in records)
        assert hashlib.sha256(source.read_bytes()).hexdigest() == digest
    finally:
        cache.discard(remove=True)
