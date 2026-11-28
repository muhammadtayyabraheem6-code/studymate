"""Lessons: create from a topic, text, a YouTube link or an uploaded file / lecture recording."""

from __future__ import annotations

import asyncio
import json
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

import extract
import generate
import jobs
import pipeline
import youtube
from ai import AI
from auth import current_user
from db import get_db
from deps import get_ai, owned_course, owned_lesson, owned_topic
from models import Course, Flashcard, Lesson, QuizAttempt, Topic, User, utcnow
from serializers import card_out, lesson_detail, lesson_summary, progress_out, user_out
from stats import card_counts, question_counts

router = APIRouter(prefix="/api/lessons", tags=["lessons"])


# ------------------------------------------------------------------ bodies


class LessonIn(BaseModel):
    source: Literal["topic", "text", "youtube"]
    topic_id: int | None = None
    course_id: int | None = None
    title: str | None = Field(default=None, max_length=200)
    text: str | None = Field(default=None, max_length=1_000_000)
    url: str | None = Field(default=None, max_length=500)
    # True: answer at once with a job (202) and make the lesson in the background (GET /api/jobs/{id}).
    background: bool = False


class LessonPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    course_id: int | None = None
    topic_id: int | None = None
    notes_read: bool | None = None


class AnswerIn(BaseModel):
    question_id: int
    choice: int | None = None


class AttemptIn(BaseModel):
    answers: list[AnswerIn] = Field(max_length=50)


class CardIn(BaseModel):
    front: str = Field(min_length=1, max_length=600)
    back: str = Field(min_length=1, max_length=1200)


# ------------------------------------------------------------------ helpers


def lesson_response(db: Session, lesson: Lesson, notice: str | None = None) -> dict:
    db.refresh(lesson)
    course, topic = pipeline.lesson_context(db, lesson)
    out = {"lesson": lesson_detail(lesson, course, topic, utcnow())}
    if notice:
        out["notice"] = notice
    return out


def _opt_int(value: str | None, field: str) -> int | None:
    if value is None or not str(value).strip() or str(value).strip().lower() in ("null", "none"):
        return None
    try:
        return int(value)
    except ValueError:
        raise HTTPException(422, f"{field} must be a number.") from None


def _like(q: str) -> str:
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


# ------------------------------------------------------------------ create


async def _youtube_material(url: str | None) -> pipeline.Material:
    try:
        video = await asyncio.to_thread(youtube.fetch, url)
    except youtube.YouTubeError as exc:
        raise HTTPException(exc.status, exc.message) from exc
    return pipeline.Material(
        kind="youtube",
        text=video.text,
        name=video.title or f"YouTube video {video.video_id}",
        url=f"https://www.youtube.com/watch?v={video.video_id}",
    )


def _start_lesson_job(request: Request, db: Session, user: User, title: str, source: str, work, **where) -> JSONResponse:
    """Saves a job, starts the work in the background and answers 202 with the job."""
    job = jobs.create(db, user, "lesson", title, source=source, **where)

    async def run(job_db: Session, job_user: User):
        lesson, notice = await work(job_db, job_user)
        return lesson.id, notice

    jobs.start(request.app, job, run)
    return JSONResponse(status_code=202, content={"job": jobs.job_out(job)})


@router.post("", status_code=201)
async def create_lesson(
    body: LessonIn,
    request: Request,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    ai: AI = Depends(get_ai),
):
    if body.source == "topic":
        if not body.topic_id:
            raise HTTPException(422, "Pick a topic from one of your courses.")
        topic = owned_topic(db, user, body.topic_id)
        if body.background:
            return _start_lesson_job(
                request, db, user, topic.title, "topic",
                lambda d, u: _with_notice(pipeline.lesson_from_topic(d, ai, u, topic.id)),
                course_id=topic.course_id, topic_id=topic.id,
            )
        lesson = await pipeline.lesson_from_topic(db, ai, user, body.topic_id)
        return lesson_response(db, lesson)

    if body.source == "text":
        if len((body.text or "").strip()) < 20:
            raise HTTPException(422, "There is not enough text in this material to make notes from.")
        material = pipeline.Material(kind="text", text=body.text or "")
        get_material = None
    else:
        if not (body.url or "").strip():
            raise HTTPException(422, "Paste a YouTube link.")
        material = None
        get_material = lambda: _youtube_material(body.url)  # noqa: E731

    where = {"course_id": body.course_id, "topic_id": body.topic_id, "title": body.title}
    if body.background:
        if body.topic_id:
            owned_topic(db, user, body.topic_id)
        elif body.course_id:
            owned_course(db, user, body.course_id)
        title = (body.title or "").strip() or ("Pasted text" if material else "YouTube video")

        async def work(d: Session, u: User):
            m = material or await get_material()
            return await pipeline.lesson_from_material(d, ai, u, m, **where)

        return _start_lesson_job(
            request, db, user, title, body.source, work, course_id=body.course_id, topic_id=body.topic_id
        )

    material = material or await get_material()
    lesson, notice = await pipeline.lesson_from_material(db, ai, user, material, **where)
    return lesson_response(db, lesson, notice)


