"""Process-local serial exports. Status never waits for native processing."""

import copy
import hashlib
import json
import os
import re
import stat
import threading
import weakref
import zipfile
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import tifffile
from fastapi import HTTPException

from .export_models import export_dimensions
from .export_storage import ExportStorage, PinnedDownload
from .imaging import decode, encode_export
from .lens import validate_lens
from .models import Adjustments
from .sources import DescriptorSource, changed_source, source_context, stat_identity
from .storage import check_record_token, image_lock

TERMINAL = {"succeeded", "partial", "failed", "cancelled"}
JANITOR_INTERVAL = 60


class Cancelled(Exception):
    pass


def output_names(filenames, format):
    used, names = set(), []
    extension = "jpg" if format == "jpeg" else "png"
    for filename in filenames:
        stem = filename.rsplit(".", 1)[0] if "." in filename else filename
        stem = re.sub(r"[^A-Za-z0-9._-]", "_", stem).strip(". ")[:120] or "photo"
        base = stem + "-edited"
        name, suffix = base + "." + extension, 2
        while name.lower() in used:
            name = f"{base}-{suffix}.{extension}"
            suffix += 1
        used.add(name.lower())
        names.append(name)
    return names


class SourceFailure(Exception):
    """An individual catalog/source access failure, not spool infrastructure."""


@contextmanager
def source_access():
    try:
        yield
    except (OSError, HTTPException) as exc:
        raise SourceFailure("Image unavailable or changed since capture") from exc


@contextmanager
def export_source(folder, record):
    # Only context entry and successful exit perform source I/O. Do not send
    # spool OSErrors through linked_file's source-I/O exception translation.
    context = _export_source(folder, record)
    with source_access():
        source = context.__enter__()
    try:
        yield source
    except BaseException:
        context.__exit__(GeneratorExit, GeneratorExit(), None)
        raise
    else:
        with source_access():
            context.__exit__(None, None, None)


@contextmanager
def _export_source(folder, record):
    # Linked validation owns its descriptor/hash/rewalk. Managed originals and
    # masters additionally retain a no-follow descriptor through encoding.
    with source_context(folder, record) as source:
        if record.get("source", {}).get("kind") == "linked":
            yield source
            return
        fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            before = os.fstat(fd)
            if not stat.S_ISREG(before.st_mode) or stat_identity(before) != record.get(
                "_export_source_identity"
            ):
                raise changed_source()

            def digest():
                result = hashlib.sha256()
                offset = 0
                while chunk := os.pread(fd, 1024 * 1024, offset):
                    offset += len(chunk)
                    if offset > before.st_size:
                        raise changed_source()
                    result.update(chunk)
                return result.digest()

            original = digest()
            yield DescriptorSource(fd)
            if (
                digest() != original
                or stat_identity(os.fstat(fd)) != stat_identity(before)
                or stat_identity(os.stat(source, follow_symlinks=False)) != stat_identity(before)
            ):
                raise changed_source()
        finally:
            os.close(fd)


