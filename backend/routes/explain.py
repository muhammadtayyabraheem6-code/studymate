"""'Roman Urdu mein samjhao': explain a whole lesson or a highlighted part in Roman Urdu."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

import generate
from ai import AI
from auth import current_user
from db import get_db
from deps import get_ai, owned_lesson
from models import User

router = APIRouter(tags=["explain"])


class ExplainIn(BaseModel):
    lesson_id: int | None = None
    # A highlighted part of the notes, a flashcard, or a quiz explanation.
    text: str | None = Field(default=None, max_length=8000)
    # Whole-lesson explanations are saved; force=true writes a fresh one.
    force: bool = False


@router.post("/api/explain")
async def explain(
    body: ExplainIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    ai: AI = Depends(get_ai),
):
    lesson = owned_lesson(db, user, body.lesson_id) if body.lesson_id is not None else None

    if body.text and body.text.strip():
        markdown = await generate.roman_urdu(
            ai, body.text.strip(), snippet=True, title=lesson.title if lesson else ""
        )
        return {"scope": "snippet", "markdown": markdown, "cached": False}

    if lesson is None:
        raise HTTPException(422, "Send a lesson_id, or some text to explain.")
    if lesson.notes_roman_urdu and not body.force:
        return {"scope": "lesson", "markdown": lesson.notes_roman_urdu, "cached": True}

    markdown = await generate.roman_urdu(ai, lesson.notes_md)
    lesson.notes_roman_urdu = markdown
    db.commit()
    return {"scope": "lesson", "markdown": markdown, "cached": False}
