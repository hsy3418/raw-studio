"""Batch exports through real rendering/encoding; synthetic PNG unless marked RAW."""

import hashlib
import time
from io import BytesIO
from uuid import uuid4

import numpy as np
from PIL import Image
from raw_studio.models import Adjustments
from test_api import make_client, upload


def photo(client, name="sample.png", size=(17, 11)):
    pixels = np.arange(size[0] * size[1] * 3, dtype=np.uint8).reshape(size[1], size[0], 3)
    stream = BytesIO()
    Image.fromarray(pixels).save(stream, "PNG")
    return upload(client, stream.getvalue(), name).json()


def payload(*records):
    return {
        "client_request_id": str(uuid4()),
        "items": [
            {
                "image_id": r["id"],
                "expected_generation": r.get("source", {}).get("generation"),
                "adjustments": Adjustments.model_validate(r["adjustments"]).model_dump(),
                "edit_source": "current",
            }
            for r in records
        ],
        "settings": {
            "format": "png",
            "quality": 95,
            "resize": {"mode": "original"},
            "profile": "srgb",
            "metadata": "strip",
            "naming": "source-edited",
        },
    }


def wait_job(client, job_id, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        response = client.get(f"/api/export/jobs/{job_id}")
        assert response.status_code == 200, response.text
        job = response.json()
        if job["status"] in {"succeeded", "partial", "failed", "cancelled"}:
            return job
        time.sleep(0.01)
    raise AssertionError("Export did not complete")


def test_single_job_real_png_matches_legacy_without_saving(tmp_path):
    client = make_client(tmp_path)
    record = photo(client)
    original = tmp_path / record["id"] / "original"
    digest = hashlib.sha256(original.read_bytes()).hexdigest()
    request = payload(record)
    request["items"][0]["adjustments"]["exposure"] = -0.5
    response = client.post("/api/export/jobs", json=request)
    assert response.status_code == 202, response.text
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded", job
    (item,) = job["items"]
    assert (item["output_name"], item["width"], item["height"]) == ("sample-edited.png", 17, 11)
    assert job["counts"] == {
        "total": 1,
        "completed": 1,
        "succeeded": 1,
        "failed": 0,
        "cancelled": 0,
        "skipped": 0,
    }
    assert job["archive"]["status"] == "not_needed"
    attachment = client.get(item["download_url"])
    assert attachment.status_code == 200
    assert 'filename="sample-edited.png"' in attachment.headers["content-disposition"]
    actual = Image.open(BytesIO(attachment.content))
    assert actual.info["icc_profile"] and not actual.getexif()
    legacy = client.post(
        f"/api/images/{record['id']}/export",
        json={"format": "png", "adjustments": request["items"][0]["adjustments"]},
    )
    np.testing.assert_array_equal(actual, Image.open(BytesIO(legacy.content)))
    assert client.get(f"/api/images/{record['id']}").json()["adjustments"] == record["adjustments"]
    assert hashlib.sha256(original.read_bytes()).hexdigest() == digest
    assert item["bytes"] == len(attachment.content)
    assert job["expires_at"] and job["client_request_id"] == request["client_request_id"]


def test_multi_partial_keeps_order_successes_and_casefold_names(tmp_path):
    client = make_client(tmp_path)
    first, second = photo(client, "a.png"), photo(client, "A.png")
    missing = {**first, "id": str(uuid4())}
    response = client.post("/api/export/jobs", json=payload(first, missing, second))
    assert response.status_code == 202
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "partial", job
    assert [i["image_id"] for i in job["items"]] == [first["id"], missing["id"], second["id"]]
    assert [i["status"] for i in job["items"]] == ["succeeded", "failed", "succeeded"]
    assert [i["output_name"] for i in job["items"]][::2] == ["a-edited.png", "A-edited-2.png"]
    assert job["counts"] == {
        "total": 3,
        "completed": 3,
        "succeeded": 2,
        "failed": 1,
        "cancelled": 0,
        "skipped": 0,
    }
    for item in job["items"][::2]:
        assert client.get(item["download_url"]).status_code == 200


def test_held_decode_status_cancel_source_protection_and_shared_admission(tmp_path, monkeypatch):
    import threading

    from raw_studio import export_jobs

    client = make_client(tmp_path)
    a, b = photo(client), photo(client)
    entered, release = threading.Event(), threading.Event()
    real = export_jobs.decode

    def held(*args, **kwargs):
        entered.set()
        assert release.wait(5)
        return real(*args, **kwargs)

    monkeypatch.setattr(export_jobs, "decode", held)
    response = client.post("/api/export/jobs", json=payload(a, b))
    assert response.status_code == 202
    job_id = response.json()["id"]
    try:
        assert entered.wait(2)
        before = time.monotonic()
        assert client.get(f"/api/export/jobs/{job_id}").json()["status"] == "running"
        assert client.post("/api/export/jobs", json=payload(a)).status_code == 409
        for kind in ("focus", "noise"):
            body = {"image_ids": [a["id"], b["id"]], "reference_id": a["id"], "align": False}
            assert client.post(f"/api/{kind}/jobs", json=body).status_code == 409
        assert client.delete(f"/api/images/{b['id']}").status_code == 409
        cancel = client.post(f"/api/export/jobs/{job_id}/cancel")
        assert cancel.status_code == 200 and cancel.json()["cancel_requested"]
        assert time.monotonic() - before < 1
        assert client.delete(f"/api/images/{a['id']}").status_code == 409
    finally:
        release.set()
    job = wait_job(client, job_id)
    assert job["status"] == "cancelled"
    assert [i["status"] for i in job["items"]] == ["cancelled", "skipped"]
    assert not any(i["download_url"] for i in job["items"])
    assert client.delete(f"/api/images/{a['id']}").status_code == 204


def test_archive_contains_stored_successes_and_manifest_and_retry_never_renders(
    tmp_path, monkeypatch
):
    import json
    import zipfile

    from raw_studio import export_jobs

    client = make_client(tmp_path)
    a, b = photo(client), photo(client)
    response = client.post("/api/export/jobs", json=payload(a, {**a, "id": str(uuid4())}, b))
    job = wait_job(client, response.json()["id"])
    assert job["archive"]["status"] == "ready", job
    result = client.get(job["archive"]["url"])
    assert result.status_code == 200
    with zipfile.ZipFile(BytesIO(result.content)) as archive:
        assert set(archive.namelist()) == {
            "manifest.json",
            *[i["output_name"] for i in job["items"] if i["status"] == "succeeded"],
        }
        assert all(i.compress_type == zipfile.ZIP_STORED for i in archive.infolist())
        manifest = json.loads(archive.read("manifest.json"))
        assert [i["status"] for i in manifest["items"]] == ["succeeded", "failed", "succeeded"]
        assert str(tmp_path) not in json.dumps(manifest)
        for item in job["items"]:
            if item["status"] == "succeeded":
                assert archive.read(item["output_name"]) == client.get(item["download_url"]).content

    def forbidden(*args, **kwargs):
        raise AssertionError("Archive retry must not rerender")

    monkeypatch.setattr(export_jobs, "decode", forbidden)
    retry = client.post(f"/api/export/jobs/{job['id']}/archive")
    assert retry.status_code == 202
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        updated = client.get(f"/api/export/jobs/{job['id']}").json()
        if updated["archive"]["status"] == "ready":
            break
        time.sleep(0.01)
    assert updated["archive"]["status"] == "ready"