def load_record(folder):
    # The batch admission path must not allocate unbounded catalog metadata.
    fd = os.open(folder / "metadata.json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        with os.fdopen(fd, "rb", closefd=False) as stream:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise ValueError("Invalid catalog record")
            content = stream.read(64 * 1024 + 1)
    finally:
        os.close(fd)
    if len(content) > 64 * 1024:
        raise ValueError("Catalog metadata exceeds export read budget")
    record = json.loads(content)
    record["adjustments"] = Adjustments.model_validate(record["adjustments"]).model_dump()
    if not isinstance(record.get("filename"), str) or len(record["filename"]) > 4096:
        raise ValueError("Invalid catalog filename")
    return record


def check_record(folder, record):
    with source_access():
        current = load_record(folder)
    keys = ("id", "source", "created_at", "kind", "width", "height", "filename")
    if any(current.get(k) != record.get(k) for k in keys):
        raise changed_source()


class ExportJobs:
    def __init__(self, storage, heavy_lock, admission):
        self.storage, self.heavy_lock, self.admission = storage, heavy_lock, admission
        self.lock = threading.RLock()
        self.jobs = {}
        self.requests = {}
        self.pending_requests = {}
        self.cancelled_requests = {}
        self.active = None
        self.protected = set()
        self.root = storage / ".exports"
        self.spool = ExportStorage(self.root)
        self.spool.recover()
        self.janitor = None

    def get(self, job_id):
        with self.lock:
            if job_id not in self.jobs or self.jobs[job_id].get("removing"):
                raise HTTPException(
                    404, "Export not found; prepared files expire on server restart"
                )
            return copy.deepcopy(self.jobs[job_id]["public"])

    def uses_source(self, image_id):
        with self.lock:
            return image_id in self.protected

    def cancel(self, job_id):
        with self.lock:
            public = self.get(job_id)
            if public["status"] not in TERMINAL or (
                self.active == job_id and not self.jobs[job_id].get("cleanup_failed")
            ):
                self.jobs[job_id]["cancel"].set()
                self.jobs[job_id]["public"].update(
                    cancel_requested=True,
                    stage="Cancellation requested; waiting for current operation",
                )
            return self.get(job_id)

    def check(self, job_id):
        if self.jobs[job_id]["cancel"].is_set():
            raise Cancelled()

    def prune_cancelled_requests(self):
        # Called only under the short registry lock; never scan the filesystem.
        now = datetime.now(UTC)
        for request_id, deadline in list(self.cancelled_requests.items()):
            if deadline <= now:
                self.cancelled_requests.pop(request_id)

    def cancel_request(self, request_id):
        with self.lock:
            self.prune_cancelled_requests()
            if request_id not in self.cancelled_requests and len(self.cancelled_requests) >= 200:
                raise HTTPException(409, "Cancellation history is full; retry after markers expire")
            self.cancelled_requests[request_id] = datetime.now(UTC) + timedelta(hours=1)
            pending = self.pending_requests.get(request_id)
            if pending is not None:
                pending["cancel"].set()
            job_id = self.requests.get(request_id)
            job = None
            if job_id is not None and not self.jobs[job_id]["removing"]:
                job = self.cancel(job_id)
            return {"request_id": request_id, "cancelled": True, "job": job}

    def by_request(self, request_id):
        with self.lock:
            self.prune_cancelled_requests()
            job_id = self.requests.get(request_id)
            if job_id is not None:
                return self.get(job_id)
            pending = self.pending_requests.get(request_id)
            if request_id in self.cancelled_requests or (pending and pending["cancel"].is_set()):
                raise HTTPException(410, "Export request cancelled before admission")
            if pending is not None:
                raise HTTPException(425, "Export admission pending", headers={"Retry-After": "1"})
            raise HTTPException(404, "Export request not found; jobs expire on server restart")

    def start(self, request):
        request_id = str(request.client_request_id)
        with self.lock:
            self.prune_cancelled_requests()
            existing = self.requests.get(request_id)
            pending = self.pending_requests.get(request_id)
            previous = (
                self.jobs[existing]["request"]
                if existing
                else (pending["request"] if pending else None)
            )
            if previous is not None:
                if previous != request:
                    raise HTTPException(
                        409, "Request UUID already used with different export settings"
                    )
                return self.by_request(request_id)
            if request_id in self.cancelled_requests:
                raise HTTPException(410, "Export request cancelled before admission")
            if len(self.pending_requests) >= 200:
                raise HTTPException(409, "Too many pending export requests; retry shortly")
            pending = {"request": request.model_copy(deep=True), "cancel": threading.Event()}
            self.pending_requests[request_id] = pending
        try:
            return self._start(pending["request"], pending["cancel"])
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(503, "Export admission failed; retry preparation") from exc
        finally:
            with self.lock:
                self.pending_requests.pop(request_id, None)

    @staticmethod
    def check_admission(cancel):
        if cancel.is_set():
            raise HTTPException(410, "Export request cancelled before admission")

    def _start(self, request, cancel):
        self.check_admission(cancel)
        self.expire()
        job_id = str(uuid4())
        protected = {str(i.image_id) for i in request.items}
        with self.lock:
            self.check_admission(cancel)
            if len(self.jobs) >= 8:
                raise HTTPException(409, "Prepared export history is full; discard old results")
            if self.spool.blocked or not self.admission.acquire(False):
                raise HTTPException(
                    409,
                    "Another export or stacking job is active, or export cleanup needs attention",
                )
            self.active = job_id
            self.protected = protected
        try:
            items, records = [], []
            for target in request.items:
                self.check_admission(cancel)
                record = {}
                try:
                    folder = self.storage / str(target.image_id)
                    with image_lock(folder):
                        record = load_record(folder)
                        check_record_token(record, target.expected_record_token)
                        if record.get("source", {}).get("generation") != target.expected_generation:
                            raise changed_source()
                        if (
                            target.edit_source == "saved"
                            and Adjustments.model_validate(record["adjustments"])
                            != target.adjustments
                        ):
                            raise HTTPException(409, "Saved edits changed since capture")
                    dimensions = export_dimensions(
                        record["width"],
                        record["height"],
                        target.adjustments,
                        request.settings.resize,
                    )
                    if record.get("source", {}).get("kind") != "linked":
                        name = (
                            "master.tif"
                            if record.get("kind") in {"hdr", "focus", "noise"}
                            else "original"
                        )
                        info = os.stat(folder / name, follow_symlinks=False)
                        maximum = (
                            50_000_000 * 12 + 1024**2 if name == "master.tif" else 64 * 1024**2
                        )
                        if not stat.S_ISREG(info.st_mode) or info.st_size > maximum:
                            raise ValueError("Source exceeds export read budget")
                        record["_export_source_identity"] = stat_identity(info)
                    error = None
                except (OSError, HTTPException, ValueError, KeyError, TypeError):
                    error, dimensions = "Image unavailable or changed since capture", (None, None)
                self.check_admission(cancel)
                records.append(record)
                items.append(
                    {
                        "id": str(uuid4()),
                        "image_id": str(target.image_id),
                        "filename": record.get("filename", str(target.image_id)),
                        "output_name": "",
                        "width": dimensions[0],
                        "height": dimensions[1],
                        "edit_source": target.edit_source,
                        "status": "failed" if error else "pending",
                        "error": error,
                        "bytes": None,
                        "download_url": None,
                    }
                )
            for item, name in zip(
                items, output_names([i["filename"] for i in items], request.settings.format)
            ):
                item["output_name"] = name
            public = {
                "id": job_id,
                "client_request_id": str(request.client_request_id),
                "status": "queued",
                "stage": "Queued",
                "current_item_id": None,
                "cancel_requested": False,
                "created_at": datetime.now(UTC).isoformat(),
                "expires_at": None,
                "settings": request.settings.model_dump(),
                "counts": {},
                "items": items,
                "archive": {
                    "status": "not_needed" if len(items) == 1 else "pending",
                    "url": None,
                    "bytes": None,
                    "error": None,
                },
            }
            with self.lock:
                self.check_admission(cancel)
                self.jobs[job_id] = {
                    "public": public,
                    "request": request.model_copy(deep=True),
                    "records": records,
                    "cancel": cancel,
                    "pins": 0,
                    "removing": False,
                }
                self.requests[str(request.client_request_id)] = job_id
                self.recount(public)
            self.schedule_expiry()
            threading.Thread(target=self.run, args=(job_id,), daemon=True).start()
        except Exception as exc:
            with self.lock:
                self.jobs.pop(job_id, None)
                self.requests.pop(str(request.client_request_id), None)
                self.active = None
                self.protected.clear()
                self.admission.release()
            if isinstance(exc, HTTPException):
                raise
            raise HTTPException(503, "Export admission failed; retry preparation") from exc
        return self.get(job_id)

    @staticmethod
    def recount(public):
        items = public["items"]
        counts = {
            state: sum(i["status"] == state for i in items)
            for state in ("succeeded", "failed", "cancelled", "skipped")
        }
        public["counts"] = dict(total=len(items), completed=sum(counts.values()), **counts)

    def render_item(self, job_id, item, target, record):
        with self.heavy_lock:
            return self._render_item(job_id, item, target, record)

    def _render_item(self, job_id, item, target, record):
        job = self.jobs[job_id]
        request, public = job["request"], job["public"]
        folder, work = self.storage / item["image_id"], self.root / job_id
        linear = None
        with self.lock:
            public.update(stage="Rendering", current_item_id=item["id"])
            item["status"] = "running"
        try:
            self.check(job_id)
            with image_lock(folder):
                check_record(folder, record)
            with export_source(folder, record) as source:
                with source_access():
                    context = validate_lens(folder, record, target.adjustments.lens)
                    linear = (
                        tifffile.memmap(source, mode="r")
                        if record.get("kind") in {"hdr", "focus", "noise"}
                        else decode(source, record["is_raw"])
                    )
                self.check(job_id)
                if (linear.shape[1], linear.shape[0]) != (record["width"], record["height"]):
                    raise changed_source()
                with self.spool.spool(work / "staging", check=lambda: self.check(job_id)) as stream:
                    encode_export(
                        linear,
                        target.adjustments,
                        request.settings,
                        stream,
                        lens_context=context,
                        check=lambda: self.check(job_id),
                    )
                    stream.flush()
                mapping = getattr(linear, "_mmap", None)
                if mapping is not None:
                    mapping.close()
                linear = None
            with image_lock(folder):
                check_record(folder, record)
                self.check(job_id)
                size = self.spool.publish(work / "staging", work / item["id"])
            with self.lock:
                self.check(job_id)
                item.update(
                    status="succeeded",
                    bytes=size,
                    download_url=f"/api/export/jobs/{job_id}/files/{item['id']}",
                )
        finally:
            mapping = getattr(linear, "_mmap", None)
            if mapping is not None:
                mapping.close()
            try:
                self.spool.remove(work / "staging")
                if item["status"] != "succeeded":
                    self.spool.remove(work / item["id"])
            except OSError:
                with self.spool.lock:
                    self.spool.blocked_cleanup.add(work)
                raise

    def run(self, job_id):
        job = self.jobs[job_id]
        public, request = job["public"], job["request"]
        try:
            self.spool.create_job(self.root / job_id)
            with self.lock:
                public.update(status="running")
            infrastructure_failed = False
            for item, target, record in zip(public["items"], request.items, job["records"]):
                if item["status"] == "failed":
                    continue
                if infrastructure_failed:
                    with self.lock:
                        item.update(status="skipped", error="Skipped after storage failure")
                    continue
                if job["cancel"].is_set():
                    with self.lock:
                        item.update(status="skipped", error="Skipped after cancellation")
                    continue
                try:
                    self.render_item(job_id, item, target, record)
                except Cancelled:
                    with self.lock:
                        item.update(status="cancelled", error="Cancelled before publication")
                except SourceFailure:
                    with self.lock:
                        item.update(
                            status="failed", error="Image unavailable or changed since capture"
                        )
                except OSError:
                    infrastructure_failed = True
                    with self.lock:
                        item.update(
                            status="failed", error="Export storage failed or quota exceeded"
                        )
                except Exception:  # noqa: BLE001 - isolate native/encoder failures at job boundary
                    with self.lock:
                        item.update(
                            status="failed", error="Export failed; check source and local storage"
                        )
                with self.lock:
                    self.recount(public)
            if len(public["items"]) > 1 and not infrastructure_failed:
                self.build_archive(job_id)
            elif len(public["items"]) > 1:
                with self.lock:
                    public["archive"].update(
                        status="failed", error="Storage failure; retry ZIP after freeing disk space"
                    )
        except Exception:  # noqa: BLE001 - isolate native/encoder failures at job boundary
            with self.lock:
                first = True
                for item in public["items"]:
                    if item["status"] in {"pending", "running"}:
                        item.update(
                            status="failed" if first else "skipped",
                            error="Export infrastructure failed",
                        )
                        first = False
                if public["archive"]["status"] in {"pending", "running"}:
                    public["archive"].update(status="failed", error="Export infrastructure failed")
        finally:
            with self.lock:
                self.recount(public)
                count = public["counts"]
                status = (
                    "succeeded"
                    if count["succeeded"] == count["total"]
                    else "partial"
                    if count["succeeded"]
                    else "failed"
                )
                if job["cancel"].is_set():
                    status = "cancelled"
                public.update(
                    status=status,
                    stage="Complete",
                    current_item_id=None,
                    expires_at=(datetime.now(UTC) + timedelta(hours=1)).isoformat(),
                )
                if self.root / job_id in self.spool.blocked_cleanup:
                    public["stage"] = "Cleanup failed; discard prepared files to retry cleanup"
                    job["cleanup_failed"] = True
                else:
                    self.active = None
                    self.protected.clear()
                    self.admission.release()

    def build_archive(self, job_id):
        job = self.jobs[job_id]
        public = job["public"]
        work = self.root / job_id
        with self.lock:
            public["archive"].update(status="running", url=None, bytes=None, error=None)
            public["stage"] = "Preparing ZIP"
        try:
            self.check(job_id)
            with self.spool.spool(
                work / "archive-staging", archive=True, check=lambda: self.check(job_id)
            ) as stream:
                with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_STORED) as archive:
                    for item in public["items"]:
                        if item["status"] != "succeeded":
                            continue
                        self.check(job_id)
                        with (
                            self.spool.open_read(work / item["id"]) as source,
                            archive.open(item["output_name"], "w") as target,
                        ):
                            while chunk := source.read(1024 * 1024):
                                self.check(job_id)
                                target.write(chunk)
                    archive.writestr(
                        "manifest.json",
                        json.dumps({"items": self.get(job_id)["items"]}, ensure_ascii=True),
                    )
                stream.flush()
            self.check(job_id)
            size = self.spool.publish(work / "archive-staging", work / "archive")
            with self.lock:
                self.check(job_id)
                public["archive"].update(
                    status="ready", url=f"/api/export/jobs/{job_id}/archive", bytes=size
                )
        except Cancelled:
            with self.lock:
                public["archive"].update(
                    status="cancelled", error="ZIP cancelled; prepared images retained"
                )
        except Exception:  # noqa: BLE001 - isolate native/encoder failures at job boundary
            with self.lock:
                public["archive"].update(
                    status="failed", error="ZIP preparation failed; prepared images retained"
                )
        finally:
            self.spool.remove(work / "archive-staging")
            if public["archive"]["status"] != "ready":
                self.spool.remove(work / "archive")

    def retry_archive(self, job_id):
        with self.lock:
            public = self.get(job_id)
            if public["status"] not in TERMINAL or self.active is not None:
                raise HTTPException(409, "Export work is active")
            if self.spool.blocked:
                raise HTTPException(409, "Export cleanup needs attention")
            if len(public["items"]) < 2 or not public["counts"]["succeeded"]:
                raise HTTPException(409, "No batch files to archive")
            if public["archive"]["status"] == "ready":
                return public
            if not self.admission.acquire(False):
                raise HTTPException(409, "Another export or stacking job is active")
            self.active = job_id
            self.jobs[job_id]["cancel"].clear()
            self.jobs[job_id]["public"].update(cancel_requested=False, stage="Preparing ZIP")
            self.jobs[job_id]["public"]["archive"]["status"] = "pending"

        def worker():
            try:
                self.build_archive(job_id)
            except OSError:
                # File reservations remain until explicit, verified cleanup.
                with self.spool.lock:
                    self.spool.blocked_cleanup.add(self.root / job_id)
            finally:
                with self.lock:
                    if self.root / job_id in self.spool.blocked_cleanup:
                        self.jobs[job_id]["cleanup_failed"] = True
                        self.jobs[job_id]["public"]["stage"] = (
                            "Cleanup failed; discard prepared files to retry cleanup"
                        )
                    else:
                        result = self.jobs[job_id]["public"]
                        result["stage"] = (
                            "Complete"
                            if result["archive"]["status"] == "ready"
                            else result["archive"]["error"] or "ZIP preparation failed"
                        )
                        self.active = None
                        self.admission.release()

        try:
            threading.Thread(target=worker, daemon=True).start()
        except RuntimeError as exc:
            with self.lock:
                self.jobs[job_id]["public"]["archive"].update(
                    status="failed", error="ZIP worker unavailable; retry"
                )
                self.jobs[job_id]["public"]["stage"] = "ZIP worker unavailable; retry"
                self.active = None
                self.admission.release()
            raise HTTPException(503, "ZIP worker unavailable; prepared files retained") from exc
        return self.get(job_id)

    def schedule_expiry(self):
        with self.lock:
            if self.janitor is not None or not self.jobs:
                return
            reference = weakref.ref(self)

            def tick():
                manager = reference()
                if manager is None:
                    return
                try:
                    manager.expire()
                finally:
                    with manager.lock:
                        manager.janitor = None
                    manager.schedule_expiry()

            self.janitor = threading.Timer(JANITOR_INTERVAL, tick)
            self.janitor.daemon = True
            try:
                self.janitor.start()
            except RuntimeError:
                self.janitor = None
                raise

    def expire(self):
        now = datetime.now(UTC)
        with self.lock:
            expired = [
                job_id
                for job_id, job in self.jobs.items()
                if job["public"]["expires_at"] is not None
                and datetime.fromisoformat(job["public"]["expires_at"]) <= now
                and self.active != job_id
                and not job["pins"]
                and not job["removing"]
            ]
        for job_id in expired:
            try:
                self.discard(job_id)
            except (HTTPException, OSError):
                pass  # Reservation retained; cleanup never authorizes more space.

    def discard(self, job_id):
        with self.lock:
            public = self.get(job_id)
            job = self.jobs[job_id]
            if (
                public["status"] not in TERMINAL
                or (self.active == job_id and not job.get("cleanup_failed"))
                or job["pins"]
            ):
                raise HTTPException(409, "Export is active or downloading; wait before discarding")
            job["removing"] = True
        try:
            self.spool.discard(self.root / job_id)
            with self.lock:
                self.requests.pop(public["client_request_id"], None)
                self.jobs.pop(job_id)
                if job.get("cleanup_failed") and self.active == job_id:
                    self.active = None
                    self.protected.clear()
                    self.admission.release()
        finally:
            # Also restore visibility after unexpected exceptions or interruption;
            # never replace the diagnostic exception with a synthetic 404.
            with self.lock:
                job["removing"] = False

    def download(self, job_id, item_id):
        with self.lock:
            public = self.get(job_id)
            item = next(
                (
                    item
                    for item in public["items"]
                    if item["id"] == item_id and item["status"] == "succeeded"
                ),
                None,
            )
            if item_id == "archive" and public["archive"]["status"] == "ready":
                item = {"output_name": "raw-studio-export.zip", "bytes": public["archive"]["bytes"]}
            if item is None or (
                public["expires_at"] is not None
                and datetime.fromisoformat(public["expires_at"]) <= datetime.now(UTC)
            ):
                raise HTTPException(404, "Prepared image not found or expired")
            self.jobs[job_id]["pins"] += 1

        def release():
            with self.lock:
                self.jobs[job_id]["pins"] -= 1

        stream = None
        try:
            stream = self.spool.open_read(self.root / job_id / item_id)
            return PinnedDownload(
                stream,
                release,
                media_type="application/zip"
                if item_id == "archive"
                else "image/" + public["settings"]["format"],
                headers={
                    "Cache-Control": "no-store",
                    "Content-Length": str(item["bytes"]),
                    "Content-Disposition": f'attachment; filename="{item["output_name"]}"',
                },
            )
        except BaseException:
            try:
                if stream is not None:
                    stream.close()
            finally:
                release()
            raise
