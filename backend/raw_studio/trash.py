"""Private, same-filesystem managed record retention. No external-source access.

Lock order: HEAVY_LOCK (caller), mutation_lock, one active image stripe. Reads
use only the snapshot lock, never wait for file sync/deletion. Single service
writer; no security/atomicity guarantee against a malicious same-UID writer.
Terminal receipts are never evicted: at 1,024 operations reject new admission.
"""

import copy
import json
import math
import os
import shutil
import stat
import threading
from contextlib import contextmanager
from datetime import UTC, datetime
from uuid import UUID, uuid4

from fastapi import HTTPException

from .storage import image_lock, lexists, record_token, sync_directory

MAX_RECEIPTS = 1024
MAX_MANIFEST_BYTES = 64 * 1024
MAX_JSON_DEPTH = 64


def problem(code, message, status=409):
    return HTTPException(
        status, {"code": code, "message": message}, headers={"Cache-Control": "no-store"}
    )


def bounded_json(value):
    # Check iteratively before deepcopy, validation, or response serialization.
    pending = [(value, 0)]
    while pending:
        item, depth = pending.pop()
        if depth > MAX_JSON_DEPTH:
            raise ValueError("Removal metadata nesting exceeds bound")
        if isinstance(item, dict):
            pending.extend((child, depth + 1) for child in item.values())
        elif isinstance(item, list):
            pending.extend((child, depth + 1) for child in item)
        elif isinstance(item, float) and not math.isfinite(item):
            raise ValueError("Removal metadata contains a nonfinite number")
    if not isinstance(value, dict):
        raise ValueError("Removal metadata must be an object")  # noqa: TRY004 - invalid JSON schema
    return value


def read_json(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        with os.fdopen(fd, "rb", closefd=False) as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_MANIFEST_BYTES:
                raise ValueError("Invalid or oversized removal metadata")
            data = stream.read(MAX_MANIFEST_BYTES + 1)
            if len(data) > MAX_MANIFEST_BYTES:
                raise ValueError("Oversized removal metadata")
            try:
                return bounded_json(json.loads(data))
            except RecursionError as exc:
                raise ValueError("Removal metadata nesting exceeds bound") from exc
    finally:
        os.close(fd)


def write_json(path, value):
    """Replace only our directory entry; never truncate an existing inode.

    Regular hardlinks are allowed in retained trees: reads/fsync preserve their
    bytes, purge unlinks only owned names, and metadata replacement uses a new
    exclusive inode. In particular, an existing metadata.tmp is never opened.
    """
    encoded = json.dumps(value, allow_nan=False).encode()
    if len(encoded) > MAX_MANIFEST_BYTES:
        raise OSError("Removal metadata exceeds bound")
    temporary = path.parent / ("." + path.name + "-" + str(uuid4()))
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        try:
            with os.fdopen(fd, "wb", closefd=False) as stream:
                stream.write(encoded)
                stream.flush()
                os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(temporary, path)
        sync_directory(path.parent)
    finally:
        temporary.unlink(missing_ok=True)


def directory(path):
    if not stat.S_ISDIR(path.lstat().st_mode):
        raise OSError("Managed directory is not a real directory")


def walk_error(exc):
    raise exc


def tree_files(path):
    directory(path)
    for root, dirs, files in os.walk(path, followlinks=False, onerror=walk_error):
        for name in dirs:
            directory(type(path)(root) / name)
        for name in files:
            item = type(path)(root) / name
            if not stat.S_ISREG(item.lstat().st_mode):
                raise OSError("Managed payload contains a nonregular file")
            yield item


def sync_tree(path):
    for item in tree_files(path):
        fd = os.open(item, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    for root, _, _ in os.walk(path, topdown=False, onerror=walk_error):
        sync_directory(root)


def rename_noreplace(source, destination):
    """Kernel no-replace, not check-then-replace. Fail closed off supported OSes."""
    import ctypes
    import errno
    import sys

    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "linux" and hasattr(libc, "renameat2"):
        fn = libc.renameat2
        fn.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        result = fn(-100, os.fsencode(source), -100, os.fsencode(destination), 1)
    elif sys.platform == "darwin" and hasattr(libc, "renamex_np"):
        fn = libc.renamex_np
        fn.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        result = fn(os.fsencode(source), os.fsencode(destination), 4)
    else:
        raise OSError(errno.ENOTSUP, "Atomic no-replace rename is unavailable")
    if result != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), str(destination))


