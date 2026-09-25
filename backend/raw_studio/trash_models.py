"""Public Recently removed wire contract."""

from typing import Any, Literal
from uuid import UUID

from pydantic import Field

from .models import StrictModel


class RemoveRequest(StrictModel):
    removal_id: UUID
    expected_generation: str = Field(max_length=200, strict=True)
    expected_record_token: str = Field(min_length=1, max_length=200, strict=True)


class RemovedEntry(StrictModel):
    removal_id: str
    image_id: str
    image: dict[str, Any] | None
    removed_at: str
    managed_bytes: int | None = Field(ge=0, strict=True)
    state: Literal["removed", "pending", "recovery_required", "delete_failed"]
    error: str | None = None


class RemovalStatus(StrictModel):
    removal_id: str
    image_id: str
    state: Literal[
        "pending", "removed", "restored", "deleted", "failed", "recovery_required", "delete_failed"
    ]
    entry: RemovedEntry | None = None
    error: str | None = None


class RemovedListing(StrictModel):
    items: list[RemovedEntry]
    total: int
    # Subtotal of known bytes; not a full total unless accounting_complete.
    managed_bytes: int
    receipt_count: int
    receipt_limit: int
    accounting_complete: bool
