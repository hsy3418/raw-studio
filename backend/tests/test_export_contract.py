import copy
import threading
import time
from uuid import uuid4

import pytest
from test_api import make_client
from test_export_jobs import payload, photo, wait_job


def test_request_uuid_recovers_same_job_and_rejects_different_payload(tmp_path, monkeypatch):
    from raw_studio import export_jobs

    client = make_client(tmp_path)
    record = photo(client)
    request = payload(record)
    calls = []
    real = export_jobs.decode

    def counted(*args, **kwargs):
        calls.append(1)
        return real(*args, **kwargs)

    monkeypatch.setattr(export_jobs, "decode", counted)
    first = client.post("/api/export/jobs", json=request)
    assert first.status_code == 202
    job = wait_job(client, first.json()["id"])
    repeat = client.post("/api/export/jobs", json=request)
    assert repeat.status_code == 202 and repeat.json()["id"] == job["id"]
    assert (
        client.get(f"/api/export/requests/{request['client_request_id']}").json()["id"] == job["id"]
    )
    different = copy.deepcopy(request)
    different["settings"]["quality"] = 70
    assert client.post("/api/export/jobs", json=different).status_code == 409
    assert calls == [1]
    assert client.get(f"/api/export/requests/{uuid4()}").status_code == 404


@pytest.mark.parametrize(
    "case",
    [
        "saved",
        "generation",
        "decoded_dimensions",
        "mutation_during_encode",
        "generation_during_encode",
    ],
)
def test_stale_or_changed_item_never_publishes_but_peer_succeeds(tmp_path, monkeypatch, case):
    from raw_studio import export_jobs
    from raw_studio.storage import load_record, save_record

    client = make_client(tmp_path)
    a, b = photo(client), photo(client)
    request = payload(a, b)
    if case == "saved":
        request["items"][0]["edit_source"] = "saved"
        request["items"][0]["adjustments"]["exposure"] = 1
    elif case == "generation":
        request["items"][0]["expected_generation"] = "replaced"
    elif case == "decoded_dimensions":
        record = load_record(tmp_path / a["id"])
        record["width"] += 1
        save_record(tmp_path / a["id"], record)
    else:
        real = export_jobs.encode_export
        calls = []

        def changed(*args, **kwargs):
            result = real(*args, **kwargs)
            if not calls:
                if case == "mutation_during_encode":
                    with (tmp_path / a["id"] / "original").open("ab") as stream:
                        stream.write(b"changed")
                else:
                    folder = tmp_path / a["id"]
                    record = load_record(folder)
                    record["source"] = {"generation": "new"}
                    save_record(folder, record)
            calls.append(1)
            return result

        monkeypatch.setattr(export_jobs, "encode_export", changed)
    response = client.post("/api/export/jobs", json=request)
    assert response.status_code == 202
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "partial", job
    assert [i["status"] for i in job["items"]] == ["failed", "succeeded"]
    assert job["items"][0]["download_url"] is None
    assert not (tmp_path / ".exports" / job["id"] / job["items"][0]["id"]).exists()


@pytest.mark.parametrize(
    "resize,rotation,crop,expected",
    [
        ({"mode": "long_edge", "long_edge": 5}, 0, None, (5, 3)),
        ({"mode": "fit_box", "width": 4, "height": 3}, 0, None, (4, 3)),
        ({"mode": "long_edge", "long_edge": 100}, 90, None, (11, 17)),
        ({"mode": "original"}, 0, {"x": 0.2, "y": 0, "width": 0.5, "height": 1}, (9, 11)),
    ],
)
def test_canonical_resize_and_crop_real_pixels(tmp_path, resize, rotation, crop, expected):
    from io import BytesIO

    import numpy as np
    from PIL import Image

    client = make_client(tmp_path)
    record = photo(client)
    request = payload(record)
    request["settings"]["resize"] = resize
    adjustments = request["items"][0]["adjustments"]
    adjustments["frame"]["rotation"] = rotation
    if crop:
        adjustments["frame"]["crop"] = crop
    response = client.post("/api/export/jobs", json=request)
    assert response.status_code == 202, response.text
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded", job
    (item,) = job["items"]
    assert (item["width"], item["height"]) == expected
    actual = Image.open(BytesIO(client.get(item["download_url"]).content))
    assert actual.size == expected
    legacy = client.post(
        f"/api/images/{record['id']}/export", json={"format": "png", "adjustments": adjustments}
    )
    reference = Image.open(BytesIO(legacy.content))
    if reference.size != expected:
        reference = reference.resize(expected, Image.Resampling.LANCZOS)
    np.testing.assert_array_equal(actual, reference)


