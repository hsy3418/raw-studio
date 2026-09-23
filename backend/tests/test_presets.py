"""Preset lifecycle through HTTP, using real bounded local files."""

import json
from uuid import UUID, uuid4

import pytest
from test_api import make_client


def portable(name="Landscape"):
    return {
        "format": "raw-studio-preset",
        "version": 1,
        "name": name,
        "transfer": {
            "format": "raw-studio-edit-transfer",
            "version": 1,
            "categories": {"exposure": {"exposure": 1}},
        },
    }


@pytest.mark.parametrize("name", ["a\nb", "a\x00b", "\x7fb", "a\x85b", "a\u202eb", "\ud800"])
def test_names_reject_controls_and_invalid_unicode(tmp_path, name):
    client = make_client(tmp_path)
    response = client.post(
        "/api/presets",
        content=json.dumps(portable(name)),
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 422, response.text
    assert client.get("/api/presets").json() == {"presets": [], "errors": []}


@pytest.mark.parametrize("stage", ["file", "directory"])
def test_atomic_preset_publication_fsync_failure(tmp_path, monkeypatch, stage):
    import os
    import stat

    client = make_client(tmp_path)
    original = client.post("/api/presets", json=portable()).json()
    url = f"/api/presets/{original['id']}"
    path = tmp_path / ".presets" / (original["id"] + ".json")
    before = path.read_bytes()
    actual_fsync = os.fsync
    calls = []

    def fsync(fd):
        kind = "directory" if stat.S_ISDIR(os.fstat(fd).st_mode) else "file"
        calls.append(kind)
        if kind == stage:
            raise OSError("injected persistence failure")
        return actual_fsync(fd)

    with monkeypatch.context() as m:
        m.setattr(os, "fsync", fsync)
        response = client.patch(url, json={"name": "Changed", "expected_revision": 1})
    assert response.status_code == 500, response.text
    assert "uncertain" in response.json()["detail"].lower()
    assert calls == (["file"] if stage == "file" else ["file", "directory"])
    if stage == "file":
        assert path.read_bytes() == before
    else:
        assert client.get(url + "/export").json()["name"] == "Changed"
    assert sorted(p.name for p in (tmp_path / ".presets").iterdir()) == [path.name]


@pytest.mark.parametrize("stage", ["file", "directory", "staging_unlink"])
def test_create_preset_publication_failure_reports_visible_outcome(tmp_path, monkeypatch, stage):
    import os
    import stat

    client = make_client(tmp_path)
    # GET is read-only and does not create .presets; initialize through real CRUD
    # so directory-fsync injection reaches publication, not directory creation.
    initial = client.post("/api/presets", json=portable("Initialize")).json()
    assert client.delete(f"/api/presets/{initial['id']}?expected_revision=1").status_code == 204
    actual_fsync, actual_unlink = os.fsync, os.unlink
    failed = False

    def fsync(fd):
        nonlocal failed
        kind = "directory" if stat.S_ISDIR(os.fstat(fd).st_mode) else "file"
        if kind == stage:
            failed = True
            raise OSError("injected create persistence failure")
        return actual_fsync(fd)

    def unlink(name, *args, **kwargs):
        nonlocal failed
        if stage == "staging_unlink" and name == ".staging" and not failed:
            failed = True
            raise OSError("injected post-link cleanup failure")
        return actual_unlink(name, *args, **kwargs)

    with monkeypatch.context() as m:
        m.setattr(os, "fsync", fsync)
        m.setattr(os, "unlink", unlink)
        response = client.post("/api/presets", json=portable("Create failure"))
    assert failed
    assert response.status_code == 500, response.text
    assert "uncertain" in response.json()["detail"].lower()
    result = client.get("/api/presets").json()
    assert result["errors"] == []
    assert len(result["presets"]) == (0 if stage == "file" else 1)
    for record in result["presets"]:
        assert record["name"] == "Create failure"
        assert client.get(f"/api/presets/{record['id']}/export").json() == portable("Create failure")
    assert sorted(p.name for p in (tmp_path / ".presets").iterdir()) == sorted(
        record["id"] + ".json" for record in result["presets"]
    )


@pytest.mark.parametrize(
    "corruption",
    [
        "json",
        "schema",
        "version",
        "identity",
        "revision",
        "timestamp",
        "oversize",
        "symlink",
        "directory",
    ],
)
def test_corrupt_record_diagnostics_do_not_hide_good_presets(tmp_path, corruption):
    client = make_client(tmp_path)
    good = client.post("/api/presets", json=portable()).json()
    bad = client.post("/api/presets", json=portable("bad")).json()
    path = tmp_path / ".presets" / (bad["id"] + ".json")
    if corruption == "json":
        path.write_text("{")
    elif corruption == "oversize":
        path.write_bytes(b" " * (64 * 1024 + 1))
    elif corruption == "symlink":
        path.unlink()
        outside = tmp_path / "private.json"
        outside.write_text(json.dumps(bad))
        path.symlink_to(outside)
    elif corruption == "directory":
        path.unlink()
        path.mkdir()
    else:
        if corruption == "schema":
            bad["transfer"]["categories"]["exposure"]["surprise"] = 1
        elif corruption == "version":
            bad["version"] = 2
        elif corruption == "identity":
            bad["id"] = str(uuid4())
        elif corruption == "revision":
            bad["revision"] = True
        else:
            bad["created_at"] = "not-a-date"
        path.write_text(json.dumps(bad))
    response = client.get("/api/presets")
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["presets"] == [good]
    assert len(result["errors"]) == 1
    assert result["errors"][0]["id"] == path.stem
    assert str(tmp_path) not in result["errors"][0]["message"]
    assert client.get(f"/api/presets/{path.stem}/export").status_code == 422


@pytest.mark.parametrize("operation", ["list", "create", "export", "rename", "delete"])
def test_preset_directory_symlink_is_never_followed(tmp_path, operation):
    client = make_client(tmp_path)
    record = client.post("/api/presets", json=portable()).json()
    directory = tmp_path / ".presets"
    outside = tmp_path / "outside"
    directory.rename(outside)
    directory.symlink_to(outside, target_is_directory=True)
    before = {p.name: p.read_bytes() for p in outside.iterdir()}
    url = f"/api/presets/{record['id']}"
    response = {
        "list": lambda: client.get("/api/presets"),
        "create": lambda: client.post("/api/presets", json=portable()),
        "export": lambda: client.get(url + "/export"),
        "rename": lambda: client.patch(url, json={"name": "no", "expected_revision": 1}),
        "delete": lambda: client.delete(url + "?expected_revision=1"),
    }[operation]()
    assert response.status_code in (422, 500), response.text
    assert {p.name: p.read_bytes() for p in outside.iterdir()} == before


def test_preset_count_and_enumeration_are_bounded(tmp_path, monkeypatch):
    from raw_studio import presets as module

    client = make_client(tmp_path)
    # Production cap must be no greater than the contract; lower only this test.
    assert getattr(module, "MAX_PRESETS", 200) <= 200
    monkeypatch.setattr(module, "MAX_PRESETS", 2, raising=False)
    first = client.post("/api/presets", json=portable()).json()
    client.post("/api/presets", json=portable()).raise_for_status()
    assert client.post("/api/presets", json=portable()).status_code == 409
    client.delete(f"/api/presets/{first['id']}?expected_revision=1").raise_for_status()
    assert client.post("/api/presets", json=portable()).status_code == 201
    monkeypatch.setattr(module, "MAX_ENTRIES", 3)
    for index in range(10):
        (tmp_path / ".presets" / f"junk{index}.json").write_text("{}")
    result = client.get("/api/presets").json()
    assert len(result["presets"]) <= 2
    assert len(result["errors"]) <= 4
    assert any("limit" in item["message"].lower() for item in result["errors"])
    assert client.post("/api/presets", json=portable()).status_code == 409


def test_delete_fsync_failure_is_uncertain_after_visible_unlink(tmp_path, monkeypatch):
    import os

    client = make_client(tmp_path)
    record = client.post("/api/presets", json=portable()).json()

    def fail(fd):
        raise OSError("injected directory sync")

    with monkeypatch.context() as m:
        m.setattr(os, "fsync", fail)
        response = client.delete(f"/api/presets/{record['id']}?expected_revision=1")
    assert response.status_code == 500
    assert "uncertain" in response.json()["detail"].lower()
    assert client.get("/api/presets").json()["presets"] == []


def test_concurrent_preset_deletion_during_staging_is_not_resurrected(tmp_path, monkeypatch):
    import os
    import stat

    client = make_client(tmp_path)
    record = client.post("/api/presets", json=portable()).json()
    path = tmp_path / ".presets" / (record["id"] + ".json")
    actual = os.fsync

    def remove_during_sync(fd):
        actual(fd)
        if stat.S_ISREG(os.fstat(fd).st_mode):
            path.unlink()

    with monkeypatch.context() as m:
        m.setattr(os, "fsync", remove_during_sync)
        response = client.patch(
            f"/api/presets/{record['id']}",
            json={"name": "Do not resurrect", "expected_revision": 1},
        )
    assert response.status_code == 404, response.text
    assert not path.exists()
    assert not (tmp_path / ".presets" / ".staging").exists()


def test_create_uuid_collision_never_overwrites(tmp_path, monkeypatch):
    from raw_studio import presets as module

    client = make_client(tmp_path)
    record = client.post("/api/presets", json=portable()).json()
    monkeypatch.setattr(module, "uuid4", lambda: UUID(record["id"]))
    response = client.post("/api/presets", json=portable("different"))
    assert response.status_code in (409, 500), response.text
    assert client.get(f"/api/presets/{record['id']}/export").json()["name"] == "Landscape"


def test_write_size_budget_before_staging(tmp_path, monkeypatch):
    from raw_studio import presets as module

    client = make_client(tmp_path)
    monkeypatch.setattr(module, "MAX_BYTES", 128)
    response = client.post("/api/presets", json=portable())
    assert response.status_code == 422
    assert not list((tmp_path / ".presets").iterdir())


def test_directory_replacement_during_staging_does_not_publish_elsewhere(tmp_path, monkeypatch):
    import os
    import stat

    client = make_client(tmp_path)
    record = client.post("/api/presets", json=portable()).json()
    directory = tmp_path / ".presets"
    outside = tmp_path / "outside"
    outside.mkdir()
    original = tmp_path / "moved"
    actual = os.fsync

    def replace_directory(fd):
        actual(fd)
        if stat.S_ISREG(os.fstat(fd).st_mode):
            directory.rename(original)
            directory.symlink_to(outside, target_is_directory=True)

    with monkeypatch.context() as m:
        m.setattr(os, "fsync", replace_directory)
        response = client.patch(
            f"/api/presets/{record['id']}", json={"name": "unsafe", "expected_revision": 1}
        )
    assert response.status_code == 500, response.text
    assert "uncertain" in response.json()["detail"].lower()
    assert list(outside.iterdir()) == []
    assert json.loads((original / (record["id"] + ".json")).read_text())["name"] == "Landscape"
    assert not (original / ".staging").exists()


def test_interrupted_staging_is_bounded_and_recoverable(tmp_path):
    client = make_client(tmp_path)
    client.post("/api/presets", json=portable()).raise_for_status()
    staging = tmp_path / ".presets" / ".staging"
    staging.write_bytes(b"interrupted JSON")
    result = client.get("/api/presets").json()
    assert result["errors"], "An interrupted write must be visible in diagnostics"
    response = client.post("/api/presets", json=portable("recovered"))
    assert response.status_code == 201, response.text
    assert not staging.exists()


@pytest.mark.parametrize("kind", ["symlink", "directory", "fifo"])
def test_staging_never_follows_or_cleans_unsafe_entries(tmp_path, kind):
    import os

    client = make_client(tmp_path)
    client.post("/api/presets", json=portable()).raise_for_status()
    staging = tmp_path / ".presets" / ".staging"
    outside = tmp_path / "original"
    outside.write_bytes(b"do not change")
    if kind == "symlink":
        staging.symlink_to(outside)
    elif kind == "directory":
        staging.mkdir()
    else:
        os.mkfifo(staging)
    response = client.post("/api/presets", json=portable("unsafe"))
    assert response.status_code in (422, 500)
    assert staging.exists()
    assert outside.read_bytes() == b"do not change"


@pytest.mark.parametrize(
    "patch_value",
    [
        {"format": "other"},
        {"version": 2},
        {"version": True},
        {"version": "1"},
        {"name": ""},
        {"name": " "},
        {"name": "x" * 81},
        {"name": True},
        {"id": "../escape"},
        {"revision": 1},
        {"created_at": "now"},
        {"transfer": {"format": "raw-studio-edit-transfer", "version": 2, "categories": {}}},
        {
            "transfer": {
                "format": "raw-studio-edit-transfer",
                "version": 1,
                "categories": {"white_balance": {"white_balance_red": 1}},
            }
        },
        {
            "transfer": {
                "format": "raw-studio-edit-transfer",
                "version": 1,
                "categories": {"exposure": {"exposure": False}},
            }
        },
        {
            "transfer": {
                "format": "raw-studio-edit-transfer",
                "version": 1,
                "categories": {"path": {"filename": "/private"}},
            }
        },
    ],
)
def test_hostile_import_schema_rejected_without_creation(tmp_path, patch_value):
    client = make_client(tmp_path)
    document = {**portable(), **patch_value}
    response = client.post("/api/presets", json=document)
    assert response.status_code == 422, response.text
    assert client.get("/api/presets").json() == {"presets": [], "errors": []}


@pytest.mark.parametrize("content,status", [("{", 422), ("[", 422), ("{}" + " " * 65536, 413)])
def test_malformed_and_oversized_imports(tmp_path, content, status):
    client = make_client(tmp_path)
    response = client.post(
        "/api/presets", content=content, headers={"content-type": "application/json"}
    )
    assert response.status_code == status
    assert client.get("/api/presets").json() == {"presets": [], "errors": []}


@pytest.mark.parametrize("revision", [None, True, False, 0, -1, "1", 1.1])
def test_rename_requires_strict_positive_revision(tmp_path, revision):
    client = make_client(tmp_path)
    record = client.post("/api/presets", json=portable()).json()
    response = client.patch(
        f"/api/presets/{record['id']}", json={"name": "changed", "expected_revision": revision}
    )
    assert response.status_code == 422
    assert client.get("/api/presets").json()["presets"] == [record]


def test_two_concurrent_renames_have_only_one_winner(tmp_path):
    from concurrent.futures import ThreadPoolExecutor

    client = make_client(tmp_path)
    record = client.post("/api/presets", json=portable()).json()

    def rename(name):
        return make_client(tmp_path).patch(
            f"/api/presets/{record['id']}", json={"name": name, "expected_revision": 1}
        )

    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(rename, ["A", "B"]))
    assert sorted(r.status_code for r in results) == [200, 409]
    winner = next(r.json() for r in results if r.status_code == 200)
    assert client.get("/api/presets").json()["presets"] == [winner]


