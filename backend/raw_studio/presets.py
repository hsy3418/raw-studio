"""Versioned local edit presets, isolated from image metadata."""

import json
import os
import stat
import threading
import unicodedata
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import Field, field_validator

from .edit_transfer import EditTransfer
from .models import StrictModel

LOCK = threading.Lock()
MAX_BYTES = 64 * 1024
MAX_PRESETS = 200
MAX_ENTRIES = 400


class PresetName(StrictModel):
    name: str = Field(strict=True, min_length=1, max_length=80)

    @field_validator("name", mode="before")
    @classmethod
    def trimmed_name(cls, value):
        if isinstance(value, str):
            if any(unicodedata.category(char) in {"Cc", "Cf", "Cs"} for char in value):
                raise ValueError("Preset names cannot contain controls")
            return value.strip()
        return value


class PortablePreset(PresetName):
    format: Literal["raw-studio-preset"]
    version: int = Field(strict=True, ge=1, le=1)
    transfer: EditTransfer


class PresetRecord(PortablePreset):
    id: UUID
    revision: int = Field(strict=True, ge=1)
    created_at: str = Field(strict=True)
    updated_at: str = Field(strict=True)

    @field_validator("created_at", "updated_at")
    @classmethod
    def timestamp(cls, value):
        if datetime.fromisoformat(value).tzinfo is None:
            raise ValueError("Preset timestamp must include timezone")
        return value


class RenamePreset(PresetName):
    expected_revision: int = Field(strict=True, ge=1)


