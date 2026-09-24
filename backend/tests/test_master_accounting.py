"""Master quota namespace compatibility without following unsafe links."""
from uuid import uuid4

import pytest
from raw_studio.storage import master_library_bytes


def test_accounting_ignores_root_regular_files_and_counts_active_and_retained_masters(tmp_path):
    sentinel = tmp_path / "clean.dng"
    sentinel.write_bytes(b"unrelated original outside managed record directories")
    active = tmp_path / str(uuid4())
    active.mkdir()
    (active / "master.tif").write_bytes(b"active")
    retained = tmp_path / ".trash" / str(uuid4()) / "record"
    retained.mkdir(parents=True)
    (retained / "master.tif").write_bytes(b"retained")
    assert master_library_bytes(tmp_path) == 14
    assert sentinel.read_bytes() == b"unrelated original outside managed record directories"


@pytest.mark.parametrize("target_kind", ["file", "directory"])
def test_accounting_still_rejects_root_symlinks(tmp_path, target_kind):
    storage = tmp_path / "managed"
    storage.mkdir()
    outside = tmp_path / "outside"
    if target_kind == "file":
        outside.write_bytes(b"external bytes")
    else:
        outside.mkdir()
        (outside / "master.tif").write_bytes(b"external master")
    (storage / "linked").symlink_to(outside)
    with pytest.raises(OSError, match="Unsafe master accounting directory"):
        master_library_bytes(storage)