def test_names_are_labels_not_filesystem_authority(tmp_path):
    client = make_client(tmp_path)
    response = client.post("/api/presets", json=portable("../../outside.json"))
    assert response.status_code == 201
    assert [p.name for p in (tmp_path / ".presets").iterdir()] == [response.json()["id"] + ".json"]


def test_exported_preset_uses_the_same_guarded_apply_path(tmp_path):
    from test_edit_transfer import envelope, seed

    client = make_client(tmp_path)
    image = seed(tmp_path)
    record = client.post("/api/presets", json=portable()).json()
    exported = client.get(f"/api/presets/{record['id']}/export").json()
    request = envelope(image)
    request["transfer"] = exported["transfer"]
    response = client.post(f"/api/images/{image['id']}/apply-edits", json=request)
    assert response.status_code == 200
    assert response.json()["image"]["adjustments"]["exposure"] == 1


def test_disappearing_preset_directory_never_falls_back_to_cwd(tmp_path, monkeypatch):
    import os

    client = make_client(tmp_path)
    real_open = os.open
    unsafe = []

    def vanished(path, flags, *args, **kwargs):
        if path == ".presets":
            raise FileNotFoundError("directory removed concurrently")
        if path == ".staging" and kwargs.get("dir_fd") is None:
            unsafe.append(path)
            raise OSError("test prevented cwd write")
        return real_open(path, flags, *args, **kwargs)

    with monkeypatch.context() as m:
        m.setattr(os, "open", vanished)
        response = client.post("/api/presets", json=portable())
    assert response.status_code in (404, 409, 500)
    assert unsafe == [], "No operation may use dir_fd=None after a missing directory"


