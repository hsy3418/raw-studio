"""Selective reuse: metadata-only fixtures unless explicitly marked actual RAW."""

import copy
import json
from uuid import uuid4

import pytest
from raw_studio.models import Adjustments
from raw_studio.storage import save_record
from test_api import make_client


def seed(tmp_path, *, adjustments=None, kind="original", source=None):
    record = {
        "id": str(uuid4()),
        "filename": "target.png",
        "kind": kind,
        "created_at": "2026-01-01T00:00:00Z",
        "width": 12,
        "height": 8,
        "is_raw": False,
        "adjustments": adjustments if adjustments is not None else {},
        "review": {"rating": 4, "flag": "picked"},
        "provenance": {"retained": True},
    }
    if source is not None:
        record["source"] = source
    folder = tmp_path / record["id"]
    folder.mkdir(parents=True)
    save_record(folder, record)
    (folder / "original").write_bytes(b"immutable original")
    (folder / "master.tif").write_bytes(b"immutable master")
    return record


def envelope(record, categories=None):
    expected = Adjustments.model_validate(record["adjustments"]).model_dump()
    return {
        "transfer": {
            "format": "raw-studio-edit-transfer",
            "version": 1,
            "categories": categories or {"exposure": {"exposure": 1}},
        },
        "expected_generation": record.get("source", {}).get("generation"),
        "expected_adjustments": expected,
        "base_adjustments": copy.deepcopy(expected),
    }


@pytest.mark.parametrize(
    "malformation",
    [
        {"format": "other"},
        {"version": 2},
        {"version": True},
        {"version": "1"},
        {"extra": 1},
        {"categories": {}},
        {"categories": {"unknown": {"exposure": 1}}},
        {"categories": {"light": {"contrast": 10}}},
        {"categories": {"exposure": {"exposure": True}}},
        {"categories": {"exposure": {"exposure": "1"}}},
        {"categories": {"exposure": {"exposure": 5}}},
        {"categories": {"exposure": {"exposure": 1, "contrast": 2}}},
        {"categories": {"frame": {"frame": {"rotation": 90}}}},
        {"categories": {"detail": {"detail": {"luminance": 2}}}},
        {"categories": {"lens": {"lens": {"profile": None}}}},
        {"categories": {"curve": {"curve": [{"x": 0, "y": False}, {"x": 1, "y": 1}]}}},
        {"categories": {"curve": {"curve": [{"x": 0, "y": 0}, {"x": 0, "y": 1}]}}},
    ],
)
def test_strict_transfer_rejects_malformed_without_mutation(tmp_path, malformation):
    record = seed(tmp_path)
    client = make_client(tmp_path)
    body = envelope(record)
    body["transfer"].update(malformation)
    path = tmp_path / record["id"] / "metadata.json"
    before = path.read_bytes()
    response = client.post(f"/api/images/{record['id']}/apply-edits", json=body)
    assert response.status_code == 422, response.text
    assert path.read_bytes() == before


@pytest.mark.parametrize("category", ["hdr", "lens"])
@pytest.mark.parametrize("kind", ["original", "focus", "noise"])
def test_inapplicable_category_is_not_silently_dropped(tmp_path, category, kind):
    record = seed(tmp_path, kind=kind)
    group = (
        {"tone_mapping": "none", "hdr_white_point": 4}
        if category == "hdr"
        else {"lens": {"profile": "missing", "distortion": True, "vignetting": False, "tca": False}}
    )
    client = make_client(tmp_path)
    body = envelope(record, {category: group})
    path = tmp_path / record["id"] / "metadata.json"
    before = path.read_bytes()
    response = client.post(f"/api/images/{record['id']}/apply-edits", json=body)
    assert response.status_code == 422, response.text
    assert path.read_bytes() == before


@pytest.mark.parametrize("stage", ["file", "directory"])
def test_persistence_failure_is_uncertain_not_false_rollback(tmp_path, monkeypatch, stage):
    from raw_studio import storage as module

    record = seed(tmp_path)
    client = make_client(tmp_path)
    url = f"/api/images/{record['id']}"
    body = envelope(record)

    def fail(*args):
        raise OSError("injected fsync failure")

    with monkeypatch.context() as m:
        m.setattr(
            module if stage == "directory" else module.os,
            "sync_directory" if stage == "directory" else "fsync",
            fail,
        )
        response = client.post(url + "/apply-edits", json=body)
    assert response.status_code == 500, response.text
    assert "uncertain" in response.json()["detail"].lower()
    visible = client.get(url).json()
    assert visible["adjustments"]["exposure"] == (1 if stage == "directory" else 0)
    assert not (tmp_path / record["id"] / "metadata.tmp").exists()
    # A guarded, explicit re-save can establish durability; mere visibility cannot.
    durable = client.put(
        url + "/adjustments",
        json={
            "adjustments": visible["adjustments"],
            "expected_generation": None,
            "expected_adjustments": visible["adjustments"],
        },
    )
    assert durable.status_code == 200