class PresetStore:
    def __init__(self, storage):
        self.directory = storage / ".presets"

    @contextmanager
    def _directory(self, *, create=False):
        if create:
            self.directory.parent.mkdir(parents=True, exist_ok=True)
        try:
            root = os.open(self.directory.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        except FileNotFoundError:
            yield None
            return
        try:
            if create:
                try:
                    os.mkdir(".presets", mode=0o700, dir_fd=root)
                    os.fsync(root)
                except FileExistsError:
                    pass
            try:
                fd = os.open(".presets", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root)
            except FileNotFoundError:
                yield None
                return
            except OSError:
                raise HTTPException(422, "Preset directory is unsafe or unavailable") from None
            try:
                yield fd
            finally:
                os.close(fd)
        finally:
            os.close(root)

    def _verify_directory(self, fd):
        held = os.fstat(fd)
        current = self.directory.stat(follow_symlinks=False)
        if not stat.S_ISDIR(current.st_mode) or (held.st_dev, held.st_ino) != (
            current.st_dev,
            current.st_ino,
        ):
            raise OSError("Preset directory changed")

    def _read(self, directory_fd, preset_id):
        if directory_fd is None:
            raise HTTPException(404, "Preset not found")
        filename = str(preset_id) + ".json"
        try:
            fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(stream.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BYTES:
                    raise ValueError("Preset must be a bounded regular file")
                content = stream.read(MAX_BYTES + 1)
                if len(content) > MAX_BYTES:
                    raise ValueError("Preset exceeds size limit")
            record = PresetRecord.model_validate(json.loads(content))
            if str(record.id) != str(preset_id):
                raise ValueError("Preset identity mismatch")
            return record.model_dump(mode="json")
        except FileNotFoundError:
            raise HTTPException(404, "Preset not found") from None
        except (OSError, ValueError, RecursionError):
            raise HTTPException(
                422, "Preset is corrupt, unsupported or unsafe; restore or remove this local preset"
            ) from None

    def _entries(self, fd):
        names, overflow = [], False
        if fd is not None:
            with os.scandir(fd) as entries:
                for index, entry in enumerate(entries):
                    if index == MAX_ENTRIES:
                        overflow = True
                        break
                    names.append(entry.name)
        return names, overflow

    def list(self):
        with LOCK, self._directory() as fd:
            records, errors = [], []
            names, overflow = self._entries(fd)
            for name in sorted(names):
                if name == ".staging":
                    errors.append(
                        {
                            "id": "storage",
                            "message": "Interrupted preset staging file; reconcile before saving",
                        }
                    )
                    continue
                preset_id = name[:-5]
                try:
                    valid = name.endswith(".json") and str(UUID(preset_id)) == preset_id
                except ValueError:
                    valid = False
                if not valid:
                    errors.append(
                        {"id": "storage", "message": "Unrecognized file in preset storage"}
                    )
                    continue
                if len(records) == MAX_PRESETS:
                    overflow = True
                    break
                try:
                    records.append(self._read(fd, preset_id))
                except HTTPException as exc:
                    errors.append({"id": preset_id, "message": exc.detail})
            if overflow:
                errors.append(
                    {
                        "id": "storage",
                        "message": "Preset storage enumeration limit reached; remove excess files",
                    }
                )
            return {"presets": records, "errors": errors}

    def _write(self, directory_fd, record, *, previous=None):
        content = json.dumps(record, allow_nan=False, ensure_ascii=True).encode("utf-8")
        if len(content) > MAX_BYTES:
            raise HTTPException(422, "Preset exceeds the 64 KiB storage limit")
        staging = ".staging"
        owned = None
        try:
            # One fixed staging slot bounds crash leftovers. Never read or follow
            # a leftover, and only remove this service-owned regular-file name.
            try:
                old = os.stat(staging, dir_fd=directory_fd, follow_symlinks=False)
            except FileNotFoundError:
                old = None
            if old is not None:
                if not stat.S_ISREG(old.st_mode) or old.st_size > MAX_BYTES:
                    raise HTTPException(
                        422, "Unsafe preset staging entry; remove it locally before saving"
                    )
                os.unlink(staging, dir_fd=directory_fd)
            fd = os.open(
                staging,
                os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                0o600,
                dir_fd=directory_fd,
            )
            owned = os.fstat(fd)
            with os.fdopen(fd, "wb") as stream:
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            self._verify_directory(directory_fd)
            current = os.stat(staging, dir_fd=directory_fd, follow_symlinks=False)
            if not stat.S_ISREG(current.st_mode) or (current.st_dev, current.st_ino) != (
                owned.st_dev,
                owned.st_ino,
            ):
                raise OSError("Preset staging file changed")
            filename = record["id"] + ".json"
            if previous is None:
                # Atomic create-if-absent, never replace even on a UUID collision.
                os.link(
                    staging,
                    filename,
                    src_dir_fd=directory_fd,
                    dst_dir_fd=directory_fd,
                    follow_symlinks=False,
                )
                os.unlink(staging, dir_fd=directory_fd)
            else:
                if self._read(directory_fd, record["id"]) != previous:
                    raise HTTPException(
                        409, "Preset changed during publication; reload before retrying"
                    )
                os.replace(staging, filename, src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
            os.fsync(directory_fd)
            self._verify_directory(directory_fd)
        except OSError as exc:
            raise HTTPException(
                500,
                "Preset persistence failed; outcome uncertain. Reload and reconcile before retrying.",
            ) from exc
        finally:
            if owned is not None:
                try:
                    current = os.stat(staging, dir_fd=directory_fd, follow_symlinks=False)
                    if (current.st_dev, current.st_ino) == (owned.st_dev, owned.st_ino):
                        os.unlink(staging, dir_fd=directory_fd)
                except FileNotFoundError:
                    pass

    def export(self, preset_id):
        with LOCK, self._directory() as fd:
            record = self._read(fd, preset_id)
            return {key: record[key] for key in PortablePreset.model_fields}

    def delete(self, preset_id, expected_revision):
        with LOCK, self._directory() as fd:
            record = self._read(fd, preset_id)
            if record["revision"] != expected_revision:
                raise HTTPException(409, "Preset changed; reload before deleting")
            try:
                self._verify_directory(fd)
                os.unlink(str(preset_id) + ".json", dir_fd=fd)
                os.fsync(fd)
                self._verify_directory(fd)
            except OSError as exc:
                raise HTTPException(
                    500,
                    "Preset deletion failed; outcome uncertain. Reload and reconcile before retrying.",
                ) from exc

    def rename(self, preset_id, request):
        with LOCK, self._directory() as fd:
            record = self._read(fd, preset_id)
            if record["revision"] != request.expected_revision:
                raise HTTPException(409, "Preset changed; reload before renaming")
            updated = {
                **record,
                "name": request.name,
                "revision": record["revision"] + 1,
                "updated_at": datetime.now(UTC).isoformat(),
            }
            self._write(fd, updated, previous=record)
            return updated

    def create(self, document):
        with LOCK, self._directory(create=True) as fd:
            if fd is None:
                raise HTTPException(
                    409, "Preset directory disappeared; retry after restoring storage"
                )
            names, overflow = self._entries(fd)
            if overflow or sum(name.endswith(".json") for name in names) >= MAX_PRESETS:
                raise HTTPException(
                    409, "Preset storage limit reached; delete presets before creating more"
                )
            now = datetime.now(UTC).isoformat()
            record = {
                **document.model_dump(),
                "id": str(uuid4()),
                "revision": 1,
                "created_at": now,
                "updated_at": now,
            }
            self._write(fd, record)
            return record
