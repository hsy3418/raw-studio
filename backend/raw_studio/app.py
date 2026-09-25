import asyncio
import hashlib
import os
import shutil
import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

import anyio
import numpy as np
import rawpy
import tifffile
from fastapi import FastAPI, Header, HTTPException, Query, Request, Response, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse

from .browsing_previews import BrowsingPreviewCache
from .detail import DetailNoStoreMiddleware, detail_payload, effective_adjustments
from .edit_transfer import ApplyEdits, GuardedSave, check_expected, merge_transfer
from .exposure import capture_metadata
from .focus_jobs import FocusJobs
from .folder_browser import BrowserEntries, BrowserPath, FolderNavigator, trusted_places
from .folders import FolderPath, FolderRegistry
from .hdr_jobs import HDRJobs
from .imaging import decode, downsample, export_image, preview_payload
from .imports import find_duplicate, import_stage, regular_file
from .lens import lens_profiles, validate_lens
from .models import (
    Adjustments,
    DetailRequest,
    ExportRequest,
    FocusRequest,
    HDRRequest,
    NoiseRequest,
    Review,
    ReviewPatch,
    WhiteBalanceRequest,
)
from .noise_jobs import NoiseJobs
from .presets import PortablePreset, PresetStore, RenamePreset
from .preview_process import cancellation_scope
from .security import LocalOnlyMiddleware
from .source_cache import SourceCache
from .sources import DescriptorSource, relative_parts, source_context, stat_identity
from .storage import check_record_token, image_lock, load_record, save_record, sync_directory
from .thumbnails import get_thumbnail
from .white_balance import white_balance_payload

