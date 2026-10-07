import itertools
import unicodedata
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Review(StrictModel):
    rating: int = Field(default=0, ge=0, le=5, strict=True)
    flag: Literal["unflagged", "picked", "rejected"] = "unflagged"


class ReviewPatch(Review):
    """Defaults describe the domain; only explicitly set fields are patched."""

    @model_validator(mode="after")
    def nonempty(self):
        if not self.model_fields_set:
            raise ValueError("Set at least one of rating or flag")
        return self


class CurvePoint(StrictModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class Crop(StrictModel):
    x: float = Field(default=0, ge=0, le=1, strict=True)
    y: float = Field(default=0, ge=0, le=1, strict=True)
    width: float = Field(default=1, ge=0.001, le=1, strict=True)
    height: float = Field(default=1, ge=0.001, le=1, strict=True)

    @model_validator(mode="after")
    def contained(self):
        # One binary64 epsilon permits ordinary normalized-edge addition only.
        if self.x + self.width > 1 + 2**-52 or self.y + self.height > 1 + 2**-52:
            raise ValueError("Crop must stay inside the safe canvas")
        return self


class Frame(StrictModel):
    rotation: int = Field(default=0, strict=True)
    flip_horizontal: StrictBool = False
    flip_vertical: StrictBool = False
    straighten: float = Field(default=0, ge=-45, le=45, strict=True)
    crop: Crop = Field(default_factory=Crop)
    aspect: Literal["free", "original", "1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16"] = "free"

    @field_validator("rotation")
    @classmethod
    def quarter_turn(cls, value):
        if value not in (0, 90, 180, 270):
            raise ValueError("Rotation must be 0, 90, 180 or 270 clockwise degrees")
        return value


class Lens(StrictModel):
    profile: str | None = Field(default=None, strict=True, max_length=200)
    distortion: StrictBool = False
    vignetting: StrictBool = False
    tca: StrictBool = False


class Detail(StrictModel):
    luminance: float = Field(default=0, ge=0, le=100, strict=True)
    color: float = Field(default=0, ge=0, le=100, strict=True)
    sharpening: float = Field(default=0, ge=0, le=100, strict=True)


class LocalMaskPoint(StrictModel):
    x: float = Field(ge=0, le=1, strict=True)
    y: float = Field(ge=0, le=1, strict=True)


class LocalMaskBase(StrictModel):
    id: str = Field(strict=True)
    name: str = Field(strict=True)
    enabled: StrictBool
    inverted: StrictBool
    exposure: float = Field(ge=-4, le=4, strict=True)

    @field_validator("id")
    @classmethod
    def uuid_id(cls, value):
        # Preserve the wire identifier; IDs are metadata, never paths.
        if str(UUID(value)) != value.lower():
            raise ValueError("Mask ID must be a hyphenated UUID string")
        return value

    @field_validator("name")
    @classmethod
    def valid_name(cls, value):
        if any(unicodedata.category(char) in {"Cc", "Cs"} for char in value):
            raise ValueError("Mask name must not contain controls or invalid Unicode")
        value = value.strip()
        if not 1 <= len(value) <= 80:
            raise ValueError("Mask name must contain 1–80 Unicode code points")
        return value


class GradientMaskBase(LocalMaskBase):
    start: LocalMaskPoint
    end: LocalMaskPoint


class LocalMask(GradientMaskBase):
    kind: Literal["linear"]

    @model_validator(mode="after")
    def separated(self):
        if (self.end.x - self.start.x)**2 + (self.end.y - self.start.y)**2 < 1e-6:
            raise ValueError("Gradient endpoints must be at least 0.001 apart")
        return self


class RadialMask(GradientMaskBase):
    kind: Literal["radial"]
    feather: float = Field(ge=0, le=1, strict=True)

    @model_validator(mode="after")
    def ellipse_bounds(self):
        if self.end.x - self.start.x < .001 or self.end.y - self.start.y < .001:
            raise ValueError("Ellipse width and height must each be at least 0.001")
        return self


class BrushPoint(StrictModel):
    x: int = Field(ge=0, le=1000000, strict=True)
    y: int = Field(ge=0, le=1000000, strict=True)


class BrushStroke(StrictModel):
    operation: Literal["add", "erase"]
    radius: float = Field(ge=.001, le=.1, strict=True)
    feather: float = Field(ge=0, le=1, strict=True)
    points: list[BrushPoint] = Field(min_length=1, max_length=64)


class BrushMask(LocalMaskBase):
    kind: Literal["brush"]
    strokes: list[BrushStroke] = Field(max_length=32)


class LocalMasks(StrictModel):
    version: Literal[1]
    items: list[Annotated[LocalMask | RadialMask | BrushMask, Field(discriminator="kind")]] = Field(max_length=8)

    @field_validator("version", mode="before")
    @classmethod
    def strict_version(cls, value):
        if type(value) is not int:
            raise ValueError("Mask version must be integer 1")
        return value

    @field_validator("items")
    @classmethod
    def unique_ids(cls, items):
        strokes = [stroke for item in items if item.kind == "brush" for stroke in item.strokes]
        if len(strokes) > 32 or sum(len(stroke.points) for stroke in strokes) > 64:
            raise ValueError("Use at most 32 strokes and 64 vertices across all brush masks")
        if len({UUID(item.id) for item in items}) != len(items):
            raise ValueError("Mask IDs must be unique")
        return items


class Adjustments(StrictModel):
    local_masks: LocalMasks = Field(default_factory=lambda: LocalMasks(version=1, items=[]))
    detail: Detail = Field(default_factory=Detail)
    lens: Lens = Field(default_factory=Lens)
    frame: Frame = Field(default_factory=Frame)
    tone_mapping: Literal["none", "reinhard"] = "none"
    hdr_white_point: float = Field(default=4, ge=1, le=64)
    white_balance_red: float = Field(default=1, ge=0.25, le=4, strict=True)
    white_balance_blue: float = Field(default=1, ge=0.25, le=4, strict=True)
    exposure: float = Field(default=0, ge=-4, le=4)
    highlights: float = Field(default=0, ge=-100, le=100)
    shadows: float = Field(default=0, ge=-100, le=100)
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


class HDRRequest(StrictModel):
    image_ids: list[UUID] = Field(min_length=2, max_length=7)
    exposure_evs: list[Annotated[float, Field(ge=-30, le=30)]] = Field(min_length=2, max_length=7)
    reference_id: UUID
    align: StrictBool
    deghost: Literal["off", "reference"]

    @model_validator(mode="after")
    def valid_bracket(self):
        if len(set(self.image_ids)) != len(self.image_ids):
            raise ValueError("HDR requires unique original images")
        if len(self.exposure_evs) != len(self.image_ids):
            raise ValueError("HDR requires one exposure EV per image")
        if self.reference_id not in self.image_ids:
            raise ValueError("HDR reference must be a selected image")
        if not 0.5 <= max(self.exposure_evs) - min(self.exposure_evs) <= 16:
            raise ValueError("HDR exposure span must be between 0.5 and 16 stops")
        return self


class FocusRequest(StrictModel):
    image_ids: list[UUID] = Field(min_length=2, max_length=12)
    reference_id: UUID
    align: StrictBool

    @model_validator(mode="after")
    def valid_sources(self):
        if len(set(self.image_ids)) != len(self.image_ids):
            raise ValueError("Focus requires unique original images")
        if self.reference_id not in self.image_ids:
            raise ValueError("Focus reference must be a selected image")
        return self


class NoiseRequest(FocusRequest):
    """Identical selection schema; noise reduction has no EV/deghost/focus controls."""

    @model_validator(mode="after")
    def valid_sources(self):
        if len(set(self.image_ids)) != len(self.image_ids):
            raise ValueError("Noise requires unique original images")
        if self.reference_id not in self.image_ids:
            raise ValueError("Noise reference must be a selected image")
        return self


class ExportRequest(StrictModel):
    adjustments: Adjustments
    format: Literal["jpeg", "png"]
    quality: int = Field(default=95, ge=1, le=100)


class WhiteBalanceRequest(StrictModel):
    """A location in the current framed output, not the displayed JPEG."""

    frame: Frame
    lens: Lens = Field(default_factory=Lens)
    x: float = Field(ge=0, lt=1, strict=True)
    y: float = Field(ge=0, lt=1, strict=True)


class DetailRequest(StrictModel):
    """Full-resolution inspection rectangle in effective framed output pixels."""

    adjustments: Adjustments = Field(default_factory=Adjustments)
    before: StrictBool = False
    x: int = Field(default=0, ge=0, strict=True)
    y: int = Field(default=0, ge=0, strict=True)
    width: int = Field(ge=1, le=1024, strict=True)
    height: int = Field(ge=1, le=1024, strict=True)