@pytest.mark.parametrize("field", ["base_adjustments", "expected_adjustments"])
def test_live_snapshots_reject_numeric_bools(tmp_path, field):
    record = seed(tmp_path)
    body = envelope(record)
    body[field]["exposure"] = True
    response = make_client(tmp_path).post(f"/api/images/{record['id']}/apply-edits", json=body)
    assert response.status_code == 422


def test_disabled_but_unknown_lens_profile_is_not_portable(tmp_path):
    record = seed(tmp_path, kind="focus")
    body = envelope(
        record,
        {
            "lens": {
                "lens": {
                    "profile": "not-installed",
                    "distortion": False,
                    "vignetting": False,
                    "tca": False,
                }
            }
        },
    )
    response = make_client(tmp_path).post(f"/api/images/{record['id']}/apply-edits", json=body)
    assert response.status_code == 422


def test_real_pinned_lens_applicability_and_each_enabled_capability(tmp_path):
    record = seed(tmp_path)
    record["lens_metadata"] = {
        "make": "Canon",
        "camera": "Canon EOS 5D Mark III",
        "lens": "EF24-105mm f/4L IS USM",
        "focal_length": 35,
        "aperture": 4,
        "orientation": 1,
    }
    save_record(tmp_path / record["id"], record)
    client = make_client(tmp_path)
    url = f"/api/images/{record['id']}"
    profiles = client.get(url + "/lens-profiles").json()
    profile = profiles["matched_profile"]
    assert profile is not None
    lens = {"profile": profile, "distortion": True, "vignetting": True, "tca": True}
    response = client.post(url + "/apply-edits", json=envelope(record, {"lens": {"lens": lens}}))
    assert response.status_code == 200, response.text
    assert response.json()["image"]["adjustments"]["lens"] == lens
    target = seed(tmp_path)
    target["lens_metadata"] = {**record["lens_metadata"], "aperture": None}
    save_record(tmp_path / target["id"], target)
    response = client.post(
        f"/api/images/{target['id']}/apply-edits", json=envelope(target, {"lens": {"lens": lens}})
    )
    assert response.status_code == 422
    assert "vignetting" in response.json()["detail"]


def test_guarded_save_directory_fsync_failure_reports_uncertainty(tmp_path, monkeypatch):
    from raw_studio import storage as module

    record = seed(tmp_path)
    client = make_client(tmp_path)

    def fail(path):
        raise OSError("injected directory sync")

    with monkeypatch.context() as m:
        m.setattr(module, "sync_directory", fail)
        response = client.put(
            f"/api/images/{record['id']}/adjustments",
            json={
                "adjustments": {"exposure": 2},
                "expected_generation": None,
                "expected_adjustments": {},
            },
        )
    assert response.status_code == 500
    assert "uncertain" in response.json()["detail"].lower()
    assert client.get(f"/api/images/{record['id']}").json()["adjustments"]["exposure"] == 2


def test_noop_semantic_equality_preserves_bytes_and_timestamp(tmp_path):
    record = seed(tmp_path, adjustments={"exposure": 1})
    client = make_client(tmp_path)
    body = envelope(record)
    path = tmp_path / record["id"] / "metadata.json"
    before = path.read_bytes(), path.stat().st_mtime_ns
    response = client.post(f"/api/images/{record['id']}/apply-edits", json=body)
    assert response.status_code == 200, response.text
    assert response.json()["changed"] is False
    assert (path.read_bytes(), path.stat().st_mtime_ns) == before


def test_guarded_put_cas_and_legacy_compatibility(tmp_path):
    record = seed(tmp_path)
    client = make_client(tmp_path)
    url = f"/api/images/{record['id']}/adjustments"
    body = envelope(record)
    guarded = {
        "adjustments": {"exposure": 2},
        "expected_generation": None,
        "expected_adjustments": body["expected_adjustments"],
    }
    response = client.put(url, json=guarded)
    assert response.status_code == 200, response.text
    assert response.json()["adjustments"]["exposure"] == 2
    assert client.put(url, json=guarded).status_code == 409
    assert client.put(url, json={"exposure": 3}).status_code == 200
    guarded["expected_adjustments"] = {"exposure": 3}
    guarded["expected_generation"] = "replaced"
    assert client.put(url, json=guarded).status_code == 409
    del guarded["expected_generation"]
    assert client.put(url, json=guarded).status_code == 422


