"""Real API/worker integration using SYNTHETIC PNG brackets, not real RAW brackets."""

import hashlib
import time
from io import BytesIO

import numpy as np
import pytest
import tifffile
from PIL import Image
from test_api import make_client, upload


def bracket(client):
    scene = np.broadcast_to(np.linspace(0.01, 5, 96)[None, :, None], (48, 96, 3))
    records = []
    for ev in [-3, 0, 2]:
        linear = np.clip(scene * 2.0**ev, 0, 1)
        rgb = np.where(linear <= 0.0031308, 12.92 * linear, 1.055 * linear ** (1 / 2.4) - 0.055)
        stream = BytesIO()
        Image.fromarray(np.rint(rgb * 255).astype("u1")).save(stream, "PNG")
        records.append(upload(client, stream.getvalue(), f"frame{ev}.png").json())
    ids = [r["id"] for r in records]
    return {
        "image_ids": ids,
        "exposure_evs": [-3, 0, 2],
        "reference_id": ids[1],
        "align": False,
        "deghost": "off",
    }


def wait_job(client, job_id):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        response = client.get(f"/api/hdr/jobs/{job_id}")
        assert response.status_code == 200, response.text
        job = response.json()
        assert 0 <= job["progress"] <= 1
        if job["status"] in {"succeeded", "failed", "cancelled"}:
            return job
        time.sleep(0.01)
    raise AssertionError("HDR job timed out")


def test_synthetic_job_publishes_float_master_editable_persisted_result(tmp_path):
    client = make_client(tmp_path)
    request = bracket(client)
    hashes = {
        i: hashlib.sha256((tmp_path / i / "original").read_bytes()).hexdigest()
        for i in request["image_ids"]
    }
    response = client.post("/api/hdr/jobs", json=request)
    assert response.status_code == 202, response.text
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded", job
    assert job["error"] is None and job["progress"] == 1
    result = next(r for r in client.get("/api/images").json() if r["id"] == job["result_id"])
    assert result["kind"] == "hdr" and result["is_raw"] is False
    assert result["filename"].endswith(".hdr.tif")
    assert result["hdr"]["image_ids"] == request["image_ids"]
    assert result["hdr"]["exposure_evs"] == request["exposure_evs"]
    assert result["adjustments"]["tone_mapping"] == "reinhard"
    url = f"/api/images/{result['id']}"
    master = client.get(url + "/hdr-master")
    assert master.status_code == 200
    assert master.headers["content-type"] == "image/tiff"
    pixels = tifffile.imread(BytesIO(master.content))
    assert pixels.dtype == np.float32 and pixels.shape == (48, 96, 3)
    assert 4.8 < float(pixels.max()) < 5.2
    preview = np.load(tmp_path / result["id"] / "preview.npy", allow_pickle=False)
    assert preview.max() > 1
    edits = {"tone_mapping": "reinhard", "hdr_white_point": 8, "exposure": -1}
    assert client.put(url + "/adjustments", json=edits).status_code == 200
    reloaded = make_client(tmp_path)
    restored = next(r for r in reloaded.get("/api/images").json() if r["id"] == result["id"])
    assert restored["adjustments"]["hdr_white_point"] == 8
    for format in ["jpeg", "png"]:
        exported = reloaded.post(url + "/export", json={"format": format, "adjustments": edits})
        assert exported.status_code == 200, exported.text[:80]
        image = Image.open(BytesIO(exported.content))
        assert image.size == (96, 48) and image.format.lower() == format
    assert reloaded.get(url + "/hdr-master").content == master.content
    for i, digest in hashes.items():
        assert hashlib.sha256((tmp_path / i / "original").read_bytes()).hexdigest() == digest
    assert not list(tmp_path.glob(".hdr-*"))
    assert client.post(f"/api/hdr/jobs/{job['id']}/cancel").json()["status"] == "succeeded"


@pytest.mark.parametrize(
    "case",
    [
        "one",
        "eight",
        "duplicate",
        "ev_count",
        "ev_low",
        "ev_high",
        "ev_nan",
        "small_span",
        "big_span",
        "reference",
        "malformed",
        "missing_field",
        "align_string",
    ],
)
def test_invalid_job_request(tmp_path, case):
    client = make_client(tmp_path)
    request = bracket(client)
    ids = request["image_ids"]
    from uuid import uuid4

    changes = {
        "one": {"image_ids": ids[:1], "exposure_evs": [0], "reference_id": ids[0]},
        "eight": {"image_ids": [str(uuid4()) for _ in range(8)], "exposure_evs": list(range(8))},
        "duplicate": {"image_ids": [ids[0], ids[0], ids[1]]},
        "ev_count": {"exposure_evs": [0, 1]},
        "ev_low": {"exposure_evs": [-31, -29, -28]},
        "ev_high": {"exposure_evs": [29, 30, 31]},
        "ev_nan": {"exposure_evs": [0, "NaN", 1]},
        "small_span": {"exposure_evs": [0, 0.1, 0.2]},
        "big_span": {"exposure_evs": [-10, 0, 10]},
        "reference": {"reference_id": str(uuid4())},
        "malformed": {"image_ids": ["../../source", *ids[1:]]},
        "missing_field": {},
        "align_string": {"align": "false"},
    }
    request.update(changes[case])
    if case == "missing_field":
        del request["deghost"]
    response = client.post("/api/hdr/jobs", json=request)
    assert response.status_code == 422, response.text