@pytest.mark.parametrize(
    "case",
    [
        "sparse",
        "nested_sparse",
        "bool",
        "string",
        "unknown",
        "duplicate",
        "edge",
        "empty",
        "too_many",
        "quality_bool",
        "generation_missing",
    ],
)
def test_strict_finite_complete_job_schema(tmp_path, case):
    client = make_client(tmp_path)
    request = payload(photo(client))
    item = request["items"][0]
    if case == "sparse":
        del item["adjustments"]["exposure"]
    elif case == "nested_sparse":
        del item["adjustments"]["frame"]["crop"]["x"]
    elif case in {"bool", "string"}:
        item["adjustments"]["exposure"] = True if case == "bool" else "1"
    elif case == "unknown":
        item["destination"] = "/tmp/private"
    elif case == "duplicate":
        request["items"].append(copy.deepcopy(item))
    elif case == "edge":
        request["settings"]["resize"] = {"mode": "long_edge", "long_edge": 32769}
    elif case == "empty":
        request["items"] = []
    elif case == "too_many":
        request["items"] *= 201
    elif case == "quality_bool":
        request["settings"]["quality"] = True
    else:
        del item["expected_generation"]
    assert client.post("/api/export/jobs", json=request).status_code == 422


def test_large_complete_snapshot_body_allowed_only_for_export(tmp_path):
    client = make_client(tmp_path)
    record = photo(client)
    request = payload(*[{**record, "id": str(uuid4())} for _ in range(200)])
    response = client.post("/api/export/jobs", json=request)
    assert response.status_code == 202, response.text
    assert wait_job(client, response.json()["id"])["counts"]["failed"] == 200
    assert client.post("/api/export/jobs", content=b" " * (2 * 1024**2 + 1)).status_code == 413
    assert (
        client.put(
            f"/api/images/{record['id']}/adjustments", content=b" " * (64 * 1024 + 1)
        ).status_code
        == 413
    )


def test_catalog_over_budget_rejected_before_decode(tmp_path, monkeypatch):
    from raw_studio import export_jobs
    from raw_studio.storage import load_record, save_record

    client = make_client(tmp_path)
    record = photo(client)
    folder = tmp_path / record["id"]
    stored = load_record(folder)
    stored["width"], stored["height"] = 32769, 1
    save_record(folder, stored)
    calls = []
    real = export_jobs.decode

    def counted(*args, **kwargs):
        calls.append(1)
        return real(*args, **kwargs)

    monkeypatch.setattr(export_jobs, "decode", counted)
    response = client.post("/api/export/jobs", json=payload(record))
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "failed" and calls == []


def test_metadata_read_is_bounded_and_corrupt_target_does_not_drop_peers(tmp_path):
    import json

    client = make_client(tmp_path)
    a, b = photo(client), photo(client)
    path = tmp_path / a["id"] / "metadata.json"
    data = json.loads(path.read_text())
    data["unrelated"] = "x" * (128 * 1024)
    path.write_text(json.dumps(data))
    response = client.post("/api/export/jobs", json=payload(a, b))
    assert response.status_code == 202
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "partial"
    assert [i["status"] for i in job["items"]] == ["failed", "succeeded"]


def test_saved_conflict_retains_authoritative_filename(tmp_path):
    client = make_client(tmp_path)
    a = photo(client, "trip.png")
    request = payload(a)
    request["items"][0].update(edit_source="saved")
    request["items"][0]["adjustments"]["exposure"] = 1
    response = client.post("/api/export/jobs", json=request)
    job = wait_job(client, response.json()["id"])
    assert job["items"][0]["filename"] == "trip.png"


def test_existing_stack_reservation_rejects_export_immediately(tmp_path, monkeypatch):
    from raw_studio import focus_jobs

    client = make_client(tmp_path)
    a, b = photo(client), photo(client)
    entered, release = threading.Event(), threading.Event()
    real = focus_jobs.decode

    def held(*args, **kwargs):
        entered.set()
        assert release.wait(5)
        return real(*args, **kwargs)

    monkeypatch.setattr(focus_jobs, "decode", held)
    stack = client.post(
        "/api/focus/jobs",
        json={"image_ids": [a["id"], b["id"]], "reference_id": a["id"], "align": False},
    )
    assert stack.status_code == 202
    try:
        assert entered.wait(2)
        before = time.monotonic()
        assert client.post("/api/export/jobs", json=payload(a)).status_code == 409
        assert time.monotonic() - before < 0.5
        client.post(f"/api/focus/jobs/{stack.json()['id']}/cancel")
    finally:
        release.set()
    deadline = time.monotonic() + 5
    while client.app.state.focus_jobs.active and time.monotonic() < deadline:
        time.sleep(0.01)
    response = client.post("/api/export/jobs", json=payload(a))
    assert response.status_code == 202
    assert wait_job(client, response.json()["id"])["status"] == "succeeded"


