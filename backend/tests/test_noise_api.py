"""Real worker/API integration with explicitly SYNTHETIC noise brackets."""

import hashlib
import time
from io import BytesIO

import numpy as np
import pytest
import tifffile
from PIL import Image
from test_api import make_client, upload
from test_noise import burst


def bracket(client):
    _, frames = burst(2)
    ids = []
    for index, linear in enumerate(frames):
        srgb = np.where(linear <= 0.0031308, 12.92 * linear, 1.055 * linear ** (1 / 2.4) - 0.055)
        stream = BytesIO()
        Image.fromarray(np.rint(srgb * 255).astype("u1")).save(stream, "PNG")
        response = upload(client, stream.getvalue(), f"noise-{index}.png")
        assert response.status_code == 201
        ids.append(response.json()["id"])
    return {"image_ids": ids, "reference_id": ids[0], "align": False}


def wait_job(client, job_id):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        response = client.get(f"/api/noise/jobs/{job_id}")
        assert response.status_code == 200, response.text
        job = response.json()
        assert 0 <= job["progress"] <= 1
        if job["status"] in {"succeeded", "failed", "cancelled"}:
            return job
        time.sleep(0.01)
    raise AssertionError("Focus job timeout")


def test_noise_master_edit_export_reload_and_preserved_originals(tmp_path):
    client = make_client(tmp_path)
    request = bracket(client)
    source = request["image_ids"][0]
    # Actual worker must ignore visual source framing as well as tonal edits.
    edits = {
        "exposure": -3,
        "frame": {
            "rotation": 90,
            "flip_horizontal": True,
            "straighten": 15,
            "crop": {"x": 0.2, "y": 0.1, "width": 0.5, "height": 0.6},
        },
    }
    assert client.put(f"/api/images/{source}/adjustments", json=edits).status_code == 200
    before = {
        p: hashlib.sha256(p.read_bytes()).hexdigest()
        for i in request["image_ids"]
        for p in (tmp_path / i).iterdir()
    }
    response = client.post("/api/noise/jobs", json=request)
    assert response.status_code == 202, response.text
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded", job
    result = next(r for r in client.get("/api/images").json() if r["id"] == job["result_id"])
    assert result["kind"] == "noise" and result["is_raw"] is False
    assert result["filename"].endswith(".noise.tif")
    assert result["noise"]["image_ids"] == request["image_ids"]
    assert result["noise"]["reference_id"] == request["reference_id"]
    assert result["noise"]["algorithm"] and result["noise"]["warnings"]
    assert len(result["noise"]["alignment"]["transforms"]) == 2
    assert result["adjustments"]["tone_mapping"] == "none"
    url = f"/api/images/{result['id']}"
    response = client.get(url + "/noise-master")
    assert response.status_code == 200
    master_bytes = response.content
    pixels = tifffile.imread(BytesIO(master_bytes))
    assert pixels.dtype == np.float32 and pixels.shape == (192, 224, 3)
    assert np.isfinite(pixels).all()
    from raw_studio.imaging import decode
    from raw_studio.noise import merge_noise

    originals = [decode(tmp_path / i / "original") for i in request["image_ids"]]
    expected = merge_noise(originals, 0, tmp_path / "expected.npy")
    np.testing.assert_allclose(pixels, expected, atol=1e-7)
    preview = client.post(url + "/preview", json={})
    assert preview.status_code == 200 and preview.json()["width"] == 224
    assert client.put(url + "/adjustments", json={"exposure": -1}).status_code == 200
    reloaded = make_client(tmp_path)
    restored = next(r for r in reloaded.get("/api/images").json() if r["id"] == result["id"])
    assert restored["adjustments"]["exposure"] == -1
    for format in ["jpeg", "png"]:
        exported = reloaded.post(
            url + "/export", json={"format": format, "adjustments": {"exposure": -1}}
        )
        assert exported.status_code == 200, exported.text[:80]
        image = Image.open(BytesIO(exported.content))
        assert image.size == (224, 192) and image.format.lower() == format
    assert reloaded.get(url + "/noise-master").content == master_bytes
    assert reloaded.get(url + "/hdr-master").status_code == 400
    for path, digest in before.items():
        assert hashlib.sha256(path.read_bytes()).hexdigest() == digest
    assert not list(tmp_path.glob(".noise-*"))
    assert reloaded.delete(url).status_code == 204
    assert not (tmp_path / result["id"]).exists()


