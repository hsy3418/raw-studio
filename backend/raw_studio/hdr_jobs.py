"""Process-local cooperative HDR worker. Never hold the status lock during heavy work."""

import logging
import os
import shutil
import threading
from collections import OrderedDict
from datetime import UTC, datetime
from uuid import UUID, uuid4

import numpy as np
import rawpy
import tifffile
from fastapi import HTTPException

from .exposure import capture_metadata
from .hdr import HDRError, align_frames, merge_radiance
from .imaging import decode, downsample
from .models import Adjustments, Review
from .sources import source_batch
from .storage import load_record, save_record, sync_directory

logger = logging.getLogger(__name__)

TERMINAL = {"succeeded", "failed", "cancelled"}
MAX_HISTORY = 64
MAX_WORK_BYTES = 6 * 1024**3
MAX_HDR_LIBRARY_BYTES = 20 * 1024**3
DISK_RESERVE = 128 * 1024**2


def reference_camera_wb(path):
    try:
        with rawpy.RawPy() as raw:
            raw.open_file(str(path))
            wb = list(raw.camera_whitebalance)
        if len(wb) == 4 and np.isfinite(wb).all() and min(wb[:3]) > 0:
            if wb[3] <= 0:
                wb[3] = wb[1]
            return wb
    except (rawpy.LibRawError, OSError, ValueError):
        pass
    return None


class Cancelled(Exception):
    pass