def test_staging_replacement_never_publishes_a_symlink(tmp_path, monkeypatch):
    import os
    import stat

    client = make_client(tmp_path)
    client.post("/api/presets", json=portable()).raise_for_status()
    directory = tmp_path / ".presets"
    outside = tmp_path / "private"
    outside.write_bytes(b"private source")
    before = {p.name for p in directory.iterdir()}
    actual = os.fsync

    def swap(fd):
        actual(fd)
        if stat.S_ISREG(os.fstat(fd).st_mode):
            staging = directory / ".staging"
            staging.unlink()
            staging.symlink_to(outside)

    with monkeypatch.context() as m:
        m.setattr(os, "fsync", swap)
        response = client.post("/api/presets", json=portable("attacked"))
    assert response.status_code == 500, response.text
    assert {p.name for p in directory.iterdir() if p.name.endswith(".json")} == before
    assert outside.read_bytes() == b"private source"


@pytest.mark.parametrize("operation", ["rename", "delete"])
def test_post_publication_directory_replacement_is_uncertain(tmp_path, monkeypatch, operation):
    import os
    import stat

    client = make_client(tmp_path)
    record = client.post("/api/presets", json=portable()).json()
    directory = tmp_path / ".presets"
    actual = os.fsync

    def swap(fd):
        actual(fd)
        if stat.S_ISDIR(os.fstat(fd).st_mode):
            directory.rename(tmp_path / "moved")
            directory.mkdir()

    with monkeypatch.context() as m:
        m.setattr(os, "fsync", swap)
        url = f"/api/presets/{record['id']}"
        response = (
            client.patch(url, json={"name": "changed", "expected_revision": 1})
            if operation == "rename"
            else client.delete(url + "?expected_revision=1")
        )
    assert response.status_code == 500, response.text
    assert "uncertain" in response.json()["detail"].lower()
    assert list(directory.iterdir()) == []