@pytest.mark.parametrize("active_mode", ["noise", "focus", "hdr"])
def test_cross_mode_busy_is_prompt_status_cancel_and_delete_remain_responsive(
    tmp_path, monkeypatch, active_mode
):
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from raw_studio import focus_jobs, hdr_jobs, noise_jobs
    from test_focus_api import wait_job as wait_focus
    from test_hdr_api import wait_job as wait_hdr

    client = make_client(tmp_path)
    request = bracket(client)
    hdr_request = {**request, "exposure_evs": [0, 1], "deghost": "off"}
    requests = {"noise": request, "focus": request, "hdr": hdr_request}
    module = {"noise": noise_jobs, "focus": focus_jobs, "hdr": hdr_jobs}[active_mode]
    entered, release = threading.Event(), threading.Event()
    original_decode = module.decode

    def paused(*args, **kwargs):
        entered.set()
        assert release.wait(5)
        return original_decode(*args, **kwargs)

    monkeypatch.setattr(module, "decode", paused)
    job_id = client.post(f"/api/{active_mode}/jobs", json=requests[active_mode]).json()["id"]
    assert entered.wait(2)
    with ThreadPoolExecutor() as pool:
        try:
            for other, payload in requests.items():
                pending = pool.submit(client.post, f"/api/{other}/jobs", json=payload)
                rejected = pending.result(timeout=0.5)
                assert rejected.status_code == 409
                assert "noise" in rejected.json()["detail"].lower()
            assert client.get(f"/api/{active_mode}/jobs/{job_id}").json()["status"] == "running"
            cancel = client.post(f"/api/{active_mode}/jobs/{job_id}/cancel").json()
            assert "waiting" in cancel["stage"].lower()
            deletion = pool.submit(client.delete, f"/api/images/{request['image_ids'][0]}")
            assert deletion.result(timeout=0.5).status_code == 409
        finally:
            client.post(f"/api/{active_mode}/jobs/{job_id}/cancel")
            release.set()
    waiter = {"noise": wait_job, "focus": wait_focus, "hdr": wait_hdr}[active_mode]
    assert waiter(client, job_id)["status"] == "cancelled"
    assert not list(tmp_path.glob(f".{active_mode}-*"))
    assert len(client.get("/api/images").json()) == 2


@pytest.mark.parametrize("field", ["seconds", "iso", "aperture"])
def test_quantitative_capture_exposure_mismatch_rejected(tmp_path, field):
    from test_hdr_metadata import exif_image

    client = make_client(tmp_path)
    values = {"seconds": 0.01, "iso": 100, "aperture": 4}
    first = upload(client, exif_image(**values), "a.jpg").json()["id"]
    values[field] *= 2
    second = upload(client, exif_image(**values), "b.jpg").json()["id"]
    response = client.post(
        "/api/noise/jobs",
        json={"image_ids": [first, second], "reference_id": first, "align": False},
    )
    assert response.status_code == 202
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "failed" and "exposure" in job["error"].lower(), job
    assert not list(tmp_path.glob(".noise-*"))
    assert len(client.get("/api/images").json()) == 2


@pytest.mark.parametrize(
    "case", ["one", "thirteen", "duplicate", "reference", "missing", "bool", "uuid", "ev"]
)
def test_noise_request_validation(tmp_path, case):
    from uuid import uuid4

    client = make_client(tmp_path)
    request = bracket(client)
    ids = request["image_ids"]
    changes = {
        "one": {"image_ids": ids[:1]},
        "thirteen": {"image_ids": [str(uuid4()) for _ in range(13)]},
        "duplicate": {"image_ids": [ids[0], ids[0]]},
        "reference": {"reference_id": str(uuid4())},
        "missing": {},
        "bool": {"align": "false"},
        "uuid": {"image_ids": ["../../secret", ids[1]]},
        "ev": {"exposure_evs": [0, 1]},
    }
    request.update(changes[case])
    if case == "missing":
        del request["align"]
    response = client.post("/api/noise/jobs", json=request)
    assert response.status_code == 422
    if case in {"duplicate", "reference"}:
        assert "Noise" in response.text


