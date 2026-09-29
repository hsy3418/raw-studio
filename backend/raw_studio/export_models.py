"""Frozen export requests; no filesystem destinations or renderer presets."""

import math
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, field_validator

from .edit_transfer import complete_shape
from .models import Adjustments, StrictModel


class OriginalSize(StrictModel):
    mode: Literal["original"]


class LongEdge(StrictModel):
    mode: Literal["long_edge"]
    long_edge: int = Field(strict=True, ge=1, le=32768)


class FitBox(StrictModel):
    mode: Literal["fit_box"]
    width: int = Field(strict=True, ge=1, le=32768)
    height: int = Field(strict=True, ge=1, le=32768)


Resize = Annotated[OriginalSize | LongEdge | FitBox, Field(discriminator="mode")]


def resized_dimensions(width, height, resize):
    scale = 1
    if resize.mode == "long_edge":
        scale = min(1, resize.long_edge / max(width, height))
    elif resize.mode == "fit_box":
        scale = min(1, resize.width / width, resize.height / height)
    return max(1, math.floor(width * scale + 0.5)), max(1, math.floor(height * scale + 0.5))


def export_dimensions(width, height, adjustments, resize):
    from fastapi import HTTPException

    from .frame import crop_edges, safe_size

    if (
        any(type(v) is not int or not 1 <= v <= 32768 for v in (width, height))
        or width * height > 50_000_000
    ):
        raise HTTPException(413, "Export exceeds source dimension budget")
    if adjustments.frame.rotation % 180:
        width, height = height, width
    width, height = safe_size(width, height, adjustments.frame.straighten)
    left, top, right, bottom = crop_edges(width, height, adjustments.frame.crop)
    return resized_dimensions(right - left, bottom - top, resize)


class ExportSettings(StrictModel):
    format: Literal["jpeg", "png"]
    quality: int = Field(strict=True, ge=1, le=100)
    resize: Resize
    profile: Literal["srgb"]
    metadata: Literal["strip"]
    naming: Literal["source-edited"]


class ExportTarget(StrictModel):
    image_id: UUID
    expected_generation: str | None = Field(max_length=200)
    expected_record_token: str | None = Field(default=None, max_length=200, strict=True)
    adjustments: Adjustments
    edit_source: Literal["current", "saved"]

    @field_validator("adjustments", mode="before")
    @classmethod
    def strict_snapshot(cls, value):
        template = Adjustments().model_dump()
        # Complete pre-mask snapshots remain valid. Only the entirely absent
        # new group hydrates; explicit mask groups and every old field stay strict.
        if isinstance(value, dict) and "local_masks" not in value:
            value = {**value, "local_masks": template["local_masks"]}
        complete_shape(value, template)
        return Adjustments.model_validate(value, strict=True)


class ExportJobRequest(StrictModel):
    client_request_id: UUID
    items: list[ExportTarget] = Field(min_length=1, max_length=200)
    settings: ExportSettings

    @field_validator("items")
    @classmethod
    def unique_targets(cls, items):
        if len({i.image_id for i in items}) != len(items):
            raise ValueError("Export targets must be unique")
        return items
