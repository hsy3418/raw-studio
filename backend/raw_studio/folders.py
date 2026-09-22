"""Explicit local folder registrations; never stored as image metadata."""

import hashlib
import json
import os
import shutil
import threading
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4, uuid5

import numpy as np
from fastapi import HTTPException
from pydantic import Field

from .exposure import capture_metadata
from .imaging import decode, downsample
from .models import Adjustments, Review, StrictModel
from .sources import (
    IMAGE_EXTENSIONS,
    RAW_EXTENSIONS,
    directory_handle,
    linked_file,
    relative_parts,
    source_context,
)
from .storage import image_lock, load_record, save_record, sync_directory

REGISTRY_LOCK = threading.RLock()
MAX_ROOTS = 128


class FolderPath(StrictModel):
    path: str = Field(strict=True, min_length=1, max_length=4096)


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    try:
        with temporary.open("w", encoding="utf-8") as stream:
            json.dump(value, stream, allow_nan=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        sync_directory(path.parent)
    finally:
        temporary.unlink(missing_ok=True)


class FolderRegistry:
    def prepare(self, folder_id, relative, heavy_lock):
        relative_parts(relative)
        self.get(folder_id)
        image_id = self.image_id(folder_id, relative)
        folder = self.storage / image_id
        source = {"kind": "linked", "folder_id": str(folder_id), "relative_path": relative}
        if not heavy_lock.acquire(blocking=False):
            raise HTTPException(
                409,
                "Heavy image processing is in progress; retry shortly",
                headers={"Retry-After": "1"},
            )
        try:
            with image_lock(folder):
                if (folder / "metadata.json").exists():
                    record = load_record(folder)
                    with source_context(folder, record):
                        return record
                # A nested stage never matches the public */metadata.json catalog glob.
                stage = self.directory / "indexing" / image_id
                shutil.rmtree(stage, ignore_errors=True)
                stage.mkdir(parents=True)
                published = False
                try:
                    with linked_file(self.storage, source) as (path, fingerprint):
                        is_raw = Path(relative).suffix.lower() in RAW_EXTENSIONS
                        linear = decode(path, is_raw)
                        height, width = linear.shape[:2]
                        capture = capture_metadata(path, include_lens=True)
                        record = {
                            "id": image_id,
                            "filename": Path(relative).name,
                            "width": width,
                            "height": height,
                            "is_raw": is_raw,
                            "kind": "original",
                            "exposure_ev": capture["exposure_ev"],
                            "lens_metadata": capture["lens_metadata"],
                            "captured_at": capture["captured_at"],
                            "created_at": datetime.now(UTC).isoformat(),
                            "adjustments": Adjustments().model_dump(),
                            "review": Review().model_dump(),
                            "source": {**source, "fingerprint": fingerprint, "generation": str(uuid4())},
                        }
                        with (stage / "preview.npy").open("wb") as stream:
                            np.save(stream, downsample(linear), allow_pickle=False)
                            stream.flush()
                            os.fsync(stream.fileno())
                    save_record(stage, record)
                    os.replace(stage, folder)
                    published = True
                    sync_directory(self.storage)
                    return record
                except BaseException:
                    # Still under image_lock: rollback only our published generation,
                    # never a pre-existing record or a concurrent replacement.
                    if published:
                        shutil.rmtree(folder, ignore_errors=True)
                    raise
                finally:
                    shutil.rmtree(stage, ignore_errors=True)
        finally:
            heavy_lock.release()

    def __init__(self, storage):
        self.storage = storage
        self.directory = storage / ".folders"
        self.path = self.directory / "roots.json"

    def recover(self, heavy_lock):
        # Single-process service: coordinate startup with any active native index.
        with heavy_lock:
            for stage in (self.directory / "indexing").glob("*"):
                try:
                    UUID(stage.name)
                except ValueError:
                    continue
                shutil.rmtree(stage, ignore_errors=True)

    def roots(self):
        try:
            return json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return []

    def public(self, root):
        try:
            with directory_handle(root["path"]):
                status = "online"
        except HTTPException:
            status = "offline"
        return {**root, "status": status}

    def get(self, folder_id):
        for root in self.roots():
            if root["id"] == str(folder_id):
                return root
        raise HTTPException(404, "Registered folder not found")

    @staticmethod
    def image_id(folder_id, relative):
        return str(uuid5(UUID(str(folder_id)), relative))

    def entries(self, folder_id, directory, offset, limit):
        relative_parts(directory, directory=True)
        root = self.get(folder_id)
        key = hashlib.sha256((str(folder_id) + "/" + directory).encode()).hexdigest()
        cache = self.directory / "listings" / (key + ".json")
        with REGISTRY_LOCK:
            try:
                entries, truncated = [], False
                skipped_unsupported_names = 0
                with directory_handle(root["path"], directory) as fd, os.scandir(fd) as scan:
                    for index, entry in enumerate(scan):
                        if index >= 5000:
                            truncated = True
                            break
                        if entry.is_symlink():
                            continue
                        kind = "directory" if entry.is_dir(follow_symlinks=False) else "image"
                        if kind == "image" and (
                            not entry.is_file(follow_symlinks=False)
                            or Path(entry.name).suffix.lower()
                            not in RAW_EXTENSIONS | IMAGE_EXTENSIONS
                        ):
                            continue
                        relative = "/".join(filter(None, [directory, entry.name]))
                        try:
                            relative_parts(relative)
                        except HTTPException:
                            # Native POSIX names need not fit our UTF-8, strict-path API.
                            # Disclose omissions without serializing invalid Unicode.
                            skipped_unsupported_names += 1
                            continue
                        entries.append(
                            {
                                "name": entry.name,
                                "relative_path": relative,
                                "kind": kind,
                                "image_id": self.image_id(folder_id, relative)
                                if kind == "image"
                                else None,
                            }
                        )
                entries.sort(
                    key=lambda e: (e["kind"] != "directory", e["name"].casefold(), e["name"])
                )
                manifest = {
                    "entries": entries,
                    "truncated": truncated,
                    "skipped_unsupported_names": skipped_unsupported_names,
                }
                atomic_json(cache, manifest)
                # Global bounded LRU-ish persistence: latest 128 directory listings.
                caches = sorted(cache.parent.glob("*.json"), key=lambda p: p.stat().st_mtime_ns)
                for old in caches[:-128]:
                    old.unlink(missing_ok=True)
                status = "online"
            except HTTPException as exc:
                if exc.status_code != 409:
                    raise
                try:
                    manifest = json.loads(cache.read_text(encoding="utf-8"))
                except FileNotFoundError:
                    raise exc from None
                status = "offline"
            return {
                "folder": {**root, "status": status},
                "directory": directory,
                "entries": manifest["entries"][offset : offset + limit],
                "total": len(manifest["entries"]),
                "truncated": manifest["truncated"],
                "skipped_unsupported_names": manifest.get("skipped_unsupported_names", 0),
            }

    def list(self):
        with REGISTRY_LOCK:
            return [self.public(root) for root in self.roots()]

    def register_confined(self, base, relative):
        # Unlike the legacy manual path API, never resolve any requested child.
        parts = relative_parts(relative, directory=True)
        canonical = Path(base).joinpath(*parts)
        with directory_handle(base, relative) as held, REGISTRY_LOCK:
            identity = os.fstat(held)
            roots = self.roots()

            def revalidate():
                with directory_handle(base, relative) as current:
                    info = os.fstat(current)
                    if (info.st_dev, info.st_ino) != (identity.st_dev, identity.st_ino):
                        raise HTTPException(409, "Selected folder changed; choose it again")

            revalidate()
            for root in roots:
                if root["path"] == str(canonical):
                    return {**root, "status": "online"}
            if len(roots) >= MAX_ROOTS:
                raise HTTPException(413, "Registered folder limit reached (128)")
            root = {"id": str(uuid4()), "name": canonical.name or "/", "path": str(canonical)}
            try:
                atomic_json(self.path, [*roots, root])
                revalidate()
            except BaseException:
                atomic_json(self.path, roots)
                raise
            return {**root, "status": "online"}

    def register(self, path):
        if not Path(path).is_absolute() or "\x00" in path:
            raise HTTPException(400, "Use an absolute local folder path")
        try:
            canonical = Path(path).resolve(strict=True)
            if not canonical.is_dir():
                raise OSError()
        except (OSError, ValueError):
            raise HTTPException(400, "Folder disconnected or unavailable") from None
        with REGISTRY_LOCK:
            roots = self.roots()
            for root in roots:
                if root["path"] == str(canonical):
                    return self.public(root)
            if len(roots) >= MAX_ROOTS:
                raise HTTPException(413, "Registered folder limit reached (128)")
            root = {"id": str(uuid4()), "name": canonical.name or "/", "path": str(canonical)}
            atomic_json(self.path, [*roots, root])
            return self.public(root)