@pytest.mark.parametrize(
    "case,status",
    [
        ("missing", 404),
        ("derived", 400),
        ("dimensions", 400),
        ("pixels", 413),
        ("edge", 413),
        ("disk", 413),
    ],
)
def test_invalid_sources_and_resource_budgets_release_admission(
    tmp_path, monkeypatch, case, status
):
    from collections import namedtuple
    from uuid import uuid4

    from raw_studio import hdr_jobs
    from raw_studio.storage import load_record, save_record

    client = make_client(tmp_path)
    request = bracket(client)
    valid = {**request, "image_ids": list(request["image_ids"])}
    if case == "missing":
        request["image_ids"][1] = str(uuid4())
    elif case == "disk":
        usage = namedtuple("usage", "total used free")
        monkeypatch.setattr(hdr_jobs.shutil, "disk_usage", lambda _: usage(100, 99, 1))
    else:
        for index, image_id in enumerate(request["image_ids"]):
            record = load_record(tmp_path / image_id)
            if case == "derived":
                record["kind"] = "noise"
            elif case == "dimensions" and index == 0:
                record["width"] += 1
            elif case == "pixels":
                record["width"], record["height"] = 10000, 10000
            elif case == "edge":
                record["width"], record["height"] = 40000, 1
            save_record(tmp_path / image_id, record)
    response = client.post("/api/noise/jobs", json=request)
    assert response.status_code == status, response.text
    assert not client.app.state.noise_jobs.admission.locked()
    assert not list(tmp_path.glob(".noise-*"))
    # Unknown jobs and wrong master types are honest, path-safe errors.
    assert client.get(f"/api/noise/jobs/{uuid4()}").status_code == 404
    assert client.post(f"/api/noise/jobs/{uuid4()}/cancel").status_code == 404
    if case == "missing":
        assert client.get(f"/api/images/{valid['image_ids'][0]}/noise-master").status_code == 400


@pytest.mark.parametrize("failure", ["merge", "publish", "nonfinite", "decode_shape", "alignment"])
def test_worker_failure_cleans_all_partials_and_can_recover(tmp_path, monkeypatch, failure):
    from raw_studio import noise_jobs

    client = make_client(tmp_path)
    request = bracket(client)
    with monkeypatch.context() as m:
        if failure == "merge":
            native = noise_jobs.merge_noise

            def fail(*args, **kwargs):
                native(*args, **kwargs)
                raise OSError(f"PRIVATE {tmp_path}")

            m.setattr(noise_jobs, "merge_noise", fail)
        elif failure == "publish":
            native = noise_jobs.sync_directory

            def fail(path):
                if path == tmp_path:
                    raise OSError("PRIVATE fsync failed")
                native(path)

            m.setattr(noise_jobs, "sync_directory", fail)
        elif failure in {"nonfinite", "decode_shape"}:
            native = noise_jobs.decode

            def fail(*args, **kwargs):
                decoded = native(*args, **kwargs)
                if failure == "nonfinite":
                    decoded[0, 0, 0] = np.nan
                else:
                    decoded = decoded[:-1]
                return decoded

            m.setattr(noise_jobs, "decode", fail)
        else:
            # Flat rendered sources must fail confidence checks with alignment on.
            native = noise_jobs.decode

            def fail(*args, **kwargs):
                decoded = native(*args, **kwargs)
                decoded[:] = 0.4
                return decoded

            m.setattr(noise_jobs, "decode", fail)
            request["align"] = True
        response = client.post("/api/noise/jobs", json=request)
        assert response.status_code == 202
        job = wait_job(client, response.json()["id"])
        assert job["status"] == "failed" and job["result_id"] is None, job
        assert "PRIVATE" not in job["error"] and str(tmp_path) not in job["error"]
    assert len(client.get("/api/images").json()) == 2
    assert not list(tmp_path.glob(".noise-*"))
    assert not client.app.state.noise_jobs.admission.locked()
    request["align"] = False
    job = wait_job(client, client.post("/api/noise/jobs", json=request).json()["id"])
    assert job["status"] == "succeeded", job


def test_restart_cleans_only_uuid_noise_work_and_jobs_expire(tmp_path):
    from uuid import uuid4

    work = tmp_path / (".noise-" + str(uuid4()))
    work.mkdir()
    (work / "partial").write_bytes(b"partial")
    keep = tmp_path / ".noise-not-a-job"
    keep.mkdir()
    (keep / "original").write_bytes(b"preserved")
    client = make_client(tmp_path)
    assert not work.exists()
    assert (keep / "original").read_bytes() == b"preserved"
    request = bracket(client)
    job = wait_job(client, client.post("/api/noise/jobs", json=request).json()["id"])
    assert job["status"] == "succeeded"
    reloaded = make_client(tmp_path)
    assert reloaded.get(f"/api/noise/jobs/{job['id']}").status_code == 404
    assert len(reloaded.get("/api/images").json()) == 3


