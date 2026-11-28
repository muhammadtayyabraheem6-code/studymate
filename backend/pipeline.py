"""Material in, lesson out: get text, file it into a course and topic, write notes, cards and quiz."""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

import generate
from ai import AI
from deps import owned_course, owned_topic
from models import Course, Flashcard, Lesson, QuizQuestion, Topic, User, utcnow

MAX_STORED_CHARS = 1_000_000


@dataclass
class Material:
    kind: str  # text | file | image | youtube | audio | lecture
    text: str
    name: str | None = None
    url: str | None = None


def excerpt(text: str, size: int = 4000) -> str:
    """The start of a lecture is often greetings, so long texts also give a slice from the middle."""
    if len(text) <= size:
        return text
    head = text[: size * 5 // 8]
    mid = len(text) // 2
    return head + "\n[...]\n" + text[mid : mid + size * 3 // 8]


def describe_source(m: Material) -> str | None:
    """Context for the model. File names are only hints: 'IMG_2031.jpg' is not a title."""
    name = f'"{m.name}"' if m.name else ""
    return {
        "youtube": f"YouTube video {name}",
        "lecture": "a lecture the student recorded in class",
        "audio": f"audio recording {name}",
        "image": f"photo or screenshot {name}",
        "file": f"file {name}",
    }.get(m.kind)


def courses_payload(db: Session, user: User, only: Course | None = None) -> list[dict]:
    courses = [only] if only else db.scalars(select(Course).where(Course.user_id == user.id)).all()
    return [
        {"id": c.id, "name": c.name, "topics": [{"id": t.id, "title": t.title} for t in c.ordered_topics()]}
        for c in courses
    ]


def _save(
    db: Session,
    user: User,
    study: dict,
    *,
    kind: str,
    title: str,
    course_id: int | None,
    topic_id: int | None,
    filed_by: str | None,
    source_text: str = "",
    source_name: str | None = None,
    source_url: str | None = None,
) -> Lesson:
    now = utcnow()
    lesson = Lesson(
        user_id=user.id,
        course_id=course_id,
        topic_id=topic_id,
        title=title[:200] or "Untitled lesson",
        source_type=kind,
        source_name=(source_name or "")[:300] or None,
        source_url=(source_url or "")[:500] or None,
        source_text=source_text[:MAX_STORED_CHARS],
        notes_md=study["notes"],
        filed_by=filed_by,
        created_at=now,
        last_opened_at=now,
    )
    lesson.flashcards = [
        Flashcard(user_id=user.id, front=c["front"], back=c["back"], position=i, due_at=now, created_at=now)
        for i, c in enumerate(study["flashcards"])
    ]
    lesson.questions = [
        QuizQuestion(
            question=q["question"],
            options_json=json.dumps(q["options"], ensure_ascii=False),
            answer_index=q["answer_index"],
            explanation=q["explanation"],
            position=i,
        )
        for i, q in enumerate(study["quiz"])
    ]
    db.add(lesson)
    db.commit()
    return lesson


async def lesson_from_topic(db: Session, ai: AI, user: User, topic_id: int) -> Lesson:
    topic = owned_topic(db, user, topic_id)
    course = db.get(Course, topic.course_id)
    ordered = course.ordered_topics()
    i = next(n for n, t in enumerate(ordered) if t.id == topic.id)
    before = [t.title for t in ordered[max(0, i - 3) : i]]
    after = [t.title for t in ordered[i + 1 : i + 4]]
    study = await generate.study_set_from_topic(ai, course.name, topic.unit.title, topic.title, before, after)
    return _save(
        db,
        user,
        study,
        kind="topic",
        title=topic.title,
        course_id=course.id,
        topic_id=topic.id,
        filed_by="you",
        source_name=f"{course.name} outline",
    )


async def lesson_from_material(
    db: Session,
    ai: AI,
    user: User,
    material: Material,
    *,
    course_id: int | None = None,
    topic_id: int | None = None,
    title: str | None = None,
) -> tuple[Lesson, str | None]:
    """Returns the saved lesson and an optional notice for the student."""
    text = material.text.strip()
    if len(text) < 20:
        raise HTTPException(422, "There is not enough text in this material to make notes from.")

    topic = owned_topic(db, user, topic_id) if topic_id else None
    course = db.get(Course, topic.course_id) if topic else (owned_course(db, user, course_id) if course_id else None)

    # The AI picks whatever the student did not: the topic inside a chosen course, or both.
    payload = [] if topic or (course and not course.ordered_topics()) else courses_payload(db, user, only=course)
    study, (picked_course, picked_topic) = await asyncio.gather(
        generate.study_set_from_material(
            ai, text, describe_source(material), course=course.name if course else None, topic=topic.title if topic else None
        ),
        generate.classify(ai, excerpt(text), payload),
    )

    if topic:
        filed = (course.id, topic.id, "you")
    elif course:
        filed = (course.id, picked_topic if picked_course == course.id else None, "you")
    elif picked_course:
        filed = (picked_course, picked_topic, "ai")
    else:
        filed = (None, None, None)

    notice = None
    if len(text) > generate.MAX_MATERIAL_CHARS:
        pages = generate.MAX_MATERIAL_CHARS // 3000
        notice = f"This material is long, so the notes cover roughly the first {pages} pages."

    lesson = _save(
        db,
        user,
        study,
        kind=material.kind,
        title=(title or "").strip() or study["title"] or material.name or "Untitled lesson",
        course_id=filed[0],
        topic_id=filed[1],
        filed_by=filed[2],
        source_text=text,
        source_name=material.name,
        source_url=material.url,
    )
    return lesson, notice


def lesson_context(db: Session, lesson: Lesson) -> tuple[Course | None, Topic | None]:
    course = db.get(Course, lesson.course_id) if lesson.course_id else None
    topic = db.get(Topic, lesson.topic_id) if lesson.topic_id else None
    return course, topic