class HDRJobs:
    kind = "hdr"
    max_edge = 50_000_000

    def work_bytes(self, pixels, count):
        return pixels * 12 * (count + 2) + DISK_RESERVE

    def __init__(self, storage, heavy_lock, admission=None):
        self.storage = storage
        self.heavy_lock = heavy_lock
        # This reservation is separate from native processing: never wait on heavy
        # work just to reject another stack, including during validation/cleanup.
        self.admission = admission if admission is not None else threading.Lock()
        self.lock = threading.Lock()
        self.jobs = OrderedDict()
        self.active = None
        # Single-process service: no persistent jobs. Recover only our UUID work dirs.
        with self.heavy_lock:
            for path in storage.glob(f".{self.kind}-*"):
                try:
                    UUID(path.name.removeprefix(f".{self.kind}-"))
                except ValueError:
                    continue
                shutil.rmtree(path, ignore_errors=True)

    def get(self, job_id):
        with self.lock:
            if job_id not in self.jobs:
                raise HTTPException(
                    404, f"{self.kind.upper()} job not found (jobs expire on server restart)"
                )
            return self.jobs[job_id]["public"].copy()

    def cancel(self, job_id):
        with self.lock:
            if job_id not in self.jobs:
                raise HTTPException(404, f"{self.kind.upper()} job not found")
            job = self.jobs[job_id]
            if job["public"]["status"] not in TERMINAL and not job.get("committed", False):
                job["cancel"].set()
                job["public"]["stage"] = "Cancellation requested; waiting for current operation"
            return job["public"].copy()

    def uses_source(self, image_id):
        with self.lock:
            return self.active is not None and image_id in self.jobs[self.active]["ids"]

    def update(self, job_id, **values):
        with self.lock:
            self.jobs[job_id]["public"].update(values)

    def start(self, request):
        ids = [str(i) for i in request.image_ids]
        job_id = str(uuid4())
        public = {
            "id": job_id,
            "status": "queued",
            "progress": 0,
            "stage": "Queued",
            "result_id": None,
            "error": None,
        }
        with self.lock:
            if self.active is not None or not self.admission.acquire(blocking=False):
                raise HTTPException(
                    409, "Another HDR, focus or noise job is active; cancel or wait first"
                )
            while len(self.jobs) >= MAX_HISTORY:
                self.jobs.popitem(last=False)
            self.active = job_id
            self.jobs[job_id] = {"public": public, "cancel": threading.Event(), "ids": ids}
        try:
            with self.heavy_lock:
                records = [load_record(self.storage / i) for i in ids]
                if any(r.get("kind", "original") != "original" for r in records):
                    raise HTTPException(
                        400, f"{self.kind.upper()} requires original images, not derived masters"
                    )
                if len({(r["width"], r["height"]) for r in records}) != 1:
                    raise HTTPException(
                        400, f"{self.kind.upper()} requires matching oriented dimensions"
                    )
                with source_batch(self.storage, records):
                    pass
                pixels = records[0]["width"] * records[0]["height"]
                needed = self.work_bytes(pixels, len(records))
                library = sum(p.stat().st_size for p in self.storage.glob("*/master.tif"))
                if (
                    pixels > 50_000_000
                    or max(records[0]["width"], records[0]["height"]) > self.max_edge
                    or needed > MAX_WORK_BYTES
                    or library + pixels * 12 > MAX_HDR_LIBRARY_BYTES
                    or shutil.disk_usage(self.storage).free < needed + DISK_RESERVE
                ):
                    raise HTTPException(
                        413,
                        f"{self.kind.upper()} exceeds pixel/disk budget or available disk space",
                    )
            worker = threading.Thread(target=self.run, args=(job_id, request, records), daemon=True)
            worker.start()
        except Exception:
            with self.lock:
                self.jobs.pop(job_id, None)
                self.active = None
                self.admission.release()
            raise
        return self.get(job_id)

    def run(self, job_id, request, records):
        work = self.storage / (".hdr-" + job_id)
        result_id = str(uuid4())
        job = self.jobs[job_id]
        frames, master = [], None
        outcome = {
            "status": "failed",
            "stage": "Failed",
            "result_id": None,
            "error": "HDR processing failed; check bracket compatibility and local storage",
        }

        def check():
            if job["cancel"].is_set():
                raise Cancelled()

        try:
            with self.heavy_lock:
                check()
                self.update(job_id, status="running", stage="Decoding originals", progress=0.02)
                work.mkdir(parents=True)
                result = work / "result"
                result.mkdir()
                reference = job["ids"].index(str(request.reference_id))
                warnings = [
                    "Use fixed ISO, aperture and white balance; vary shutter speed for capture.",
                    "Translation-only integer alignment; not rotation or perspective.",
                ]
                if request.deghost == "reference":
                    warnings.append(
                        "Deghost uses reference where usable samples disagree by >25% "
                        "+0.015 linear; clipped/dark references cannot resolve motion."
                    )
                with source_batch(self.storage, records) as sources:
                    captures = [capture_metadata(path) for path in sources]
                    for key, label in (("iso", "ISO"), ("aperture", "aperture"), ("camera", "camera")):
                        if len({c[key] for c in captures if key in c}) > 1:
                            warnings.append(
                                f"Capture {label} differs between frames; quality may suffer."
                            )
                    if any(c.get("exposure_ev") is None for c in captures):
                        warnings.append("Incomplete capture EXIF; using the supplied explicit EVs.")
                    wb = None
                    if records[reference]["is_raw"]:
                        wb = reference_camera_wb(sources[reference])
                    if any(r["is_raw"] for r in records) and wb is None:
                        warnings.append("Reference camera WB unavailable; individual camera WB used.")
                    if len({r["is_raw"] for r in records}) > 1:
                        warnings.append(
                            "Mixed RAW/rendered frames may have incompatible color responses."
                        )
                    frames = []
                    for index, record in enumerate(records):
                        check()
                        linear = decode(
                            sources[index],
                            record["is_raw"],
                            camera_wb=wb if record["is_raw"] else None,
                            hdr=True,
                        )
                        np.save(work / f"frame-{index}.npy", linear, allow_pickle=False)
                        del linear
                        frames.append(
                            np.load(work / f"frame-{index}.npy", mmap_mode="r", allow_pickle=False)
                        )
                        self.update(job_id, progress=0.05 + 0.45 * (index + 1) / len(records))
                    check()
                    reference = job["ids"].index(str(request.reference_id))
                    h, w = frames[reference].shape[:2]
                    shifts = [(0, 0)] * len(frames)
                    crop = {"x": 0, "y": 0, "width": w, "height": h}
                    if request.align:
                        self.update(job_id, stage="Aligning translations", progress=0.55)
                        frames, shifts, crop = align_frames(frames, reference, check)
                    self.update(job_id, stage="Merging linear radiance", progress=0.65)
                    master = merge_radiance(
                        frames,
                        request.exposure_evs,
                        reference,
                        work / "master.npy",
                        check,
                        request.deghost,
                    )
                    check()
                    self.update(job_id, stage="Writing float32 master", progress=0.85)
                    tifffile.imwrite(
                        result / "master.tif",
                        master,
                        photometric="rgb",
                        metadata={"color_space": "linear sRGB", "units": "reference exposure"},
                    )
                    np.save(result / "preview.npy", downsample(master), allow_pickle=False)
                    record = {
                        "id": result_id,
                        "kind": "hdr",
                        "is_raw": False,
                        "filename": f"{result_id}.hdr.tif",
                        "width": crop["width"],
                        "height": crop["height"],
                        "created_at": datetime.now(UTC).isoformat(),
                        "exposure_ev": None,
                        "adjustments": Adjustments(tone_mapping="reinhard").model_dump(),
                        "review": Review().model_dump(),
                        "hdr": {
                            **request.model_dump(mode="json"),
                            "shifts": [
                                {"image_id": i, "dx": dx, "dy": dy}
                                for i, (dx, dy) in zip(job["ids"], shifts)
                            ],
                            "crop": crop,
                            "warnings": warnings,
                        },
                    }
                save_record(result, record)
                for name in ("master.tif", "preview.npy"):
                    with (result / name).open("rb") as stream:
                        os.fsync(stream.fileno())
                # Commit barrier is atomic against cancellation, but fsync never holds the
                # status lock. Requests after this point cannot undo a committed result.
                with self.lock:
                    check()
                    job["committed"] = True
                try:
                    os.replace(result, self.storage / result_id)
                    sync_directory(self.storage)
                except OSError:
                    shutil.rmtree(self.storage / result_id, ignore_errors=True)
                    raise
                outcome = {
                    "status": "succeeded",
                    "progress": 1,
                    "stage": "Complete",
                    "result_id": result_id,
                    "error": None,
                }
        except Cancelled:
            outcome = {"status": "cancelled", "stage": "Cancelled", "error": None}
        except HDRError as exc:
            outcome["error"] = str(exc)
        except HTTPException as exc:
            outcome["error"] = str(exc.detail)
        except Exception as exc:  # noqa: BLE001 - isolate native worker failures at the job boundary
            logger.warning("HDR worker failed (%s)", type(exc).__name__)
        finally:
            closed = set()
            for array in [*frames, master]:
                mapping = getattr(array, "_mmap", None)
                if mapping is not None and id(mapping) not in closed:
                    mapping.close()
                    closed.add(id(mapping))
            try:
                if work.exists():
                    shutil.rmtree(work)
            except OSError:
                outcome["error"] = (
                    "HDR temporary-file cleanup failed; check local storage permissions"
                )
            with self.lock:
                job["public"].update(outcome)
                self.active = None
                self.admission.release()
