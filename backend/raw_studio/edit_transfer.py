"""Portable edit application; callers own metadata publication locks."""

from typing import Any, Literal

from pydantic import Field, field_validator

from .models import Adjustments, StrictModel

CATEGORY_FIELDS = {
    "exposure": ("exposure",),
    "light": ("contrast", "highlights", "shadows"),
    "white_balance": ("white_balance_red", "white_balance_blue"),
    "color": ("temperature", "tint", "saturation"),
    "levels": ("black_point", "white_point", "gamma"),
    "curve": ("curve",),
    "detail": ("detail",),
    "lens": ("lens",),
    "frame": ("frame",),
    "hdr": ("tone_mapping", "hdr_white_point"),
}


def complete_shape(value, template):
    """Transfer groups cannot acquire new defaults through legacy hydration."""
    if isinstance(template, dict):
        if not isinstance(value, dict) or value.keys() != template.keys():
            raise ValueError("Every transferred group must contain exactly its complete fields")
        for key in template:
            complete_shape(value[key], template[key])
    elif isinstance(template, list):
        if not isinstance(value, list):
            raise ValueError("Expected a complete point list")  # noqa: TRY004 -- Pydantic validation
        # An empty default list has no exemplar; its typed model validates
        # item fields/ranges below instead of inferring shape from element zero.
        if template:
            for item in value:
                complete_shape(item, template[0])


class EditTransfer(StrictModel):
    format: Literal["raw-studio-edit-transfer"]
    version: int = Field(strict=True, ge=1, le=1)
    categories: dict[str, dict[str, Any]] = Field(min_length=1, max_length=10)

    @field_validator("categories")
    @classmethod
    def complete_categories(cls, categories):
        defaults = Adjustments().model_dump()
        selected = {}
        for name, group in categories.items():
            if name not in CATEGORY_FIELDS:
                raise ValueError("Unknown edit category")
            complete_shape(group, {key: defaults[key] for key in CATEGORY_FIELDS[name]})
            selected.update(group)
        # Reuse all current ranges/invariants, but without legacy numeric coercion.
        normalized = Adjustments.model_validate(selected, strict=True).model_dump()
        return {
            name: {key: normalized[key] for key in CATEGORY_FIELDS[name]} for name in categories
        }


class SnapshotRequest(StrictModel):
    @field_validator(
        "adjustments", "expected_adjustments", "base_adjustments", mode="before", check_fields=False
    )
    @classmethod
    def strict_snapshot(cls, value):
        return Adjustments.model_validate(value, strict=True)


class GuardedSave(SnapshotRequest):
    adjustments: Adjustments
    expected_generation: str | None
    expected_adjustments: Adjustments


class ApplyEdits(SnapshotRequest):
    transfer: EditTransfer
    expected_generation: str | None
    expected_adjustments: Adjustments
    base_adjustments: Adjustments


def check_expected(record, request):
    from fastapi import HTTPException

    if (
        record.get("source", {}).get("generation") != request.expected_generation
        or Adjustments.model_validate(record["adjustments"]) != request.expected_adjustments
    ):
        raise HTTPException(409, "Image changed; preserve your draft and reconcile before saving")


def merge_transfer(record, request):
    check_expected(record, request)
    expected = request.expected_adjustments.model_dump()
    merged = request.base_adjustments.model_dump()
    selected = {}
    for group in request.transfer.categories.values():
        selected.update(group)
    merged.update(selected)
    settings = Adjustments.model_validate(merged)
    raw = dict(record["adjustments"])
    raw.update(
        {key: value for key, value in merged.items() if key in selected or value != expected[key]}
    )
    return settings, raw
