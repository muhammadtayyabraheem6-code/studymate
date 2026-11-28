"""No account needed: the landing page's live demo, where a visitor types a course name and
watches its outline appear on the map. Nothing is saved."""

from __future__ import annotations

import time

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

import generate
from ai import AI
from deps import get_ai

router = APIRouter(tags=["public"])

WINDOW_SECONDS = 10 * 60
OUTLINES_PER_WINDOW = 6  # per visitor, so an open page cannot use up the Gemini quota


class OutlinePreviewIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)


def _rate_limit(request: Request) -> None:
    hits = request.app.state.outline_hits
    visitor = request.client.host if request.client else "unknown"
    now = time.monotonic()
    recent = [t for t in hits.get(visitor, []) if now - t < WINDOW_SECONDS]
    if len(recent) >= OUTLINES_PER_WINDOW:
        hits[visitor] = recent
        raise HTTPException(429, "That is enough outlines for now. Try again in a few minutes.")
    hits[visitor] = [*recent, now]


@router.post("/api/outline")
async def outline_preview(body: OutlinePreviewIn, request: Request, ai: AI = Depends(get_ai)):
    name = " ".join(body.name.split())
    if not name:
        raise HTTPException(422, "Type a course name.")
    _rate_limit(request)
    units = await generate.outline_from_name(ai, name)
    return {
        "name": name,
        "units": len(units),
        "topics": [{"unit": u["title"], "title": t} for u in units for t in u["topics"]],
        "mock": ai.is_mock,
    }