def test_managed_source_change_after_admission_before_decode_is_rejected(tmp_path):
    from raw_studio.app import HEAVY_LOCK

    client = make_client(tmp_path)
    record = photo(client)
    with HEAVY_LOCK:
        response = client.post("/api/export/jobs", json=payload(record))
        assert response.status_code == 202
        with (tmp_path / record["id"] / "original").open("ab") as stream:
            stream.write(b"changed-after-capture")
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "failed" and job["items"][0]["download_url"] is None


def test_linked_source_changes_during_encode_never_publish(tmp_path, monkeypatch):
    from raw_studio import export_jobs
    from test_api import image_bytes
    from test_folders import register

    root = tmp_path / "photos"
    root.mkdir()
    source = root / "linked.png"
    source.write_bytes(image_bytes())
    client = make_client(tmp_path / "managed")
    folder = register(client, root)
    response = client.post(f"/api/folders/{folder['id']}/open", json={"path": "linked.png"})
    record = response.json()
    real = export_jobs.encode_export

    def mutate(*args, **kwargs):
        real(*args, **kwargs)
        with source.open("ab") as stream:
            stream.write(b"concurrent-write")

    monkeypatch.setattr(export_jobs, "encode_export", mutate)
    response = client.post("/api/export/jobs", json=payload(record))
    assert response.status_code == 202
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "failed" and job["items"][0]["download_url"] is None
    assert client.app.state.export_jobs.spool.total == 0


def test_decoder_edge_budget_rejected_before_pixel_allocation():
    from fastapi import HTTPException
    from raw_studio.imaging import check_pixels

    with pytest.raises(HTTPException) as error:
        check_pixels(32769, 1)
    assert error.value.status_code == 413


@pytest.mark.parametrize(
    "size,resize,expected",
    [
        ((2, 1), {"mode": "long_edge", "long_edge": 1}, (1, 1)),
        ((10, 5), {"mode": "long_edge", "long_edge": 5}, (5, 3)),
        ((1, 17), {"mode": "fit_box", "width": 1, "height": 8}, (1, 8)),
    ],
)
def test_half_up_tiny_and_thin_dimensions(size, resize, expected):
    from raw_studio.export_models import ExportJobRequest, export_dimensions
    from raw_studio.models import Adjustments

    record = {"id": str(uuid4()), "adjustments": Adjustments().model_dump()}
    request = payload(record)
    request["settings"]["resize"] = resize
    model = ExportJobRequest.model_validate(request)
    assert export_dimensions(*size, model.items[0].adjustments, model.settings.resize) == expected


def test_filename_sanitization_and_suffix_collisions_match_frozen_policy():
    from raw_studio.export_jobs import output_names

    names = ["A.png", "a.png", "..🌄/é weird..JPG", ".png", "x" * 180 + ".png", "x" * 180 + ".jpg"]
    outputs = output_names(names, "jpeg")
    assert outputs[:4] == [
        "A-edited.jpg",
        "a-edited-2.jpg",
        "____weird-edited.jpg",
        "photo-edited.jpg",
    ]
    assert outputs[4:] == ["x" * 120 + "-edited.jpg", "x" * 120 + "-edited-2.jpg"]
    assert all(len(name) <= 150 for name in outputs)


def test_worker_launch_failure_does_not_leave_idempotency_or_admission_stuck(tmp_path, monkeypatch):
    client = make_client(tmp_path)
    client._transport.raise_server_exceptions = False
    record = photo(client)
    request = payload(record)
    manager = client.app.state.export_jobs
    real = threading.Thread.start

    def fail(thread):
        if getattr(getattr(thread, "_target", None), "__self__", None) is manager:
            raise RuntimeError("injected thread launch failure")
        return real(thread)

    with monkeypatch.context() as patcher:
        patcher.setattr(threading.Thread, "start", fail)
        response = client.post("/api/export/jobs", json=request)
        assert response.status_code == 503
    assert client.get(f"/api/export/requests/{request['client_request_id']}").status_code == 404
    assert not manager.admission.locked()
    response = client.post("/api/export/jobs", json=request)
    assert response.status_code == 202
    assert wait_job(client, response.json()["id"])["status"] == "succeeded"