def test_rejects_dimensions_and_derived_sources_before_job(tmp_path):
    from test_api import image_bytes

    client = make_client(tmp_path)
    request = bracket(client)
    mismatch = upload(client, image_bytes(size=(13, 7))).json()
    request["image_ids"][0] = mismatch["id"]
    response = client.post("/api/hdr/jobs", json=request)
    assert response.status_code == 400, response.text
    assert "dimension" in response.text.lower()
    assert not list(tmp_path.glob(".hdr-*"))


def test_missing_source_and_master_routes(tmp_path):
    from uuid import uuid4

    client = make_client(tmp_path)
    request = bracket(client)
    assert client.get(f"/api/images/{request['image_ids'][0]}/hdr-master").status_code == 400
    request["image_ids"][0] = str(uuid4())
    assert client.post("/api/hdr/jobs", json=request).status_code == 404
    assert client.get(f"/api/hdr/jobs/{uuid4()}").status_code == 404
    assert client.post(f"/api/hdr/jobs/{uuid4()}/cancel").status_code == 404
    assert client.get("/api/hdr/jobs/not-an-id").status_code == 422


def test_cancel_responsive_during_native_decode_and_source_deletion_blocked(tmp_path, monkeypatch):
    import threading

    from raw_studio import hdr_jobs

    client = make_client(tmp_path)
    request = bracket(client)
    entered, release = threading.Event(), threading.Event()
    real_decode = hdr_jobs.decode

    def paused_decode(*args, **kwargs):
        entered.set()
        assert release.wait(3)
        return real_decode(*args, **kwargs)

    monkeypatch.setattr(hdr_jobs, "decode", paused_decode)
    try:
        response = client.post("/api/hdr/jobs", json=request)
        assert response.status_code == 202
        job_id = response.json()["id"]
        assert entered.wait(2)
        started = time.monotonic()
        assert client.get(f"/api/hdr/jobs/{job_id}").json()["status"] == "running"
        assert client.post("/api/hdr/jobs", json=request).status_code == 409
        cancel = client.post(f"/api/hdr/jobs/{job_id}/cancel")
        assert cancel.status_code == 200
        assert "waiting" in cancel.json()["stage"].lower()
        assert time.monotonic() - started < 0.5
        deletion = client.delete(f"/api/images/{request['image_ids'][0]}")
        assert deletion.status_code == 409, deletion.text
        assert time.monotonic() - started < 0.75
    finally:
        release.set()
    job = wait_job(client, job_id)
    assert job["status"] == "cancelled" and job["result_id"] is None
    assert len(client.get("/api/images").json()) == 3
    assert not list(tmp_path.glob(".hdr-*"))


def test_failure_cleans_work_and_never_publishes_partial_image(tmp_path, monkeypatch):
    from raw_studio import hdr_jobs

    client = make_client(tmp_path)
    request = bracket(client)
    real_merge = hdr_jobs.merge_radiance

    def broken_merge(*args, **kwargs):
        real_merge(*args, **kwargs)
        raise OSError(f"PRIVATE {tmp_path}/secret")

    monkeypatch.setattr(hdr_jobs, "merge_radiance", broken_merge)
    response = client.post("/api/hdr/jobs", json=request)
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "failed" and job["result_id"] is None
    assert "PRIVATE" not in job["error"] and str(tmp_path) not in job["error"]
    assert len(client.get("/api/images").json()) == 3
    assert not list(tmp_path.glob(".hdr-*"))


def test_derived_input_rejected(tmp_path):
    client = make_client(tmp_path)
    request = bracket(client)
    job = wait_job(client, client.post("/api/hdr/jobs", json=request).json()["id"])
    request["image_ids"][0] = job["result_id"]
    assert client.post("/api/hdr/jobs", json=request).status_code == 400


def test_insufficient_disk_rejected_before_decode(tmp_path, monkeypatch):
    from collections import namedtuple

    from raw_studio import hdr_jobs

    client = make_client(tmp_path)
    request = bracket(client)
    usage = namedtuple("usage", "total used free")
    monkeypatch.setattr(hdr_jobs.shutil, "disk_usage", lambda _: usage(100, 99, 1))
    response = client.post("/api/hdr/jobs", json=request)
    assert response.status_code == 413, response.text
    assert not list(tmp_path.glob(".hdr-*"))


