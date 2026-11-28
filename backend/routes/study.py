"""Spaced repetition: the due queue, grading a card, editing cards, and review numbers."""

from __future__ import annotations

from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

import srs
from auth import current_user
from db import get_db
from deps import owned_card, owned_course, owned_lesson
from models import Course, Flashcard, Lesson, ReviewLog, User, utcnow
from serializers import card_out, course_brief, progress_out, user_out
from stats import activity, review_numbers

router = APIRouter(tags=["review"])
XP_PER_REVIEW = 2


class ReviewIn(BaseModel):
    grade: Literal["again", "hard", "good", "easy"]


class CardPatch(BaseModel):
    front: str | None = Field(default=None, min_length=1, max_length=600)
    back: str | None = Field(default=None, min_length=1, max_length=1200)


def _due_count(db: Session, user_id: int) -> int:
    return db.scalar(
        select(func.count()).select_from(Flashcard).where(Flashcard.user_id == user_id, Flashcard.due_at <= utcnow())
    )


@router.get("/api/review/due")
def due_cards(
    course_id: int | None = None,
    lesson_id: int | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Cards due now: cards you have seen before come first, then new ones in lesson order."""
    now = utcnow()
    stmt = (
        select(Flashcard, Lesson)
        .join(Lesson, Lesson.id == Flashcard.lesson_id)
        .where(Flashcard.user_id == user.id, Flashcard.due_at <= now)
    )
    if lesson_id is not None:
        owned_lesson(db, user, lesson_id)
        stmt = stmt.where(Flashcard.lesson_id == lesson_id)
    if course_id is not None:
        owned_course(db, user, course_id)
        stmt = stmt.where(Lesson.course_id == course_id)
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = db.execute(
        stmt.order_by(
            Flashcard.last_reviewed_at.is_(None),
            Flashcard.due_at,
            Lesson.created_at,
            Flashcard.position,
        ).limit(limit)
    ).all()
    courses = {c.id: c for c in db.scalars(select(Course).where(Course.user_id == user.id))}
    cards = []
    for card, lesson in rows:
        out = card_out(card, now)
        out["lesson"] = {"id": lesson.id, "title": lesson.title}
        out["course"] = course_brief(courses.get(lesson.course_id))
        cards.append(out)
    return {"total": total, "cards": cards}


@router.post("/api/flashcards/{card_id}/review")
def review_card(
    card_id: int, body: ReviewIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    card = owned_card(db, user, card_id)
    now = utcnow()
    was_due = card.due_at <= now + timedelta(seconds=30)
    result = srs.schedule(srs.CardState(card.ease, card.interval_days, card.repetitions, card.lapses), body.grade, now)
    card.ease = result.state.ease
    card.interval_days = result.state.interval_days
    card.repetitions = result.state.repetitions
    card.lapses = result.state.lapses
    card.due_at = result.due_at
    card.last_reviewed_at = now
    db.add(
        ReviewLog(
            card_id=card.id,
            user_id=user.id,
            grade=body.grade,
            interval_days=card.interval_days,
            was_due=was_due,
            reviewed_at=now,
        )
    )
    xp = XP_PER_REVIEW if was_due else 0
    user.xp += xp

    lesson = card.lesson
    if lesson.cards_done_at is None and all(c.last_reviewed_at is not None for c in lesson.flashcards):
        lesson.cards_done_at = now
    db.commit()
    return {
        "card": card_out(card, now),
        "xp_gained": xp,
        "due_now": _due_count(db, user.id),
        "lesson_progress": progress_out(lesson),
        "user": user_out(user),
    }


@router.patch("/api/flashcards/{card_id}")
def edit_card(card_id: int, body: CardPatch, user: User = Depends(current_user), db: Session = Depends(get_db)):
    card = owned_card(db, user, card_id)
    if body.front is not None and body.front.strip():
        card.front = body.front.strip()
    if body.back is not None and body.back.strip():
        card.back = body.back.strip()
    db.commit()
    return {"card": card_out(card, utcnow())}


@router.delete("/api/flashcards/{card_id}")
def delete_card(card_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    card = owned_card(db, user, card_id)
    lesson = card.lesson
    db.delete(card)
    db.flush()
    db.refresh(lesson)
    remaining = lesson.flashcards
    if remaining and lesson.cards_done_at is None and all(c.last_reviewed_at for c in remaining):
        lesson.cards_done_at = utcnow()
    db.commit()
    return {"deleted": True}


@router.get("/api/review/summary")
def review_summary(
    tz_offset: int = Query(default=0, ge=-840, le=840, description="Minutes ahead of UTC, e.g. 300 for Pakistan"),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    now = utcnow()
    return {**review_numbers(db, user.id, now, tz_offset), **activity(db, user.id, now, tz_offset)}