async def _with_notice(coro):
    return await coro, None


@router.post("/upload", status_code=201)
async def upload_lesson(
    request: Request,
    file: UploadFile = File(...),
    course_id: str | None = Form(default=None),
    topic_id: str | None = Form(default=None),
    title: str | None = Form(default=None),
    lecture: bool = Form(default=False),
    background: bool = Form(default=False),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    ai: AI = Depends(get_ai),
):
    """PDF, Word, PowerPoint, Excel, text, images, and audio. lecture=true marks a recording
    made with the in-app lecture recorder. background=true answers at once with a job (202)."""
    limit_mb = request.app.state.settings.max_upload_mb
    data = await file.read(limit_mb * 1024 * 1024 + 1)
    if len(data) > limit_mb * 1024 * 1024:
        raise HTTPException(413, f"This file is larger than {limit_mb} MB.")
    if not data:
        raise HTTPException(422, "The file is empty.")

    name = (file.filename or "upload").strip()[:300]
    kind, mime = extract.kind_of(name, file.content_type)
    source = ("lecture" if lecture else "audio") if kind == "audio" else "image" if kind == "image" else "file"
    where = {
        "course_id": _opt_int(course_id, "course_id"),
        "topic_id": _opt_int(topic_id, "topic_id"),
        "title": (title or "").strip() or None,
    }

    async def work(d: Session, u: User):
        # Reading the file (and transcribing audio or scanned pages) is part of the slow work.
        if kind == "audio":
            text = await generate.transcribe(ai, data, mime, name)
        elif kind == "image":
            text = await generate.image_text(ai, data, mime, name)
        elif kind == "document":
            text = await asyncio.to_thread(extract.document_text, data, name)
            if extract.extension(name) == "pdf" and len(text.strip()) < extract.SCANNED_PDF_CHARS:
                text = await generate.scanned_pdf_text(ai, data, name)
        else:
            text = extract.decode_text(data)
        material = pipeline.Material(kind=source, text=text, name=name)
        return await pipeline.lesson_from_material(d, ai, u, material, **where)

    if background:
        if where["topic_id"]:
            owned_topic(db, user, where["topic_id"])
        elif where["course_id"]:
            owned_course(db, user, where["course_id"])
        label = where["title"] or ("Lecture recording" if source == "lecture" else name)
        return _start_lesson_job(
            request, db, user, label, source, work, course_id=where["course_id"], topic_id=where["topic_id"]
        )
    lesson, notice = await work(db, user)
    return lesson_response(db, lesson, notice)


# --------------------------------------------------------------------- read