def test_exact_target_metadata_get_never_decodes_or_rewrites(tmp_path, monkeypatch):
    from raw_studio import app as module

    record = seed(tmp_path, source={"kind": "linked", "generation": "g"})

    def forbidden(*args, **kwargs):
        pytest.fail("Metadata GET must not decode or validate the source")

    monkeypatch.setattr(module, "decode", forbidden)
    monkeypatch.setattr(module, "source_context", forbidden)
    path = tmp_path / record["id"] / "metadata.json"
    before = path.read_bytes()
    client = make_client(tmp_path)
    response = client.get(f"/api/images/{record['id']}")
    assert response.status_code == 200, response.text
    assert response.json() == {**record, "adjustments": Adjustments().model_dump()}
    assert response.headers.get("cache-control") == "no-store"
    assert path.read_bytes() == before
    assert client.get(f"/api/images/{uuid4()}").status_code == 404


@pytest.mark.parametrize("difference", ["settings", "generation"])
def test_apply_conflict_never_writes(tmp_path, difference):
    record = seed(tmp_path, source={"kind": "linked", "generation": "new"})
    client = make_client(tmp_path)
    body = envelope(record)
    if difference == "settings":
        body["expected_adjustments"]["gamma"] = 2
    else:
        body["expected_generation"] = "old"
    path = tmp_path / record["id"] / "metadata.json"
    before = path.read_bytes()
    response = client.post(f"/api/images/{record['id']}/apply-edits", json=body)
    assert response.status_code == 409, response.text
    assert path.read_bytes() == before


def test_apply_single_target_keeps_dirty_base_and_sparse_unselected(tmp_path):
    record = seed(tmp_path, adjustments={"contrast": 12})
    client = make_client(tmp_path)
    body = envelope(record)
    body["base_adjustments"]["saturation"] = 13
    response = client.post(f"/api/images/{record['id']}/apply-edits", json=body)
    assert response.status_code == 200, response.text
    assert response.json()["changed"] is True
    result = response.json()["image"]
    assert result["adjustments"]["exposure"] == 1
    assert result["adjustments"]["saturation"] == 13
    assert result["adjustments"]["contrast"] == 12
    raw = json.loads((tmp_path / record["id"] / "metadata.json").read_text())
    assert raw["adjustments"] == {"contrast": 12, "exposure": 1, "saturation": 13}
    assert {k: v for k, v in raw.items() if k != "adjustments"} == {
        k: v for k, v in record.items() if k != "adjustments"
    }
    assert (tmp_path / record["id"] / "original").read_bytes() == b"immutable original"
    assert (tmp_path / record["id"] / "master.tif").read_bytes() == b"immutable master"


def test_actual_supplied_cr2_transfer_small_preview_preserves_original(tmp_path):
    import base64
    import hashlib
    from io import BytesIO
    from pathlib import Path

    import numpy as np
    from PIL import Image
    from test_api import upload

    fixture = Path(__file__).resolve().parents[2] / "test-data/cr2/single/1P5A4470.CR2"
    if not fixture.exists():
        pytest.skip("Supplied Canon CR2 is not installed")
    original = fixture.read_bytes()
    digest = hashlib.sha256(original).hexdigest()
    client = make_client(tmp_path)
    response = upload(client, original, fixture.name)
    assert response.status_code == 201, response.text
    record = response.json()
    url = f"/api/images/{record['id']}"
    try:
        before = client.post(url + "/preview", json=record["adjustments"])
        frame = Adjustments.model_validate(
            {"frame": {"crop": {"x": 0.2, "y": 0.2, "width": 0.2, "height": 0.2}}}
        ).model_dump()["frame"]
        body = envelope(record, {"exposure": {"exposure": 1}, "frame": {"frame": frame}})
        result = client.post(url + "/apply-edits", json=body)
        assert result.status_code == 200, result.text
        settings = result.json()["image"]["adjustments"]
        after = client.post(url + "/preview", json=settings)
        assert before.status_code == after.status_code == 200

        def pixels(response):
            return np.asarray(
                Image.open(BytesIO(base64.b64decode(response.json()["image"].split(",")[1])))
            )

        plain, edited = pixels(before), pixels(after)
        assert edited.shape[0] < plain.shape[0] and edited.shape[1] < plain.shape[1]
        assert float(edited.mean()) != float(plain.mean())
        assert client.get(url).json()["adjustments"] == settings
        assert (
            hashlib.sha256((tmp_path / record["id"] / "original").read_bytes()).hexdigest()
            == digest
        )
        assert hashlib.sha256(fixture.read_bytes()).hexdigest() == digest
        print(
            {
                "fixture": fixture.name,
                "source": [record["width"], record["height"]],
                "before_preview": list(plain.shape),
                "after_preview": list(edited.shape),
                "original_sha256": digest,
            }
        )
    finally:
        client.app.state.source_cache.discard(remove=True)
        assert client.delete(url).status_code == 204


