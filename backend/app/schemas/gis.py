from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class GisServiceLateralUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tie_notes: str | None = Field(default=None, max_length=2000)
    material: str | None = Field(default=None, max_length=64)
    diameter_mm: int | None = Field(default=None, ge=1, le=2000)
