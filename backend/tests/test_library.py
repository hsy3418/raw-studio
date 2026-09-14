"""Library contract tests using synthetic rendered-image fixtures."""

from concurrent.futures import ThreadPoolExecutor

from test_api import make_client, upload


def test_catalog_does_not_wait_for_heavy_work(tmp_path):
    from raw_studio.app import HEAVY_LOCK

    client = make_client(tmp_path)
    record = upload(client).json()
    with ThreadPoolExecutor(max_workers=1) as pool:
        with HEAVY_LOCK:
            future = pool.submit(client.get, "/api/images")
            # Release the lock even on failure so the test cannot deadlock.
            try:
                response = future.result(timeout=2)
            except TimeoutError:
                response = None
        assert response is not None, "Catalog listing waited for the heavy operation lock"
        assert response.status_code == 200
        assert response.json() == [record]


def test_catalog_skips_concurrent_removal_and_unpublished_jobs(tmp_path, monkeypatch):
    import shutil

    from raw_studio import app as app_module
    from raw_studio.storage import save_record

    client = make_client(tmp_path)
    removed = upload(client).json()
    retained = upload(client).json()
    work = tmp_path / ".jobs" / "private-job" / "result"
    work.mkdir(parents=True)
    save_record(work, removed)
    original_load = app_module.load_record

    def remove_before_read(folder):
        if folder.name == removed["id"]:
            shutil.rmtree(folder)
        return original_load(folder)

    monkeypatch.setattr(app_module, "load_record", remove_before_read)
    response = client.get("/api/images")
    assert response.status_code == 200
    assert response.json() == [retained]


def test_legacy_and_derived_listing_never_reads_capture_or_decodes(tmp_path, monkeypatch):
    from raw_studio import app as app_module
    from raw_studio.storage import save_record

    client = make_client(tmp_path)
    template = upload(client).json()
    expected = []
    snapshots = {}
    for index, kind in enumerate((None, "hdr", "focus", "noise")):
        # Catalog fixtures only: this test does not run any stacking algorithm.
        record = {key: value for key, value in template.items() if key != "captured_at"}
        record["id"] = str(index)
        record["created_at"] = f"2024-01-0{index + 1}T00:00:00+00:00"
        if kind is None:
            record.pop("kind")  # Legacy originals predate kind and captured_at.
        else:
            record["kind"] = kind
        folder = tmp_path / record["id"]
        folder.mkdir()
        save_record(folder, record)
        expected.insert(0, record)
        snapshots[folder / "metadata.json"] = (folder / "metadata.json").read_bytes()
    (tmp_path / template["id"] / "metadata.json").unlink()

    def forbidden(*args, **kwargs):
        raise AssertionError("Listing must read published metadata only")

    monkeypatch.setattr(app_module, "capture_metadata", forbidden)
    monkeypatch.setattr(app_module, "decode", forbidden)
    monkeypatch.setattr(app_module, "save_record", forbidden)
    with ThreadPoolExecutor(max_workers=1) as pool:
        with app_module.HEAVY_LOCK:
            future = pool.submit(client.get, "/api/images")
            try:
                response = future.result(timeout=2)
            except TimeoutError:
                response = None
        assert response is not None, "Legacy catalog waited for heavy work"
    assert response.status_code == 200
    assert response.json() == expected
    assert all(path.read_bytes() == content for path, content in snapshots.items())