ROOT = Path(__file__).resolve().parents[2]
HEAVY_LOCK = threading.Lock()
MAX_UPLOAD_BYTES = 64 * 1024 * 1024
RAW_EXTENSIONS = {".cr2", ".dng", ".nef", ".arw", ".raf", ".rw2", ".orf", ".pef"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"}


def create_app(data_dir=None, *, places_factory=trusted_places):
    app = FastAPI(title="RAW Studio", version="0.1.0")
    app.add_middleware(LocalOnlyMiddleware)
    # Outermost user middleware: security rejections are no-store too.
    app.add_middleware(DetailNoStoreMiddleware)
    storage = Path(data_dir or os.environ.get("RAW_STUDIO_DATA_DIR", ROOT / ".local-data"))
    app.state.data_dir = storage
    thumbnail_limiter = anyio.CapacityLimiter(2)
    # Detail inspection has its own single slot; it never queues behind stacking.
    detail_admission = threading.Lock()
    detail_limiter = anyio.CapacityLimiter(1)
    metadata_limiter = anyio.CapacityLimiter(2)
    source_cache = SourceCache(storage)
    app.state.source_cache = source_cache
    admission = threading.Lock()
    jobs = HDRJobs(storage, HEAVY_LOCK, admission)
    app.state.hdr_jobs = jobs
    focus_jobs = FocusJobs(storage, HEAVY_LOCK, admission)
    app.state.focus_jobs = focus_jobs
    noise_jobs = NoiseJobs(storage, HEAVY_LOCK, admission)
    app.state.noise_jobs = noise_jobs
    from .export_jobs import ExportJobs
    from .export_models import ExportJobRequest
    export_jobs = ExportJobs(storage, HEAVY_LOCK, admission)
    app.state.export_jobs = export_jobs

    @app.post("/api/export/jobs", status_code=202)
    def start_export(request: ExportJobRequest):
        return export_jobs.start(request)

    @app.get("/api/export/requests/{request_id}")
    async def export_by_request(request_id: UUID):
        return export_jobs.by_request(str(request_id))

    @app.post("/api/export/requests/{request_id}/cancel")
    async def cancel_export_request(request_id: UUID):
        return export_jobs.cancel_request(str(request_id))

    @app.get("/api/export/jobs/{job_id}")
    async def export_status(job_id: UUID):
        return export_jobs.get(str(job_id))

    @app.post("/api/export/jobs/{job_id}/cancel")
    async def cancel_export(job_id: UUID):
        return export_jobs.cancel(str(job_id))

    @app.delete("/api/export/jobs/{job_id}", status_code=204)
    def discard_export(job_id: UUID):
        export_jobs.discard(str(job_id))
        return Response(status_code=204)

    @app.post("/api/export/jobs/{job_id}/archive", status_code=202)
    def retry_export_archive(job_id: UUID):
        return export_jobs.retry_archive(str(job_id))

    @app.get("/api/export/jobs/{job_id}/archive")
    def export_archive(job_id: UUID):
        return export_jobs.download(str(job_id), "archive")

    @app.get("/api/export/jobs/{job_id}/files/{item_id}")
    def export_download(job_id: UUID, item_id: UUID):
        return export_jobs.download(str(job_id), str(item_id))

    @app.exception_handler(RequestValidationError)
    def invalid_request(request, exc):
        # Never echo raw user input (NaN is not JSON serializable) or traceback paths.
        errors = [{key: error[key] for key in ("loc", "msg", "type")} for error in exc.errors()]
        return JSONResponse({"detail": errors}, status_code=422)

    @app.exception_handler(FileNotFoundError)
    def missing_image(request, exc):
        return JSONResponse(
            {"detail": "Image not found"}, status_code=404, headers={"Cache-Control": "no-store"}
        )

    @app.exception_handler(OSError)
    def storage_error(request, exc):
        return JSONResponse({"detail": "Local storage operation failed"}, status_code=500)

    presets = PresetStore(storage)

    @app.get("/api/presets")
    def list_presets():
        return presets.list()

    @app.post("/api/presets", status_code=201)
    def create_preset(document: PortablePreset):
        return presets.create(document)

    @app.patch("/api/presets/{preset_id}")
    def rename_preset(preset_id: UUID, request: RenamePreset):
        return presets.rename(preset_id, request)

    @app.get("/api/presets/{preset_id}/export")
    def export_preset(preset_id: UUID):
        return presets.export(preset_id)

    @app.delete("/api/presets/{preset_id}", status_code=204)
    def delete_preset(preset_id: UUID, expected_revision: int = Query(..., ge=1)):
        presets.delete(preset_id, expected_revision)
        return Response(status_code=204)

    @app.get("/api/health")
    def health():
        return {"status": "ok", "raw_supported": bool(rawpy.libraw_version), "version": "0.1.0"}

    folders = FolderRegistry(storage)
    folders.recover(HEAVY_LOCK)
    navigator = FolderNavigator(folders, places_factory)

    @app.get("/api/folder-browser/places")
    def folder_places():
        return {"places": navigator.places()}

    @app.post("/api/folder-browser/entries")
    async def browser_entries(request: BrowserEntries):
        return await anyio.to_thread.run_sync(
            navigator.entries, request, limiter=metadata_limiter)

    @app.post("/api/folder-browser/register", status_code=201)
    async def browser_register(request: BrowserPath):
        return await anyio.to_thread.run_sync(
            navigator.register, request, limiter=metadata_limiter)

    @app.get('/api/folders')
    def list_folders():
        return folders.list()

    @app.post('/api/folders', status_code=201)
    def register_folder(request: FolderPath):
        return folders.register(request.path)

    @app.get('/api/folders/{folder_id}/entries')
    async def folder_entries(folder_id: UUID, directory: str = '',
                             offset: int = Query(0, ge=0), limit: int = Query(48, ge=1, le=200)):
        return await anyio.to_thread.run_sync(
            folders.entries, folder_id, directory, offset, limit, limiter=metadata_limiter)

    folder_limiter = anyio.CapacityLimiter(1)
    browsing_limiter = anyio.CapacityLimiter(2)
    browsing_cache = BrowsingPreviewCache(storage)
    app.state.browsing_cache = browsing_cache

    def prepare_folder_image(folder_id, path):
        browsing_cache.discard(folder_id, path)
        record = folders.prepare(folder_id, path, HEAVY_LOCK)
        browsing_cache.discard(folder_id, path)
        return record

    @app.post('/api/folders/{folder_id}/open')
    async def open_folder_image(folder_id: UUID, request: FolderPath):
        return await anyio.to_thread.run_sync(
            prepare_folder_image, folder_id, request.path, limiter=folder_limiter)

    def validated_thumbnail(folder):
        record = load_record(folder)
        linked = record.get('source', {}).get('kind') == 'linked'
        entered = False
        try:
            with source_context(folder, record):
                entered = True
                content = get_thumbnail(folder)
            return content, 'online' if linked else None
        except HTTPException as exc:
            if entered or not linked or exc.status_code != 409 or (
                exc.detail != 'Folder disconnected or unavailable'
            ):
                raise
        # An unavailable original permits a labelled cached derivative, never
        # a changed or unsafe source. get_thumbnail still revalidates generation.
        return get_thumbnail(folder), 'offline'

    def prepare_folder_thumbnail(folder_id, path):
        relative_parts(path)
        folders.get(folder_id)
        folder = storage / folders.image_id(folder_id, path)
        if (folder / 'metadata.json').exists():
            return (*validated_thumbnail(folder), 'saved-edits')
        # No publication stripe here: prepare holds those through full RAW work.
        # Explicit open invalidates in-flight browsing tokens; recheck the atomic
        # metadata publication so a concurrently indexed record wins this route.
        try:
            content = browsing_cache.get(folder_id, path)
        except HTTPException as exc:
            # A cold isolated preview can outlive an explicit Add. Only the
            # invalidated-generation signal may select the newly published,
            # independently source-validated saved derivative; never hide a
            # decoder/source failure or revive the discarded browsing entry.
            if (exc.status_code == 503
                    and exc.detail == 'Preview generation changed; retry shortly'
                    and (folder / 'metadata.json').exists()):
                return (*validated_thumbnail(folder), 'saved-edits')
            raise
        if (folder / 'metadata.json').exists():
            browsing_cache.discard(folder_id, path)
            return (*validated_thumbnail(folder), 'saved-edits')
        return (*content, 'browsing-preview')

    @app.get('/api/folders/{folder_id}/thumbnail')
    async def folder_thumbnail(folder_id: UUID, path: str):
        with cancellation_scope():
            # Retain the async worker slot until its source scope/child cleanup
            # completes, even if raw Task.cancel() interrupts the HTTP caller.
            work = asyncio.create_task(anyio.to_thread.run_sync(
                prepare_folder_thumbnail, folder_id, path, limiter=browsing_limiter))
            work.add_done_callback(lambda done: None if done.cancelled() else done.exception())
            content, status, kind = await asyncio.shield(work)
        return Response(content, media_type='image/jpeg',
                        headers={'Cache-Control': 'no-store', 'X-Source-Status': status,
                                 'X-Thumbnail-Kind': kind})

    @app.post("/api/images", status_code=201)
    def import_image(file: UploadFile, response: Response,
                     x_import_duplicate_policy: Literal["skip", "copy"] | None = Header(default=None)):
        try:
            extension = Path(file.filename or "").suffix.lower()
            if extension not in RAW_EXTENSIONS | IMAGE_EXTENSIONS:
                raise HTTPException(415, "Unsupported file extension")
            if file.size is not None and file.size > MAX_UPLOAD_BYTES:
                raise HTTPException(413, "File exceeds the 64 MiB upload limit")
            image_id = str(uuid4())
            with HEAVY_LOCK, import_stage(storage, image_id) as stage:
                with stage.create_file("original") as target:
                    total = 0
                    digest = hashlib.sha256()
                    while chunk := file.file.read(min(1024 * 1024, MAX_UPLOAD_BYTES + 1 - total)):
                        total += len(chunk)
                        if total > MAX_UPLOAD_BYTES:
                            raise HTTPException(413, "File exceeds the 64 MiB upload limit")
                        digest.update(chunk)
                        target.write(chunk)
                    target.flush()
                    os.fsync(target.fileno())
                    original_identity = stat_identity(os.fstat(target.fileno()))
                if x_import_duplicate_policy == "skip":
                    record = find_duplicate(storage, total, digest.hexdigest())
                    if record is not None:
                        response.status_code = 200
                        response.headers["X-Import-Outcome"] = "duplicate"
                        return record
                is_raw = extension in RAW_EXTENSIONS
                with regular_file(stage.fd, "original") as (source_fd, info):
                    if stat_identity(info) != original_identity:
                        raise HTTPException(503, "Import source changed before decoding")
                    source = DescriptorSource(source_fd)
                    linear = decode(source, is_raw)
                    height, width = linear.shape[:2]
                    capture = capture_metadata(source, include_lens=True)
                stage.validate()
                record = {
                    "id": image_id,
                    "filename": file.filename,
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
                }
                with stage.create_file("preview.npy") as preview:
                    np.save(preview, downsample(linear), allow_pickle=False)
                    preview.flush()
                    os.fsync(preview.fileno())
                stage.save_record(record)
                stage.validate()
                os.fsync(stage.root)
                stage.published = True
                response.headers["X-Import-Outcome"] = "added"
                return record
        finally:
            file.file.close()

    @app.post("/api/images/{image_id}/preview")
    def preview(image_id: UUID, adjustments: Adjustments, response: Response):
        with HEAVY_LOCK:
            folder = storage / str(image_id)
            record = load_record(folder)
            with source_context(folder, record):
                context = validate_lens(folder, record, adjustments.lens)
                linear = np.load(folder / "preview.npy", allow_pickle=False)
                response.headers["Cache-Control"] = "no-store"
                return preview_payload(linear, adjustments, full_size=(record["width"], record["height"]),
                                       **({"lens_context": context} if context else {}))

    @app.get("/api/images/{image_id}/lens-profiles")
    def get_lens_profiles(image_id: UUID):
        folder = storage / str(image_id)
        record = load_record(folder)
        with source_context(folder, record):
            return lens_profiles(folder, record)

    @app.get("/api/images/{image_id}/thumbnail")
    async def thumbnail(image_id: UUID, request: Request):
        # Wait asynchronously on a separate budget; never occupy the shared
        # request pool with thumbnail waiters or take the stacking lock.
        content, source_status = await anyio.to_thread.run_sync(
            validated_thumbnail, storage / str(image_id), limiter=thumbnail_limiter
        )
        etag = '"' + hashlib.sha256(content).hexdigest() + '"'
        headers = {
            "Cache-Control": "private, no-cache, must-revalidate",
            "ETag": etag,
            "X-Thumbnail-Kind": "saved-edits",
            "Cross-Origin-Resource-Policy": "same-origin",
            "X-Content-Type-Options": "nosniff",
        }
        if source_status is not None:
            headers["X-Source-Status"] = source_status
        conditions = request.headers.get("if-none-match", "").split(",")
        if any(value.strip().removeprefix("W/") in {etag, "*"} for value in conditions):
            return Response(status_code=304, headers=headers)
        return Response(content, media_type="image/jpeg", headers=headers)

    @app.get("/api/images")
    async def list_images():
        return await anyio.to_thread.run_sync(read_images, limiter=metadata_limiter)

    def read_images():
        # metadata.json is atomically published; private job results are deeper
        # than this glob. A concurrent deletion may remove a discovered record.
        records = []
        for path in storage.glob("*/metadata.json"):
            try:
                records.append(load_record(path.parent))
            except FileNotFoundError:
                continue
        return sorted(records, key=lambda r: r["created_at"], reverse=True)

    @app.patch("/api/images/{image_id}/review")
    def save_review(image_id: UUID, review: ReviewPatch, x_record_token: str | None = Header(None)):
        folder = storage / str(image_id)
        # Metadata only: no source validation, rendering or heavy-operation lock.
        # Re-read inside the same lock as edits/deletion; never publish a stale
        # snapshot or recreate a deleted image directory.
        with image_lock(folder):
            record = load_record(folder, hydrate_adjustments=False)
            check_record_token(record, x_record_token)
            record["review"].update(review.model_dump(exclude_unset=True))
            save_record(folder, record)
            return {"id": record["id"], "review": record["review"]}

    def publish_edits(folder, record):
        try:
            save_record(folder, record)
        except OSError as exc:
            # Rename may already be visible; never restore an old record here.
            raise HTTPException(500, "Edit persistence failed; outcome uncertain. "
                                "Read this photo and explicitly reconcile before saving again.") from exc

    @app.get("/api/images/{image_id}")
    def get_image(image_id: UUID, response: Response):
        # Reconciliation must observe the authoritative record, not a cached GET.
        response.headers["Cache-Control"] = "no-store"
        folder = storage / str(image_id)
        with image_lock(folder):
            return load_record(folder)

    @app.post("/api/images/{image_id}/apply-edits")
    def apply_edits(image_id: UUID, request: ApplyEdits, x_record_token: str | None = Header(None)):
        with HEAVY_LOCK:
            folder = storage / str(image_id)
            with image_lock(folder):
                record = load_record(folder, hydrate_adjustments=False)
                check_record_token(record, x_record_token)
                settings, raw = merge_transfer(record, request)
                if "hdr" in request.transfer.categories and record.get("kind") != "hdr":
                    raise HTTPException(422, "HDR tone mapping requires an HDR target")
                validate_lens(folder, record, settings.lens)
                if "lens" in request.transfer.categories and settings.lens.profile is not None:
                    applicable = lens_profiles(folder, record)
                    if not any(p["id"] == settings.lens.profile for p in applicable["profiles"]):
                        raise HTTPException(422, "Transferred lens profile is unavailable for this target")
                changed = settings != Adjustments.model_validate(record["adjustments"])
                if changed:
                    record["adjustments"] = raw
                    publish_edits(folder, record)
                return {"image": {**record, "adjustments": settings.model_dump()}, "changed": changed}

    @app.put("/api/images/{image_id}/adjustments")
    def save_adjustments(image_id: UUID, adjustments: Adjustments | GuardedSave, x_record_token: str | None = Header(None)):
        with HEAVY_LOCK:
            folder = storage / str(image_id)
            with image_lock(folder):
                record = load_record(folder)
                check_record_token(record, x_record_token)
                guarded = isinstance(adjustments, GuardedSave)
                if guarded:
                    check_expected(record, adjustments)
                    adjustments = adjustments.adjustments
                validate_lens(folder, record, adjustments.lens)
                record["adjustments"] = adjustments.model_dump()
                if guarded:
                    publish_edits(folder, record)
                else:
                    save_record(folder, record)
                return record

    @app.post("/api/images/{image_id}/export")
    def export(image_id: UUID, request: ExportRequest, x_record_token: str | None = Header(None)):
        with HEAVY_LOCK:
            folder = storage / str(image_id)
            with image_lock(folder):
                record = load_record(folder)
                check_record_token(record, x_record_token)
            with source_context(folder, record) as source:
                context = validate_lens(folder, record, request.adjustments.lens)
                linear = (
                    tifffile.memmap(folder / "master.tif", mode="r")
                    if record.get("kind") in {"hdr", "focus", "noise"}
                    else decode(source, record["is_raw"])
                )
                try:
                    content = export_image(linear, request,
                                           **({"lens_context": context} if context else {}))
                finally:
                    mapping = getattr(linear, "_mmap", None)
                    if mapping is not None:
                        mapping.close()
                extension = "jpg" if request.format == "jpeg" else "png"
                return Response(
                    content,
                    media_type="image/" + request.format,
                    headers={
                        "Cache-Control": "no-store",
                        "Content-Disposition": f'attachment; filename="{image_id}-edited.{extension}"',
                    },
                )

    def busy(message):
        return HTTPException(
            409, message, headers={"Cache-Control": "no-store", "Retry-After": "1"}
        )

    def render_detail(image_id, request, response):
        folder = storage / str(image_id)
        record = load_record(folder)
        with source_context(folder, record) as source:
            settings = (
                request.lens if isinstance(request, WhiteBalanceRequest)
                else effective_adjustments(request, record).lens
            )
            context = validate_lens(folder, record, settings)
            if record.get("kind") in {"hdr", "focus", "noise"}:
                # Derived masters already have a read-only float32 mapping.
                linear = tifffile.memmap(folder / "master.tif", mode="r")
            else:
                linear = source_cache.load(str(image_id), source, record["is_raw"])
            response.headers["Cache-Control"] = "no-store"
            if isinstance(request, WhiteBalanceRequest):
                return white_balance_payload(linear, request, record,
                                             **({"lens_context": context} if context else {}))
            return detail_payload(linear, request, record,
                                  **({"lens_context": context} if context else {}))

    @app.post("/api/images/{image_id}/white-balance")
    async def white_balance(image_id: UUID, request: WhiteBalanceRequest, response: Response):
        # One inspection admission/cache/lifetime for both consumers. In
        # particular, cancellation must not release a still-running decode.
        return await detail(image_id, request, response)

    @app.post("/api/images/{image_id}/detail")
    async def detail(image_id: UUID, request: DetailRequest, response: Response):
        # Admission happens on the event loop, before entering any worker queue.
        # Only an admitted request uses the dedicated single-worker budget.
        if not detail_admission.acquire(blocking=False):
            raise busy("Another full-resolution detail request is running; retry shortly")
        try:
            if not HEAVY_LOCK.acquire(blocking=False):
                raise busy(
                    "Heavy image processing is in progress; retry the detail region shortly"
                )
            try:
                # Native decode is not preemptible. Keep admission and the heavy
                # lock until the worker finishes, including on cancellation.
                with anyio.CancelScope(shield=True):
                    # AnyIO shielding alone does not stop direct Task.cancel().
                    # Keep a strong reference to an independent worker task,
                    # including during worker admission. asyncio.wait does not
                    # propagate request cancellation to that task. Drain it even
                    # across repeated cancellation before releasing either lock.
                    worker = asyncio.create_task(anyio.to_thread.run_sync(
                        render_detail, image_id, request, response,
                        limiter=detail_limiter, abandon_on_cancel=False,
                    ))
                    cancelled = None
                    while not worker.done():
                        try:
                            await asyncio.wait({worker})
                        except asyncio.CancelledError as exc:
                            cancelled = exc
                    try:
                        return worker.result()
                    finally:
                        if cancelled is not None:
                            raise cancelled
            finally:
                HEAVY_LOCK.release()
        finally:
            detail_admission.release()

    from .trash import TrashStore
    from .trash_models import RemovalStatus, RemoveRequest
    trash = TrashStore(storage)
    app.state.trash = trash
    with HEAVY_LOCK:
        trash.recover()

    @app.get('/api/removed-images')
    def removed_images(response: Response, offset: int = Query(0, ge=0),
                       limit: int = Query(48, ge=1, le=200)):
        response.headers['Cache-Control'] = 'no-store'
        return trash.list(offset, limit)

    @app.get('/api/removed-images/{removal_id}')
    def removal_status(removal_id: UUID, response: Response):
        response.headers['Cache-Control'] = 'no-store'
        return trash.status(str(removal_id))

    @app.post('/api/removed-images/{removal_id}/reconcile', response_model=RemovalStatus,
              response_model_exclude_unset=True)
    def reconcile_removal(removal_id: UUID, response: Response):
        response.headers['Cache-Control'] = 'no-store'
        with HEAVY_LOCK:
            return trash.reconcile(str(removal_id))

    @app.post('/api/removed-images/{removal_id}/restore')
    def restore_image(removal_id: UUID, response: Response):
        response.headers['Cache-Control'] = 'no-store'
        image_id = trash.status(str(removal_id))['image_id']
        guard_removal(image_id)
        with HEAVY_LOCK:
            guard_removal(image_id)
            return trash.restore(str(removal_id), lambda: source_cache.discard(remove=True))

    @app.delete('/api/removed-images/{removal_id}', status_code=204)
    def purge_image(removal_id: UUID):
        image_id = trash.status(str(removal_id))['image_id']
        guard_removal(image_id)
        with HEAVY_LOCK:
            guard_removal(image_id)
            trash.purge(str(removal_id))
        return Response(status_code=204, headers={'Cache-Control': 'no-store'})

    def guard_removal(image_id):
        if any(manager.uses_source(str(image_id)) for manager in (jobs, focus_jobs, noise_jobs, export_jobs)):
            raise HTTPException(409, 'Image is in use by an HDR, focus, noise or export job; cancel or wait first')

    @app.post('/api/images/{image_id}/remove')
    def remove_image(image_id: UUID, request: RemoveRequest, response: Response):
        response.headers['Cache-Control'] = 'no-store'
        guard_removal(image_id)
        with HEAVY_LOCK:
            guard_removal(image_id)
            return trash.remove(str(image_id), request, lambda: source_cache.discard(remove=True))

    @app.delete("/api/images/{image_id}", status_code=204)
    def delete_image(image_id: UUID, expected_generation: str | None = Query(None)):
        if any(manager.uses_source(str(image_id)) for manager in (jobs, focus_jobs, noise_jobs, export_jobs)):
            raise HTTPException(
                409, "Image is in use by an HDR, focus, noise or export job; cancel or wait first"
            )
        with HEAVY_LOCK:
            if any(
                manager.uses_source(str(image_id)) for manager in (jobs, focus_jobs, noise_jobs, export_jobs)
            ):
                raise HTTPException(
                    409, "Image is in use by an HDR, focus, noise or export job; cancel or wait first"
                )
            folder = storage / str(image_id)
            with image_lock(folder):
                record = load_record(folder)
                if expected_generation is not None:
                    generation = (record.get("source") or {}).get("generation", "")
                    if generation != expected_generation:
                        raise HTTPException(409, "The photograph was replaced; select the current record again")
                # Close mappings and drop the entry before the source disappears.
                source_cache.discard(remove=True)
                shutil.rmtree(folder)
                sync_directory(storage)
            return Response(status_code=204)

    @app.post("/api/hdr/jobs", status_code=202)
    def start_hdr(request: HDRRequest):
        return jobs.start(request)

    @app.get("/api/hdr/jobs/{job_id}")
    async def hdr_status(job_id: UUID):
        return jobs.get(str(job_id))

    @app.post("/api/hdr/jobs/{job_id}/cancel")
    async def cancel_hdr(job_id: UUID):
        return jobs.cancel(str(job_id))

    @app.get("/api/images/{image_id}/hdr-master")
    def hdr_master(image_id: UUID):
        with HEAVY_LOCK:
            folder = storage / str(image_id)
            record = load_record(folder)
            if record.get("kind") != "hdr":
                raise HTTPException(400, "Only HDR images have a radiance master")
            stream = (folder / "master.tif").open("rb")

        def chunks():
            with stream:
                while chunk := stream.read(1024 * 1024):
                    yield chunk

        return StreamingResponse(
            chunks(),
            media_type="image/tiff",
            headers={
                "Cache-Control": "no-store",
                "Content-Disposition": f'attachment; filename="{image_id}.hdr.tif"',
            },
        )

    @app.post("/api/focus/jobs", status_code=202)
    def start_focus(request: FocusRequest):
        return focus_jobs.start(request)

    @app.get("/api/focus/jobs/{job_id}")
    async def focus_status(job_id: UUID):
        return focus_jobs.get(str(job_id))

    @app.post("/api/focus/jobs/{job_id}/cancel")
    async def cancel_focus(job_id: UUID):
        return focus_jobs.cancel(str(job_id))

    @app.get("/api/images/{image_id}/focus-master")
    def focus_master(image_id: UUID):
        with HEAVY_LOCK:
            folder = storage / str(image_id)
            record = load_record(folder)
            if record.get("kind") != "focus":
                raise HTTPException(400, "Only focus images have a focus master")
            stream = (folder / "master.tif").open("rb")

        def chunks():
            with stream:
                while chunk := stream.read(1024 * 1024):
                    yield chunk

        return StreamingResponse(
            chunks(),
            media_type="image/tiff",
            headers={
                "Cache-Control": "no-store",
                "Content-Disposition": f'attachment; filename="{image_id}.focus.tif"',
            },
        )

    @app.post("/api/noise/jobs", status_code=202)
    def start_noise(request: NoiseRequest):
        return noise_jobs.start(request)

    @app.get("/api/noise/jobs/{job_id}")
    async def noise_status(job_id: UUID):
        return noise_jobs.get(str(job_id))

    @app.post("/api/noise/jobs/{job_id}/cancel")
    async def cancel_noise(job_id: UUID):
        return noise_jobs.cancel(str(job_id))

    @app.get("/api/images/{image_id}/noise-master")
    def noise_master(image_id: UUID):
        with HEAVY_LOCK:
            folder = storage / str(image_id)
            record = load_record(folder)
            if record.get("kind") != "noise":
                raise HTTPException(400, "Only noise images have a noise master")
            stream = (folder / "master.tif").open("rb")

        def chunks():
            with stream:
                while chunk := stream.read(1024 * 1024):
                    yield chunk

        return StreamingResponse(
            chunks(),
            media_type="image/tiff",
            headers={
                "Cache-Control": "no-store",
                "Content-Disposition": f'attachment; filename="{image_id}.noise.tif"',
            },
        )

    @app.api_route(
        "/api/{path:path}", methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
    )
    def unknown_api(path: str):
        raise HTTPException(404, "API route not found")

    dist = ROOT / "frontend" / "dist"
    if dist.is_dir():
        from fastapi.staticfiles import StaticFiles

        app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")

    return app


app = create_app()