def test_export_import_then_guarded_delete(tmp_path):
    client = make_client(tmp_path)
    original = client.post("/api/presets", json=portable()).json()
    url = f"/api/presets/{original['id']}"
    exported = client.get(url + "/export")
    assert exported.status_code == 200, exported.text
    assert exported.json() == portable()
    imported = client.post("/api/presets", json=exported.json()).json()
    assert imported["id"] != original["id"]
    assert imported["transfer"] == original["transfer"]
    assert client.delete(url + "?expected_revision=2").status_code == 409
    assert client.delete(url + "?expected_revision=1").status_code == 204
    assert client.get(url + "/export").status_code == 404
    assert client.delete(url + "?expected_revision=1").status_code == 404
    assert make_client(tmp_path).get("/api/presets").json()["presets"] == [imported]


def test_rename_revision_conflict_preserves_transfer(tmp_path):
    client = make_client(tmp_path)
    original = client.post("/api/presets", json=portable()).json()
    url = f"/api/presets/{original['id']}"
    response = client.patch(url, json={"name": "  Street  ", "expected_revision": 1})
    assert response.status_code == 200, response.text
    renamed = response.json()
    assert renamed["name"] == "Street" and renamed["revision"] == 2
    assert renamed["transfer"] == original["transfer"]
    assert renamed["created_at"] == original["created_at"]
    assert renamed["updated_at"] >= original["updated_at"]
    assert client.patch(url, json={"name": "Lost", "expected_revision": 1}).status_code == 409
    assert make_client(tmp_path).get("/api/presets").json()["presets"] == [renamed]


def test_create_reload_presets_separate_from_images(tmp_path):
    client = make_client(tmp_path)
    response = client.post("/api/presets", json=portable("  Landscape  "))
    assert response.status_code == 201, response.text
    first = response.json()
    assert first["name"] == "Landscape"
    assert str(UUID(first["id"])) == first["id"]
    assert first["revision"] == 1
    assert first["created_at"] == first["updated_at"]
    second = client.post("/api/presets", json=portable()).json()
    assert second["id"] != first["id"]
    restored = make_client(tmp_path).get("/api/presets")
    assert restored.status_code == 200
    assert {r["id"] for r in restored.json()["presets"]} == {first["id"], second["id"]}
    assert restored.json()["errors"] == []
    assert client.get("/api/images").json() == []
    for record in (first, second):
        assert json.loads((tmp_path / ".presets" / (record["id"] + ".json")).read_text()) == record