def test_job_history_is_bounded(tmp_path, monkeypatch):
    from raw_studio import hdr_jobs

    assert hasattr(hdr_jobs, "MAX_HISTORY"), "HDR history must be bounded"
    monkeypatch.setattr(hdr_jobs, "MAX_HISTORY", 2)
    client = make_client(tmp_path)
    request = bracket(client)
    ids = []
    for _ in range(3):
        response = client.post("/api/hdr/jobs", json=request)
        ids.append(response.json()["id"])
        assert wait_job(client, ids[-1])["status"] == "succeeded"
    assert client.get(f"/api/hdr/jobs/{ids[0]}").status_code == 404
    assert client.get(f"/api/hdr/jobs/{ids[-1]}").status_code == 200


def test_publish_fsync_failure_rolls_back_result(tmp_path, monkeypatch):
    from raw_studio import hdr_jobs

    client = make_client(tmp_path)
    request = bracket(client)
    original_sync = hdr_jobs.sync_directory

    def failed_sync(path):
        if path == tmp_path:
            raise OSError("disk failed")
        original_sync(path)

    monkeypatch.setattr(hdr_jobs, "sync_directory", failed_sync)
    job = wait_job(client, client.post("/api/hdr/jobs", json=request).json()["id"])
    assert job["status"] == "failed" and job["result_id"] is None
    assert len(client.get("/api/images").json()) == 3
    assert not list(tmp_path.glob(".hdr-*"))


def test_cancelled_terminal_state_only_after_cleanup(tmp_path, monkeypatch):
    import threading

    from raw_studio import hdr_jobs

    client = make_client(tmp_path)
    request = bracket(client)
    entered, release = threading.Event(), threading.Event()
    real_cleanup = hdr_jobs.shutil.rmtree

    def slow_cleanup(path, *args, **kwargs):
        if path.name.startswith(".hdr-"):
            entered.set()
            assert release.wait(3)
        return real_cleanup(path, *args, **kwargs)

    def cancelled_merge(*args, **kwargs):
        raise hdr_jobs.Cancelled()

    monkeypatch.setattr(hdr_jobs, "merge_radiance", cancelled_merge)
    monkeypatch.setattr(hdr_jobs.shutil, "rmtree", slow_cleanup)
    try:
        response = client.post("/api/hdr/jobs", json=request)
        job_id = response.json()["id"]
        assert entered.wait(2)
        assert client.get(f"/api/hdr/jobs/{job_id}").json()["status"] not in hdr_jobs.TERMINAL
    finally:
        release.set()
    assert wait_job(client, job_id)["status"] == "cancelled"
    assert not list(tmp_path.glob(".hdr-*"))


def test_restart_removes_orphaned_work_not_originals(tmp_path):
    from uuid import uuid4

    work = tmp_path / (".hdr-" + str(uuid4()))
    work.mkdir()
    (work / "partial.npy").write_bytes(b"partial")
    keep = tmp_path / "keep"
    keep.mkdir()
    (keep / "original").write_bytes(b"untouched")
    make_client(tmp_path)
    assert not work.exists()
    assert (keep / "original").read_bytes() == b"untouched"


@pytest.mark.parametrize("offset,expected_status", [(5, "succeeded"), (45, "failed")])
def test_synthetic_api_alignment_and_overlap_rejection(tmp_path, offset, expected_status):
    import cv2

    client = make_client(tmp_path)
    rng = np.random.default_rng(123)
    scene = cv2.GaussianBlur(rng.uniform(0.04, 0.4, (128, 160, 3)).astype("f4"), (3, 3), 0)
    frames = [scene, np.roll(scene / 2, offset, axis=1)]
    ids = []
    for frame in frames:
        rgb = np.rint((1.055 * frame ** (1 / 2.4) - 0.055) * 255).astype("u1")
        stream = BytesIO()
        Image.fromarray(rgb).save(stream, "PNG")
        ids.append(upload(client, stream.getvalue()).json()["id"])
    request = {
        "image_ids": ids,
        "exposure_evs": [0, -1],
        "reference_id": ids[0],
        "align": True,
        "deghost": "reference",
    }
    response = client.post("/api/hdr/jobs", json=request)
    job = wait_job(client, response.json()["id"])
    assert job["status"] == expected_status, job
    if expected_status == "succeeded":
        record = next(r for r in client.get("/api/images").json() if r["id"] == job["result_id"])
        assert record["hdr"]["shifts"][1] == {"image_id": ids[1], "dx": -5, "dy": 0}
        master = tifffile.imread(
            BytesIO(client.get(f"/api/images/{job['result_id']}/hdr-master").content)
        )
        np.testing.assert_allclose(master, scene[:, :-5], atol=0.004)
    else:
        assert "alignment" in job["error"].lower() or "overlap" in job["error"].lower()
        assert len(client.get("/api/images").json()) == 2
    assert not list(tmp_path.glob(".hdr-*"))