def retained_bytes(path):
    return sum(item.lstat().st_size for item in tree_files(path))


class TrashStore:
    def __init__(self, storage):
        self.storage = storage
        self.root = storage / ".trash"
        self.mutation_lock = threading.Lock()
        self.snapshot_lock = threading.Lock()
        self.records = {}
        self.recovery_overflow = False
        self.unrecognized_entries = 0

    @contextmanager
    def _transition(self, manifest):
        self._remember(manifest)
        try:
            yield
        except (OSError, ValueError) as exc:
            failed = {
                **manifest,
                "state": "recovery_required",
                "error": "Removal durability is uncertain; reconcile this operation before retrying",
            }
            self._remember(failed)
            raise problem("recovery_required", failed["error"], 500) from exc

    @staticmethod
    def _owned_payload(manifest, payload):
        directory(payload)
        info = payload.lstat()
        if [info.st_dev, info.st_ino] != manifest["directory_identity"]:
            raise OSError("Retained directory ownership changed")

    def _finish(self, manifest, state):
        final = {**manifest, "state": state, "intent": None}
        final.pop("error", None)
        if state in {"restored", "deleted", "failed"}:
            final.update(image=None, managed_bytes=0)
        self._write(final)
        return self._status(final)

    def recover(self):
        """Called under HEAVY_LOCK at startup; never create or purge anything."""
        if not lexists(self.root):
            return
        directory(self.root)
        with self.mutation_lock:
            # Count every directory entry, even unknown names, so malformed
            # names cannot turn the scan into unbounded work. Discover the
            # complete bounded set before any reconciliation or JSON reads.
            parents = []
            with os.scandir(self.root) as entries:
                for entry in entries:
                    if len(parents) == MAX_RECEIPTS:
                        self.recovery_overflow = True
                        return
                    parents.append(self.root / entry.name)
            for parent in parents:
                try:
                    if str(UUID(parent.name)) != parent.name:
                        self.unrecognized_entries += 1
                        continue
                except ValueError:
                    self.unrecognized_entries += 1
                    continue
                try:
                    directory(parent)
                    manifest = read_json(parent / "manifest.json")
                    self._validate_manifest(manifest, parent.name)
                    self._remember(manifest)
                    with image_lock(self.storage / manifest["image_id"]):
                        self._reconcile(manifest)
                except (OSError, ValueError, KeyError, TypeError):
                    manifest = self.records.get(parent.name) or {
                        "version": 1,
                        "removal_id": parent.name,
                        "image_id": "",
                        "image": None,
                        "removed_at": "",
                        "managed_bytes": None,
                        "intent": None,
                    }
                    self._remember(
                        {
                            **manifest,
                            "state": "recovery_required",
                            "managed_bytes": None,
                            "_reconcile_state": manifest.get("state"),
                            "error": "Removal storage is incomplete or unsafe; no payload was discarded. "
                            "Retry reconciliation for transient I/O; corrupt metadata or unknown "
                            "ownership requires operator storage repair.",
                        }
                    )

    def _validate_manifest(self, manifest, removal_id):
        if (
            not isinstance(manifest, dict)
            or type(manifest["version"]) is not int
            or manifest["version"] != 1
            or manifest["removal_id"] != removal_id
            or not isinstance(manifest["image_id"], str)
            or str(UUID(manifest["image_id"])) != manifest["image_id"]
        ):
            raise ValueError("Invalid removal identity")
        from .trash_models import RemovalStatus, RemoveRequest

        request = RemoveRequest.model_validate(manifest["request"])
        if str(request.removal_id) != removal_id:
            raise ValueError("Request identity mismatch")
        if manifest.get("image") is not None and (
            not isinstance(manifest["image"], dict)
            or manifest["image"].get("id") != manifest["image_id"]
        ):
            raise ValueError("Image identity mismatch")
        identity = manifest["directory_identity"]
        if (
            not isinstance(identity, list)
            or len(identity) != 2
            or any(type(v) is not int or v < 0 for v in identity)
        ):
            raise ValueError("Invalid directory identity")
        RemovalStatus.model_validate(self._status(manifest))
        intent = manifest.get("intent")
        if intent not in {None, "remove", "restore", "purge"}:
            raise ValueError("Invalid removal intent")
        if intent == "restore":
            token = manifest.get("restore_token")
            if not isinstance(token, str) or str(UUID(token)) != token:
                raise ValueError("Missing or invalid restore incarnation")
        if manifest["state"] == "pending" and intent is None:
            raise ValueError("Pending receipt has no durable intent")

    def reconcile(self, removal_id):
        """Caller holds HEAVY_LOCK. Repair bookkeeping, never move/delete data."""
        with self.mutation_lock:
            self.status(removal_id)
            manifest = copy.deepcopy(self.records[removal_id])
            try:
                self._validate_manifest(manifest, removal_id)
                with image_lock(self.storage / manifest["image_id"]):
                    directory(self.root)
                    directory(self.root / removal_id)
                    self._reconcile(manifest)
            except (OSError, ValueError, KeyError, TypeError) as exc:
                raise problem(
                    "recovery_required",
                    "Safe reconciliation could not establish ownership and durability; "
                    "no payload was moved or deleted. Retry after transient I/O errors; "
                    "unknown ownership or corrupt metadata requires operator storage repair.",
                ) from exc
            return self.status(removal_id)

    def _reconcile(self, manifest):
        if manifest["state"] == "recovery_required" and manifest.get("intent") is None:
            state = manifest.pop("_reconcile_state", None)
            if state not in {"removed", "restored", "deleted", "failed"}:
                raise ValueError("Receipt has no known state or intent to reconcile")
            manifest["state"] = state
            manifest.pop("error", None)
        parent = self.root / manifest["removal_id"]
        folder = self.storage / manifest["image_id"]
        payload = parent / "record"
        intent = manifest.get("intent")
        source_exists = lexists(folder)
        payload_exists = lexists(payload)
        if intent is not None:
            # Admission may have failed before the operation directory was
            # durable, even when the payload never left the active namespace.
            sync_directory(self.root)
        if intent == "purge":
            if payload_exists:
                self._owned_payload(manifest, payload)
                manifest.update(
                    state="delete_failed",
                    managed_bytes=retained_bytes(payload),
                    error="Permanent deletion was interrupted; remaining payload is not restorable",
                )
                self._remember(manifest)
                return
            sync_directory(parent)
            return self._finish(manifest, "deleted")
        if intent in {"remove", "restore"}:
            if source_exists == payload_exists:
                raise OSError("Ambiguous removal namespace")
            actual = payload if payload_exists else folder
            directory(actual)
            info = actual.lstat()
            if [info.st_dev, info.st_ino] != manifest["directory_identity"]:
                raise OSError("Managed directory was replaced")
            if (
                intent == "restore"
                and source_exists
                and read_json(folder / "metadata.json").get("record_token")
                != manifest.get("restore_token")
            ):
                raise OSError("Restored incarnation does not match intent")
            sync_tree(actual)
            sync_directory(parent)
            sync_directory(self.storage)
            if payload_exists:
                manifest["image"] = read_json(payload / "metadata.json")
                manifest["managed_bytes"] = retained_bytes(payload)
            if intent == "remove":
                return self._finish(manifest, "removed" if payload_exists else "failed")
            return self._finish(manifest, "removed" if payload_exists else "restored")
        # Receipt may have been renamed just before a failed parent fsync.
        sync_directory(parent)
        sync_directory(self.root)
        if manifest["state"] == "removed":
            self._owned_payload(manifest, payload)
            if read_json(payload / "metadata.json")["id"] != manifest["image_id"]:
                raise ValueError("Retained image identity mismatch")
            manifest["managed_bytes"] = retained_bytes(payload)
        elif manifest["state"] in {"restored", "deleted", "failed"} and payload_exists:
            raise OSError("Terminal receipt still has a payload")
        self._remember(manifest)

    def _remember(self, manifest):
        with self.snapshot_lock:
            self.records[manifest["removal_id"]] = copy.deepcopy(manifest)

    def _write(self, manifest):
        parent = self.root / manifest["removal_id"]
        write_json(parent / "manifest.json", manifest)
        self._remember(manifest)

    @staticmethod
    def _status(manifest):
        result = {key: manifest[key] for key in ("removal_id", "image_id", "state")}
        if manifest.get("error"):
            result["error"] = manifest["error"]
        if manifest["state"] not in {"restored", "deleted", "failed"}:
            result["entry"] = {
                key: manifest[key]
                for key in (
                    "removal_id",
                    "image_id",
                    "image",
                    "removed_at",
                    "managed_bytes",
                    "state",
                )
            }
            if manifest.get("error"):
                result["entry"]["error"] = manifest["error"]
        return result

    def _require_complete_recovery(self):
        if self.recovery_overflow:
            raise problem(
                "recovery_overflow",
                "Removal recovery exceeds the 1024-entry lifetime receipt budget; "
                "listing and mutations are disabled. No receipts were discarded. "
                "Operator storage repair is required. New removals are rejected before admission.",
                503,
            )

    def status(self, removal_id):
        self._require_complete_recovery()
        with self.snapshot_lock:
            manifest = copy.deepcopy(self.records.get(removal_id))
        if manifest is None:
            raise problem(
                "operation_unknown",
                "Removal is not known; an earlier request may still arrive. Do not assume it failed.",
                404,
            )
        return self._status(manifest)

    def list(self, offset=0, limit=48):
        self._require_complete_recovery()
        with self.snapshot_lock:
            entries = [
                m for m in self.records.values()
                if m["state"] not in {"restored", "deleted", "failed"}
            ]
            entries.sort(key=lambda m: (m["removed_at"], m["removal_id"]), reverse=True)
            return {
                "items": [
                    copy.deepcopy(self._status(m)["entry"])
                    for m in entries[offset : offset + limit]
                ],
                "total": len(entries),
                # Known-byte subtotal only when any receipt lacks accounting.
                "managed_bytes": sum(e["managed_bytes"] or 0 for e in entries),
                "receipt_count": len(self.records) + self.unrecognized_entries,
                "receipt_limit": MAX_RECEIPTS,
                "accounting_complete": not self.unrecognized_entries and all(
                    e["managed_bytes"] is not None for e in entries
                ),
            }

    def purge(self, removal_id):
        with self.mutation_lock:
            self.status(removal_id)
            manifest = copy.deepcopy(self.records[removal_id])
            if manifest["state"] == "deleted":
                return
            if manifest["state"] not in {"removed", "delete_failed"}:
                raise problem(
                    "recovery_required",
                    "Only a confirmed retained payload can be permanently deleted",
                )
            parent = self.root / removal_id
            payload = parent / "record"
            with image_lock(self.storage / manifest["image_id"]):
                try:
                    directory(self.root)
                    directory(parent)
                    manifest.update(state="pending", intent="purge")
                    self._remember(manifest)
                    self._write(manifest)
                    if lexists(payload):
                        # Refuse symlinks/special files rather than following an
                        # unexpected tree. rmtree itself is fd-safe on supported OSes.
                        self._owned_payload(manifest, payload)
                        retained_bytes(payload)
                        shutil.rmtree(payload)
                    sync_directory(parent)
                    self._finish(manifest, "deleted")
                except OSError as exc:
                    manifest.update(
                        state="delete_failed",
                        error="Permanent deletion failed; reconcile before retrying",
                    )
                    try:
                        manifest["managed_bytes"] = (
                            retained_bytes(payload) if lexists(payload) else 0
                        )
                    except OSError:
                        pass  # Keep conservative last known bytes, never claim freed space.
                    self._remember(manifest)
                    raise problem("delete_failed", manifest["error"], 500) from exc

    def restore(self, removal_id, before_move):
        with self.mutation_lock:
            self.status(removal_id)
            manifest = copy.deepcopy(self.records[removal_id])
            if manifest["state"] == "restored":
                return self._status(manifest)
            if manifest["state"] != "removed":
                raise problem("recovery_required", "This removal is not safely restorable")
            folder = self.storage / manifest["image_id"]
            parent = self.root / removal_id
            payload = parent / "record"
            with image_lock(folder):
                # Early conflict is useful, but only kernel no-replace provides
                # the guarantee when a destination appears after this check.
                if lexists(folder):
                    raise problem(
                        "destination_exists",
                        "An existing photograph occupies this image ID; nothing was overwritten",
                    )
                # Metadata replacement and rename can change retained bytes
                # before failing; do not publish the pre-restore measurement.
                manifest.update(
                    state="pending", intent="restore", restore_token=str(uuid4()),
                    managed_bytes=None,
                )
                with self._transition(manifest):
                    directory(self.root)
                    directory(parent)
                    self._owned_payload(manifest, payload)
                    retained_bytes(payload)
                    record = read_json(payload / "metadata.json")
                    self._write(manifest)
                    record["record_token"] = manifest["restore_token"]
                    write_json(payload / "metadata.json", record)
                    before_move()
                    sync_tree(payload)
                    try:
                        rename_noreplace(payload, folder)
                    except FileExistsError as exc:
                        manifest["managed_bytes"] = retained_bytes(payload)
                        self._finish(manifest, "removed")
                        raise problem(
                            "destination_exists",
                            "An existing photograph occupies this image ID; nothing was overwritten",
                        ) from exc
                    sync_directory(parent)
                    sync_directory(self.storage)
                    return self._finish(manifest, "restored")

    def remove(self, image_id, request, before_move):
        removal_id = str(request.removal_id)
        folder = self.storage / image_id
        with self.mutation_lock, image_lock(folder):
            self._require_complete_recovery()
            old = self.records.get(removal_id)
            identity = request.model_dump(mode="json")
            if old:
                if old.get("request") != identity or old["image_id"] != image_id:
                    raise problem(
                        "operation_conflict", "Removal identifier belongs to a different request"
                    )
                if old["state"] not in {"removed", "restored", "deleted"}:
                    raise problem(
                        "recovery_required",
                        "Removal did not complete; reconcile its status before proceeding",
                    )
                return self._status(old)
            if len(self.records) + self.unrecognized_entries >= MAX_RECEIPTS:
                raise problem(
                    "receipt_capacity",
                    "Removal history is full; no retained photos or receipts were deleted",
                    507,
                )
            directory(folder)
            size = retained_bytes(folder)
            record = read_json(folder / "metadata.json")
            token = record_token(record)
            if (
                token != request.expected_record_token
                or (record.get("source") or {}).get("generation", "") != request.expected_generation
            ):
                raise problem(
                    "record_changed", "The photograph was replaced; select the current record again"
                )
            self.root.mkdir(mode=0o700, exist_ok=True)
            directory(self.root)
            sync_directory(self.storage)
            parent = self.root / removal_id
            parent.mkdir(mode=0o700)
            manifest = {
                "version": 1,
                "removal_id": removal_id,
                "image_id": image_id,
                "request": identity,
                "image": record,
                "removed_at": datetime.now(UTC).isoformat(),
                "managed_bytes": size,
                "state": "pending",
                "intent": "remove",
                "directory_identity": [folder.stat().st_dev, folder.stat().st_ino],
            }
            with self._transition(manifest):
                sync_directory(self.root)
                self._write(manifest)
                before_move()
                sync_tree(folder)
                rename_noreplace(folder, parent / "record")
                sync_directory(self.storage)
                sync_directory(parent)
                return self._finish(manifest, "removed")