@router.get("")
def list_lessons(
    course_id: int | None = None,
    topic_id: int | None = None,
    unfiled: bool = False,
    q: str | None = Query(default=None, max_length=200),
    sort: Literal["recent", "opened", "title"] = "recent",
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    stmt = select(Lesson).where(Lesson.user_id == user.id)
    if course_id is not None:
        stmt = stmt.where(Lesson.course_id == course_id)
    if topic_id is not None:
        stmt = stmt.where(Lesson.topic_id == topic_id)
    if unfiled:
        stmt = stmt.where(Lesson.course_id.is_(None))
    if q and q.strip():
        like = _like(q.strip())
        stmt = stmt.where(
            or_(
                Lesson.title.ilike(like, escape="\\"),
                Lesson.notes_md.ilike(like, escape="\\"),
                Lesson.source_name.ilike(like, escape="\\"),
            )
        )
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    order = {
        "recent": (Lesson.created_at.desc(), Lesson.id.desc()),
        "opened": (func.coalesce(Lesson.last_opened_at, Lesson.created_at).desc(), Lesson.id.desc()),
        "title": (func.lower(Lesson.title), Lesson.id),
    }[sort]
    lessons = db.scalars(stmt.order_by(*order).limit(limit).offset(offset)).all()

    courses = {c.id: c for c in db.scalars(select(Course).where(Course.user_id == user.id))}
    topic_ids = {l.topic_id for l in lessons if l.topic_id}
    topics = {t.id: t for t in db.scalars(select(Topic).where(Topic.id.in_(topic_ids)))} if topic_ids else {}
    cards = card_counts(db, user.id, utcnow())
    questions = question_counts(db, [l.id for l in lessons])
    return {
        "total": total,
        "lessons": [
            lesson_summary(
                l,
                courses.get(l.course_id),
                topics.get(l.topic_id),
                *cards.get(l.id, (0, 0)),
                questions.get(l.id, 0),
            )
            for l in lessons
        ],
    }


@router.get("/{lesson_id}")
def get_lesson(lesson_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    lesson = owned_lesson(db, user, lesson_id)
    lesson.last_opened_at = utcnow()
    db.commit()
    return lesson_response(db, lesson)


@router.get("/{lesson_id}/source")
def get_source(lesson_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    lesson = owned_lesson(db, user, lesson_id)
    return {
        "source_type": lesson.source_type,
        "source_name": lesson.source_name,
        "source_url": lesson.source_url,
        "text": lesson.source_text,
    }


# -------------------------------------------------------------------- write


@router.patch("/{lesson_id}")
def update_lesson(
    lesson_id: int, body: LessonPatch, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    lesson = owned_lesson(db, user, lesson_id)
    data = body.model_dump(exclude_unset=True)
    if data.get("title"):
        lesson.title = " ".join(data["title"].split())[:200] or lesson.title

    if data.get("topic_id") is not None:  # filing into a topic also files into its course
        topic = owned_topic(db, user, data["topic_id"])
        lesson.course_id, lesson.topic_id, lesson.filed_by = topic.course_id, topic.id, "you"
    elif "course_id" in data:
        if data["course_id"] is None:
            lesson.course_id, lesson.topic_id, lesson.filed_by = None, None, None
        else:
            course = owned_course(db, user, data["course_id"])
            if lesson.course_id != course.id:
                lesson.topic_id = None
            lesson.course_id, lesson.filed_by = course.id, "you"
    elif "topic_id" in data:  # explicit null: keep the course, drop the topic
        lesson.topic_id = None

    if "notes_read" in data and data["notes_read"] is not None:
        lesson.notes_read_at = (lesson.notes_read_at or utcnow()) if data["notes_read"] else None
    db.commit()
    return lesson_response(db, lesson)


@router.delete("/{lesson_id}")
def delete_lesson(lesson_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    db.delete(owned_lesson(db, user, lesson_id))
    db.commit()
    return {"deleted": True}


@router.post("/{lesson_id}/flashcards", status_code=201)
def add_card(
    lesson_id: int, body: CardIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    lesson = owned_lesson(db, user, lesson_id)
    position = max((c.position for c in lesson.flashcards), default=-1) + 1
    card = Flashcard(lesson_id=lesson.id, user_id=user.id, front=body.front.strip(), back=body.back.strip(),
                     position=position, due_at=utcnow())
    db.add(card)
    lesson.cards_done_at = None  # a new card has not been reviewed yet
    db.commit()
    return {"card": card_out(card, utcnow())}


@router.post("/{lesson_id}/quiz-attempts", status_code=201)
def submit_quiz(
    lesson_id: int, body: AttemptIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    """Grades on the server. XP: 10 for each correct answer above your previous best,
    plus 20 for a perfect first attempt, so retaking a quiz cannot farm XP."""
    lesson = owned_lesson(db, user, lesson_id)
    questions = lesson.questions
    if not questions:
        raise HTTPException(409, "This lesson has no quiz.")

    chosen = {a.question_id: a.choice for a in body.answers}
    results, score = [], 0
    for q in questions:
        choice = chosen.get(q.id)
        correct = choice == q.answer_index
        score += correct
        results.append(
            {
                "question_id": q.id,
                "question": q.question,
                "options": q.options,
                "chosen": choice,
                "correct_index": q.answer_index,
                "correct": correct,
                "explanation": q.explanation,
            }
        )
    total = len(questions)
    first = not db.scalar(
        select(func.count()).select_from(QuizAttempt).where(QuizAttempt.lesson_id == lesson.id)
    )
    previous_best = lesson.quiz_best or 0
    xp = 10 * max(0, score - previous_best) + (20 if first and score == total else 0)

    now = utcnow()
    lesson.quiz_best = max(previous_best, score)
    lesson.quiz_done_at = lesson.quiz_done_at or now
    user.xp += xp
    db.add(
        QuizAttempt(
            lesson_id=lesson.id,
            user_id=user.id,
            score=score,
            total=total,
            answers_json=json.dumps([{"question_id": r["question_id"], "chosen": r["chosen"]} for r in results]),
            xp_gained=xp,
            created_at=now,
        )
    )
    db.commit()
    return {
        "score": score,
        "total": total,
        "percent": round(100 * score / total),
        "best": lesson.quiz_best,
        "first_attempt": first,
        "xp_gained": xp,
        "results": results,
        "progress": progress_out(lesson),
        "user": user_out(user),
    }