@pytest.mark.parametrize("first", ["hdr", "focus", "noise"])
def test_shared_reservation_is_exclusive_during_validation_race(tmp_path, first):
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from raw_studio.app import HEAVY_LOCK
    from test_focus_api import wait_job as wait_focus
    from test_hdr_api import wait_job as wait_hdr

    client = make_client(tmp_path)
    noise = bracket(client)
    requests = {
        "noise": noise,
        "focus": noise,
        "hdr": {**noise, "exposure_evs": [0, 1], "deghost": "off"},
    }
    other = "hdr" if first == "noise" else "noise"
    # Hold heavy lock BEFORE submission to reproduce the queued-validation race,
    # not just two already-running jobs. Admission must be reserved first.
    with ThreadPoolExecutor() as pool:
        HEAVY_LOCK.acquire()
        try:
            pending = pool.submit(client.post, f"/api/{first}/jobs", json=requests[first])
            deadline = time.monotonic() + 2
            while (
                not client.app.state.noise_jobs.admission.locked() and time.monotonic() < deadline
            ):
                threading.Event().wait(0.001)
            assert client.app.state.noise_jobs.admission.locked()
            rejected = pool.submit(client.post, f"/api/{other}/jobs", json=requests[other])
            assert rejected.result(timeout=0.5).status_code == 409
            deleting = pool.submit(client.delete, f"/api/images/{noise['image_ids'][0]}")
            assert deleting.result(timeout=0.5).status_code == 409
        finally:
            HEAVY_LOCK.release()
        response = pending.result(timeout=2)
    assert response.status_code == 202
    waiter = {"noise": wait_job, "focus": wait_focus, "hdr": wait_hdr}[first]
    assert waiter(client, response.json()["id"])["status"] == "succeeded"


def test_real_alignment_job_publishes_cropped_provenance(tmp_path):
    import cv2

    client = make_client(tmp_path)
    rng = np.random.default_rng(990)
    frame = cv2.GaussianBlur(rng.uniform(0.1, 0.8, (384, 480, 3)).astype("f4"), (3, 3), 0.7)
    moved = cv2.warpAffine(frame, np.array([[1.02, 0, -2], [0, 1.02, -4]], "f4"), (480, 384))
    ids = []
    for linear in (frame, moved):
        rgb = np.where(linear <= 0.0031308, 12.92 * linear, 1.055 * linear ** (1 / 2.4) - 0.055)
        stream = BytesIO()
        Image.fromarray(np.rint(rgb * 255).astype("u1")).save(stream, "PNG")
        ids.append(upload(client, stream.getvalue(), "synthetic-breathing.png").json()["id"])
    response = client.post(
        "/api/noise/jobs", json={"image_ids": ids, "reference_id": ids[0], "align": True}
    )
    assert response.status_code == 202
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "succeeded", job
    record = next(r for r in client.get("/api/images").json() if r["id"] == job["result_id"])
    alignment = record["noise"]["alignment"]
    assert "SIFT" in alignment["method"]
    assert alignment["transforms"][1]["scale"] == pytest.approx(1 / 1.02, abs=0.002)
    master = tifffile.imread(tmp_path / record["id"] / "master.tif")
    assert master.shape == (record["height"], record["width"], 3)
    assert alignment["crop"]["width"] == record["width"]
    assert master.min() > 0.07
    assert not list(tmp_path.glob(".noise-*"))


def test_cancel_at_fusion_tile_boundary_does_not_publish(tmp_path, monkeypatch):
    import threading

    from raw_studio import noise_jobs

    client = make_client(tmp_path)
    request = bracket(client)
    entered, release = threading.Event(), threading.Event()
    native = noise_jobs.merge_noise

    def paused(frames, reference, output, check):
        calls = 0

        def boundary():
            nonlocal calls
            calls += 1
            if calls == 2:
                entered.set()
                assert release.wait(3)
            check()

        return native(frames, reference, output, boundary, tile_rows=31)

    monkeypatch.setattr(noise_jobs, "merge_noise", paused)
    response = client.post("/api/noise/jobs", json=request)
    job_id = response.json()["id"]
    try:
        assert entered.wait(2)
        started = time.monotonic()
        cancel = client.post(f"/api/noise/jobs/{job_id}/cancel").json()
        assert "waiting" in cancel["stage"].lower()
        assert time.monotonic() - started < 0.5
    finally:
        release.set()
    assert wait_job(client, job_id)["status"] == "cancelled"
    assert len(client.get("/api/images").json()) == 2
    assert not list(tmp_path.glob(".noise-*"))
