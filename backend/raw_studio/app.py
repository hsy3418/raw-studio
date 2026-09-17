import asyncio
import hashlib
import os
import shutil
import threading
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

import anyio
import numpy as np
import rawpy
import tifffile
from fastapi import FastAPI, HTTPException, Request, Response, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse

from .detail import DetailNoStoreMiddleware, detail_payload, effective_adjustments
from .exposure import capture_metadata
from .focus_jobs import FocusJobs
from .hdr_jobs import HDRJobs
from .imaging import decode, downsample, export_image, preview_payload
from .lens import lens_profiles, validate_lens
from .models import (
    Adjustments,
    DetailRequest,
    ExportRequest,
    FocusRequest,
    HDRRequest,
    NoiseRequest,
    WhiteBalanceRequest,
)
from .noise_jobs import NoiseJobs
from .security import LocalOnlyMiddleware
from .source_cache import SourceCache
from .storage import image_lock, load_record, save_record, sync_directory
from .thumbnails import get_thumbnail
from .white_balance import white_balance_payload

ROOT = Path(__file__).resolve().parents[2]
HEAVY_LOCK = threading.Lock()
MAX_UPLOAD_BYTES = 64 * 1024 * 1024
RAW_EXTENSIONS = {".cr2", ".dng", ".nef", ".arw", ".raf", ".rw2", ".orf", ".pef"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"}


def create_app(data_dir=None):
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

    @app.get("/api/health")
    def health():
        return {"status": "ok", "raw_supported": bool(rawpy.libraw_version), "version": "0.1.0"}

    @app.post("/api/images", status_code=201)
    def import_image(file: UploadFile):
        extension = Path(file.filename or "").suffix.lower()
        if extension not in RAW_EXTENSIONS | IMAGE_EXTENSIONS:
            raise HTTPException(415, "Unsupported file extension")
        with HEAVY_LOCK:
            image_id = str(uuid4())
            folder = storage / image_id
            folder.mkdir(parents=True)
            try:
                original = folder / "original"
                with original.open("wb") as target:
                    total = 0
                    while chunk := file.file.read(1024 * 1024):
                        total += len(chunk)
                        if total > MAX_UPLOAD_BYTES:
                            raise HTTPException(413, "File exceeds the 64 MiB upload limit")
                        target.write(chunk)
                    target.flush()
                    os.fsync(target.fileno())
                is_raw = extension in RAW_EXTENSIONS
                linear = decode(original, is_raw)
                height, width = linear.shape[:2]
                capture = capture_metadata(original, include_lens=True)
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
                }
                np.save(folder / "preview.npy", downsample(linear), allow_pickle=False)
                save_record(folder, record)
                return record
            except Exception:
                shutil.rmtree(folder, ignore_errors=True)
                raise
            finally:
                file.file.close()

    @app.post("/api/images/{image_id}/preview")
    def preview(image_id: UUID, adjustments: Adjustments, response: Response):
        with HEAVY_LOCK:
            folder = storage / str(image_id)
            record = load_record(folder)
            context = validate_lens(folder, record, adjustments.lens)
            linear = np.load(folder / "preview.npy", allow_pickle=False)
            response.headers["Cache-Control"] = "no-store"
            return preview_payload(linear, adjustments, full_size=(record["width"], record["height"]),
                                   **({"lens_context": context} if context else {}))

    @app.get("/api/images/{image_id}/lens-profiles")
    def get_lens_profiles(image_id: UUID):
        folder = storage / str(image_id)
        return lens_profiles(folder, load_record(folder))

    @app.get("/api/images/{image_id}/thumbnail")
    async def thumbnail(image_id: UUID, request: Request):
        # Wait asynchronously on a separate budget; never occupy the shared
        # request pool with thumbnail waiters or take the stacking lock.
        content = await anyio.to_thread.run_sync(
            get_thumbnail, storage / str(image_id), limiter=thumbnail_limiter
        )
        etag = '"' + hashlib.sha256(content).hexdigest() + '"'
        headers = {
            "Cache-Control": "private, no-cache, must-revalidate",
            "ETag": etag,
            "Cross-Origin-Resource-Policy": "same-origin",
            "X-Content-Type-Options": "nosniff",
        }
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

    @app.put("/api/images/{image_id}/adjustments")
    def save_adjustments(image_id: UUID, adjustments: Adjustments):
        with HEAVY_LOCK:
            folder = storage / str(image_id)
            with image_lock(folder):
                record = load_record(folder)
                validate_lens(folder, record, adjustments.lens)
                record["adjustments"] = adjustments.model_dump()
                save_record(folder, record)
                return record

    @app.post("/api/images/{image_id}/export")
    def export(image_id: UUID, request: ExportRequest):
        with HEAVY_LOCK:
            folder = storage / str(image_id)
            record = load_record(folder)
            context = validate_lens(folder, record, request.adjustments.lens)
            linear = (
                tifffile.memmap(folder / "master.tif", mode="r")
                if record.get("kind") in {"hdr", "focus", "noise"}
                else decode(folder / "original", record["is_raw"])
            )
            content = export_image(linear, request,
                                   **({"lens_context": context} if context else {}))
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
        settings = (
            request.lens if isinstance(request, WhiteBalanceRequest)
            else effective_adjustments(request, record).lens
        )
        context = validate_lens(folder, record, settings)
        if record.get("kind") in {"hdr", "focus", "noise"}:
            # Derived masters already have a read-only float32 mapping.
            linear = tifffile.memmap(folder / "master.tif", mode="r")
        else:
            linear = source_cache.load(str(image_id), folder / "original", record["is_raw"])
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

    @app.delete("/api/images/{image_id}", status_code=204)
    def delete_image(image_id: UUID):
        if any(manager.uses_source(str(image_id)) for manager in (jobs, focus_jobs, noise_jobs)):
            raise HTTPException(
                409, "Image is in use by an HDR, focus or noise job; cancel or wait first"
            )
        with HEAVY_LOCK:
            if any(
                manager.uses_source(str(image_id)) for manager in (jobs, focus_jobs, noise_jobs)
            ):
                raise HTTPException(
                    409, "Image is in use by an HDR, focus or noise job; cancel or wait first"
                )
            folder = storage / str(image_id)
            with image_lock(folder):
                load_record(folder)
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
