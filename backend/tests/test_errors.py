import pytest
from test_api import make_client, upload


def test_failed_edit_save_preserves_previous_record(tmp_path, monkeypatch):
    import errno

    from raw_studio import storage

    client = make_client(tmp_path)
    record = upload(client).json()
    metadata = tmp_path / record["id"] / "metadata.json"
    before = metadata.read_bytes()

    def fail_replace(*args):
        raise OSError(errno.ENOSPC, "private filesystem path: " + str(tmp_path))

    monkeypatch.setattr(storage.os, "replace", fail_replace)
    response = client.put(f"/api/images/{record['id']}/adjustments", json={"exposure": 1})
    assert response.status_code == 500
    assert response.json()["detail"] == "Local storage operation failed"
    assert str(tmp_path) not in response.text
    assert metadata.read_bytes() == before
    assert not list(tmp_path.rglob("*.tmp"))


@pytest.mark.parametrize("value", ["NaN", "Infinity", "-Infinity"])
def test_nonfinite_json_returns_validation_error(tmp_path, value):
    client = make_client(tmp_path)
    image_id = upload(client).json()["id"]
    response = client.post(
        f"/api/images/{image_id}/preview",
        content='{"exposure": ' + value + "}",
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert response.json()["detail"]
