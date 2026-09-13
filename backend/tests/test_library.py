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
