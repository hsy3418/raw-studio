"""Noise jobs share lifecycle/admission with HDR, never its radiance algorithm."""

import logging
import os
import shutil
from datetime import UTC, datetime
from uuid import uuid4

import numpy as np
import tifffile
from fastapi import HTTPException

from .exposure import capture_metadata
from .focus import ALIGNMENT, FocusError, align_focus
from .hdr import release_pages
from .hdr_jobs import DISK_RESERVE, Cancelled, HDRJobs, reference_camera_wb
from .imaging import decode, downsample
from .models import Adjustments, Review
from .noise import ALGORITHM, NoiseError, merge_noise
from .sources import source_batch
from .storage import save_record, sync_directory

logger = logging.getLogger(__name__)


class NoiseJobs(HDRJobs):
    kind = "noise"
    max_edge = 16384  # bound row scratch space and OpenCV remap dimensions

    def work_bytes(self, pixels, count):
        # Decoded + aligned maps, fused map + TIFF, bounded preview/metadata reserve.
        return pixels * 12 * (2 * count + 2) + DISK_RESERVE

    def run(self, job_id, request, records):
        work = self.storage / (".noise-" + job_id)
        result_id = str(uuid4())
        job = self.jobs[job_id]
        frames, aligned, master = [], [], None
        outcome = {
            "status": "failed",
            "stage": "Failed",
            "result_id": None,
            "error": "Noise processing failed; check capture compatibility and local storage",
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
                    "Use repeated captures with identical exposure, focus, camera and WB; prefer a tripod.",
                    (
                        "Protected motion areas retain reference noise. Motion, registration, fine "
                        "textures and low-signal content may leave artifacts; not perfect deghosting."
                    ),
                    "Bounded scale/translation alignment only; no rotation or perspective.",
                    (
                        "Exposure check rejects metadata differences >0.05 stops or consistent "
                        "pixel brightness differences >0.20 stops. Dark/clipped scenes, missing "
                        "metadata and nonuniform changes cannot establish matching capture settings."
                    ),
                    (
                        "Synthetic tests only; matched real-camera noise quality and Mac performance "
                        "remain unverified."
                    ),
                ]
                with source_batch(self.storage, records) as sources:
                    captures = [capture_metadata(path) for path in sources]
                    for key in ("iso", "aperture", "seconds", "exposure_ev"):
                        values = [c[key] for c in captures if c.get(key) is not None]
                        if len(values) > 1:
                            span = (
                                max(values) - min(values)
                                if key == "exposure_ev"
                                else np.log2(max(values) / min(values))
                            )
                            if span > 0.05:
                                raise NoiseError(
                                    f"Noise requires identical exposure; capture {key} differs. "
                                    "Use HDR for exposure brackets."
                                )
                    for key in ("iso", "aperture", "seconds", "camera", "exposure_ev"):
                        if len({c[key] for c in captures if c.get(key) is not None}) > 1:
                            warnings.append(
                                f"Capture {key} differs; noise stacking does not normalize exposure."
                            )
                    if any(c.get("exposure_ev") is None or not c.get("camera") for c in captures):
                        warnings.append(
                            "Incomplete capture metadata; common exposure/camera cannot be verified."
                        )
                    wb = None
                    if records[reference]["is_raw"]:
                        wb = reference_camera_wb(sources[reference])
                    if wb is None:
                        warnings.append(
                            "Common reference RAW white balance unavailable; individual camera WB "
                            "or rendered color is used."
                        )
                    if len({r["is_raw"] for r in records}) > 1:
                        warnings.append(
                            "Mixed RAW/rendered sources can have incompatible color responses."
                        )
                    for index, record in enumerate(records):
                        check()
                        linear = decode(
                            sources[index],
                            record["is_raw"],
                            camera_wb=wb if record["is_raw"] else None,
                            hdr=True,
                        )
                        if linear.shape != (record["height"], record["width"], 3):
                            raise NoiseError("Noise decoded dimensions differ from imported originals")
                        # Validate every decoded sample before alignment can crop anything away.
                        for row in range(0, linear.shape[0], 128):
                            check()
                            tile = linear[row : row + 128]
                            if not np.isfinite(tile).all() or np.any(tile < 0) or np.any(tile > 65536):
                                raise NoiseError("Noise input has invalid/non-finite decoded samples")
                        np.save(work / f"frame-{index}.npy", linear, allow_pickle=False)
                        del tile, linear
                        frame = np.load(work / f"frame-{index}.npy", mmap_mode="r", allow_pickle=False)
                        frames.append(frame)
                        self.update(job_id, progress=0.05 + 0.4 * (index + 1) / len(records))
                    check()
                    h, w = frames[reference].shape[:2]
                    crop = {"x": 0, "y": 0, "width": w, "height": h}
                    transforms = [{"scale": 1.0, "tx": 0.0, "ty": 0.0} for _ in frames]
                    if request.align:
                        self.update(job_id, stage="Aligning repeated captures", progress=0.5)
                        aligned, transforms, crop = align_focus(frames, reference, work, check)
                    else:
                        aligned = frames
                        warnings.append("Alignment disabled: sources must already be registered.")
                    self.update(
                        job_id,
                        stage="Reducing temporal noise; protecting reference motion",
                        progress=0.65,
                    )
                    master = merge_noise(aligned, reference, work / "master.npy", check)
                    check()
                    self.update(job_id, stage="Writing float32 linear-sRGB master", progress=0.85)
                    tifffile.imwrite(
                        result / "master.tif",
                        master,
                        photometric="rgb",
                        metadata={
                            "color_space": "linear sRGB",
                            "kind": "noise",
                            "display_ready": False,
                            "description": "Unedited noise-reduced linear composite",
                        },
                    )
                    release_pages(master)
                    np.save(result / "preview.npy", downsample(master), allow_pickle=False)
                    record = {
                        "id": result_id,
                        "kind": "noise",
                        "is_raw": False,
                        "filename": f"{result_id}.noise.tif",
                        "width": crop["width"],
                        "height": crop["height"],
                        "created_at": datetime.now(UTC).isoformat(),
                        "exposure_ev": None,
                        "adjustments": Adjustments().model_dump(),
                        "review": Review().model_dump(),
                        "noise": {
                            **request.model_dump(mode="json"),
                            "algorithm": ALGORITHM,
                            "alignment": {
                                "method": ALIGNMENT if request.align else "none",
                                "transforms": [
                                    {"image_id": i, **t} for i, t in zip(job["ids"], transforms)
                                ],
                                "crop": crop,
                            },
                            "warnings": warnings,
                        },
                    }
                save_record(result, record)
                for name in ("master.tif", "preview.npy"):
                    with (result / name).open("rb") as stream:
                        os.fsync(stream.fileno())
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
        except (NoiseError, FocusError) as exc:
            outcome["error"] = str(exc).replace("Focus", "Noise")
        except HTTPException as exc:
            # Decoder's errors are deliberately user-safe.
            outcome["error"] = str(exc.detail)
        except Exception as exc:  # noqa: BLE001 - contain native worker failures
            logger.warning("Noise worker failed (%s)", type(exc).__name__)
        finally:
            closed = set()
            for array in [*frames, *aligned, master]:
                mapping = getattr(array, "_mmap", None)
                if mapping is not None and id(mapping) not in closed:
                    mapping.close()
                    closed.add(id(mapping))
            try:
                if work.exists():
                    shutil.rmtree(work)
            except OSError:
                outcome["error"] = (
                    "Noise temporary-file cleanup failed; check local storage permissions"
                )
            with self.lock:
                job["public"].update(outcome)
                self.active = None
                self.admission.release()