@pytest.mark.parametrize(
    "field", ["transfer", "expected_generation", "expected_adjustments", "base_adjustments"]
)
def test_apply_requires_every_envelope_field(tmp_path, field):
    record = seed(tmp_path)
    body = envelope(record)
    del body[field]
    assert (
        make_client(tmp_path).post(f"/api/images/{record['id']}/apply-edits", json=body).status_code
        == 422
    )


def test_apply_and_guarded_save_hold_metadata_locks(tmp_path, monkeypatch):
    from raw_studio import app as module
    from raw_studio.storage import image_lock

    record = seed(tmp_path)
    client = make_client(tmp_path)
    original_load, original_save = module.load_record, module.save_record

    def locked_load(folder, **kwargs):
        assert module.HEAVY_LOCK.locked() and image_lock(folder).locked()
        return original_load(folder, **kwargs)

    def locked_save(folder, value):
        assert module.HEAVY_LOCK.locked() and image_lock(folder).locked()
        return original_save(folder, value)

    monkeypatch.setattr(module, "load_record", locked_load)
    monkeypatch.setattr(module, "save_record", locked_save)
    response = client.post(f"/api/images/{record['id']}/apply-edits", json=envelope(record))
    assert response.status_code == 200
    settings = response.json()["image"]["adjustments"]
    assert (
        client.put(
            f"/api/images/{record['id']}/adjustments",
            json={
                "adjustments": settings,
                "expected_generation": None,
                "expected_adjustments": settings,
            },
        ).status_code
        == 200
    )


def test_concurrent_deletion_never_recreates_target(tmp_path, monkeypatch):
    import shutil
    from concurrent.futures import ThreadPoolExecutor
    from contextlib import contextmanager
    from threading import Event

    from raw_studio import app as module

    record = seed(tmp_path)
    client = make_client(tmp_path)
    folder = tmp_path / record["id"]
    entered, release = Event(), Event()
    real_lock = module.image_lock

    @contextmanager
    def delayed_lock(path):
        entered.set()
        assert release.wait(5)
        with real_lock(path):
            yield

    monkeypatch.setattr(module, "image_lock", delayed_lock)
    with ThreadPoolExecutor(1) as pool:
        pending = pool.submit(
            client.post, f"/api/images/{record['id']}/apply-edits", json=envelope(record)
        )
        assert entered.wait(5)
        with real_lock(folder):
            shutil.rmtree(folder)
        release.set()
        assert pending.result(5).status_code == 404
    assert not folder.exists()


def test_independent_targets_continue_after_conflict_and_missing(tmp_path):
    client = make_client(tmp_path)
    records = [seed(tmp_path) for _ in range(3)]
    bodies = [envelope(record) for record in records]
    bodies[0]["expected_generation"] = "stale"
    import shutil

    shutil.rmtree(tmp_path / records[1]["id"])
    outcomes = [
        client.post(f"/api/images/{r['id']}/apply-edits", json=b).status_code
        for r, b in zip(records, bodies)
    ]
    assert outcomes == [409, 404, 200]
    assert client.get(f"/api/images/{records[0]['id']}").json()["adjustments"]["exposure"] == 0
    assert client.get(f"/api/images/{records[2]['id']}").json()["adjustments"]["exposure"] == 1


def test_all_complete_categories_roundtrip_on_hdr(tmp_path):
    from raw_studio.edit_transfer import CATEGORY_FIELDS

    record = seed(tmp_path, kind="hdr")
    settings = Adjustments(
        exposure=2, frame={"rotation": 90, "crop": {"width": 0.5}}, tone_mapping="reinhard"
    ).model_dump()
    groups = {
        name: {key: settings[key] for key in fields} for name, fields in CATEGORY_FIELDS.items()
    }
    client = make_client(tmp_path)
    response = client.post(f"/api/images/{record['id']}/apply-edits", json=envelope(record, groups))
    assert response.status_code == 200, response.text
    assert response.json()["image"]["adjustments"] == settings


@pytest.mark.parametrize("value", [float("nan"), float("inf"), -float("inf")])
def test_nonfinite_transfer_is_422_not_serialization_error(tmp_path, value):
    record = seed(tmp_path)
    body = envelope(record, {"exposure": {"exposure": value}})
    response = make_client(tmp_path).post(
        f"/api/images/{record['id']}/apply-edits",
        content=json.dumps(body),
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 422
