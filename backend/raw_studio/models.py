import itertools
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class CurvePoint(StrictModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class Adjustments(StrictModel):
    exposure: float = Field(default=0, ge=-4, le=4)
    contrast: float = Field(default=0, ge=-100, le=100)
    temperature: float = Field(default=0, ge=-100, le=100)
    tint: float = Field(default=0, ge=-100, le=100)
    saturation: float = Field(default=0, ge=-100, le=100)
    black_point: float = Field(default=0, ge=0, le=0.49)
    white_point: float = Field(default=1, ge=0.51, le=1)
    gamma: float = Field(default=1, ge=0.2, le=3)
    curve: list[CurvePoint] = Field(
        default_factory=lambda: [CurvePoint(x=0, y=0), CurvePoint(x=1, y=1)],
        min_length=2,
        max_length=16,
    )

    @field_validator("curve")
    @classmethod
    def validate_curve(cls, points):
        if points[0].x != 0 or points[-1].x != 1:
            raise ValueError("Curve must start at x=0 and end at x=1")
        if any(a.x >= b.x for a, b in itertools.pairwise(points)):
            raise ValueError("Curve x values must be strictly increasing")
        return points


class ExportRequest(StrictModel):
    adjustments: Adjustments
    format: Literal["jpeg", "png"]
    quality: int = Field(default=95, ge=1, le=100)
