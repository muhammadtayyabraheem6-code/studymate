"""Plain dicts for JSON responses. Times are UTC ISO strings ending in Z."""

from __future__ import annotations

import json
from datetime import datetime

import srs
from models import ChatMessage, Course, Flashcard, Lesson, QuizQuestion, Topic, User

XP_PER_LEVEL = 100


def iso(dt: datetime | None) -> str | None:
    return dt.isoformat(timespec="seconds") + "Z" if dt else None


def user_out(u: User) -> dict:
    return {
        "id": u.id,
        "name": u.name,
        "email": u.email,
        "xp": u.xp,
        "level": u.xp // XP_PER_LEVEL + 1,
        "level_xp": u.xp % XP_PER_LEVEL,
        "level_size": XP_PER_LEVEL,
        "created_at": iso(u.created_at),
    }


def course_brief(c: Course | None) -> dict | None:
    return {"id": c.id, "name": c.name, "code": c.code, "color": c.color} if c else None


def topic_brief(t: Topic | None) -> dict | None:
    return {"id": t.id, "title": t.title, "unit_id": t.unit_id} if t else None


def progress_out(lesson: Lesson) -> dict:
    return {
        "notes": lesson.notes_read_at is not None,
        "cards": lesson.cards_done_at is not None,
        "quiz": lesson.quiz_done_at is not None,
        "done": lesson.steps_done,
        "total": 3,
    }


def card_out(card: Flashcard, now: datetime) -> dict:
    state = srs.CardState(card.ease, card.interval_days, card.repetitions, card.lapses)
    return {
        "id": card.id,
        "lesson_id": card.lesson_id,
        "front": card.front,
        "back": card.back,
        "position": card.position,
        "status": srs.status(card.repetitions, card.interval_days, card.last_reviewed_at is not None),
        "due": card.due_at <= now,
        "due_at": iso(card.due_at),
        "interval_days": card.interval_days,
        "lapses": card.lapses,
        "last_reviewed_at": iso(card.last_reviewed_at),
        "buttons": srs.preview(state),
    }


def question_out(q: QuizQuestion) -> dict:
    """Without the answer: the server grades attempts."""
    return {"id": q.id, "question": q.question, "options": q.options, "position": q.position}


def lesson_summary(
    lesson: Lesson,
    course: Course | None,
    topic: Topic | None,
    cards_total: int = 0,
    cards_due: int = 0,
    questions: int = 0,
) -> dict:
    return {
        "id": lesson.id,
        "title": lesson.title,
        "course": course_brief(course),
        "topic": topic_brief(topic),
        "source_type": lesson.source_type,
        "source_name": lesson.source_name,
        "source_url": lesson.source_url,
        "filed_by": lesson.filed_by,
        "progress": progress_out(lesson),
        "quiz_best": lesson.quiz_best,
        "quiz_total": questions,
        "cards_total": cards_total,
        "cards_due": cards_due,
        "has_roman_urdu": bool(lesson.notes_roman_urdu),
        "created_at": iso(lesson.created_at),
        "last_opened_at": iso(lesson.last_opened_at),
    }


def lesson_detail(lesson: Lesson, course: Course | None, topic: Topic | None, now: datetime) -> dict:
    cards = [card_out(c, now) for c in lesson.flashcards]
    out = lesson_summary(
        lesson,
        course,
        topic,
        cards_total=len(cards),
        cards_due=sum(c["due"] for c in cards),
        questions=len(lesson.questions),
    )
    out.update(
        notes_md=lesson.notes_md,
        notes_roman_urdu=lesson.notes_roman_urdu,
        source_chars=len(lesson.source_text or ""),
        flashcards=cards,
        quiz=[question_out(q) for q in lesson.questions],
    )
    return out


def message_out(m: ChatMessage) -> dict:
    return {
        "id": m.id,
        "role": m.role,
        "content": m.content,
        "sources": json.loads(m.sources_json) if m.sources_json else [],
        "created_at": iso(m.created_at),
    }
