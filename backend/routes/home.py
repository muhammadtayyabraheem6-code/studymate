"""The home screen in one request, and a full data export for the settings page."""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

import jobs
from auth import account_out, current_user
from db import get_db
from models import ChatMessage, Course, Lesson, QuizAttempt, Topic, User, utcnow
from routes.courses import EMPTY_STATS, course_summary
from serializers import course_brief, iso, lesson_summary, user_out
from stats import activity, card_counts, course_stats, lessons_by_topic, question_counts, review_numbers, topic_status

router = APIRouter(tags=["home"])


@router.get("/api/home")
def home(
    request: Request,
    tz_offset: int = Query(default=0, ge=-840, le=840, description="Minutes ahead of UTC, e.g. 300 for Pakistan"),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    now = utcnow()
    courses = db.scalars(
        select(Course).where(Course.user_id == user.id).order_by(Course.position, Course.id)
    ).all()
    stats = course_stats(db, user.id, now)
    by_topic = lessons_by_topic(db, user.id)

    maps, next_up, lowest = [], None, None
    for course in courses:
        s = stats.get(course.id) or EMPTY_STATS
        topics = [
            {
                "id": t.id,
                "title": t.title,
                "unit_index": ui,
                "unit": u.title,
                "status": topic_status(by_topic.get(t.id, [])),
            }
            for ui, u in enumerate(course.units)
            for t in u.topics
        ]
        maps.append({**course_summary(course, s), "topics": topics})
        todo = next((t for t in topics if t["status"] == "todo"), None)
        if todo:  # suggest the next topic of the course you are furthest behind in
            ratio = s["topics_covered"] / max(1, s["topics_total"])
            if lowest is None or ratio < lowest:
                lowest = ratio
                next_up = {
                    "course": course_brief(course),
                    "topic": {"id": todo["id"], "title": todo["title"], "unit": todo["unit"]},
                    "topics_covered": s["topics_covered"],
                    "topics_total": s["topics_total"],
                }

    recent = db.scalars(
        select(Lesson)
        .where(Lesson.user_id == user.id)
        .order_by(func.coalesce(Lesson.last_opened_at, Lesson.created_at).desc(), Lesson.id.desc())
        .limit(25)
    ).all()
    cards = card_counts(db, user.id, now)
    shown = recent[:6]
    questions = question_counts(db, [l.id for l in shown] + [l.id for l in recent if l.steps_done < 3][:1])
    by_id = {c.id: c for c in courses}

    def summary(lesson: Lesson) -> dict:
        topic = db.get(Topic, lesson.topic_id) if lesson.topic_id else None
        total, due = cards.get(lesson.id, (0, 0))
        return lesson_summary(lesson, by_id.get(lesson.course_id), topic, total, due, questions.get(lesson.id, 0))

    unfinished = next((l for l in recent if l.steps_done < 3), None)
    resume = summary(unfinished) if unfinished else None

    review = review_numbers(db, user.id, now, tz_offset)
    lesson_count = db.scalar(select(func.count()).select_from(Lesson).where(Lesson.user_id == user.id))
    # Quiz accuracy counts first attempts only, so retaking a quiz you know cannot inflate it.
    first_ids = (
        select(func.min(QuizAttempt.id)).where(QuizAttempt.user_id == user.id).group_by(QuizAttempt.lesson_id)
    )
    correct, answered = db.execute(
        select(func.coalesce(func.sum(QuizAttempt.score), 0), func.coalesce(func.sum(QuizAttempt.total), 0))
        .where(QuizAttempt.id.in_(first_ids))
    ).one()
    return {
        "user": account_out(request, db, user),
        "totals": {
            "courses": len(courses),
            "lessons": lesson_count,
            "topics_total": sum(m["topics_total"] for m in maps),
            "topics_covered": sum(m["topics_covered"] for m in maps),
            "topics_done": sum(m["topics_done"] for m in maps),
            "quizzes_taken": int(db.scalar(select(func.count()).select_from(first_ids.subquery())) or 0),
            "quiz_accuracy": round(100 * correct / answered) if answered else None,
        },
        "resume": resume,
        "recent": [summary(l) for l in shown],
        "next_up": next_up,
        "review": {k: review[k] for k in ("total", "due_now", "due_today", "new", "learning", "mastered", "reviewed_today")},
        "activity": activity(db, user.id, now, tz_offset),
        "courses": maps,
        "jobs": [jobs.job_out(j, now) for j in jobs.visible(db, user.id)],
    }


@router.get("/api/export")
def export(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Everything you made, as one JSON file."""
    courses = db.scalars(select(Course).where(Course.user_id == user.id).order_by(Course.position)).all()
    lessons = db.scalars(select(Lesson).where(Lesson.user_id == user.id).order_by(Lesson.created_at)).all()
    attempts = db.scalars(select(QuizAttempt).where(QuizAttempt.user_id == user.id)).all()
    messages = db.scalars(select(ChatMessage).where(ChatMessage.user_id == user.id).order_by(ChatMessage.id)).all()
    data = {
        "exported_at": iso(utcnow()),
        "user": user_out(user),
        "courses": [
            {
                "id": c.id,
                "name": c.name,
                "code": c.code,
                "units": [{"title": u.title, "topics": [{"id": t.id, "title": t.title} for t in u.topics]} for u in c.units],
            }
            for c in courses
        ],
        "lessons": [
            {
                "id": l.id,
                "title": l.title,
                "course_id": l.course_id,
                "topic_id": l.topic_id,
                "source_type": l.source_type,
                "source_name": l.source_name,
                "source_url": l.source_url,
                "source_text": l.source_text,
                "notes_md": l.notes_md,
                "notes_roman_urdu": l.notes_roman_urdu,
                "created_at": iso(l.created_at),
                "flashcards": [
                    {"front": c.front, "back": c.back, "interval_days": c.interval_days, "due_at": iso(c.due_at)}
                    for c in l.flashcards
                ],
                "quiz": [
                    {"question": q.question, "options": q.options, "answer_index": q.answer_index, "explanation": q.explanation}
                    for q in l.questions
                ],
            }
            for l in lessons
        ],
        "quiz_attempts": [
            {"lesson_id": a.lesson_id, "score": a.score, "total": a.total, "created_at": iso(a.created_at)} for a in attempts
        ],
        "chat": [
            {"course_id": m.course_id, "lesson_id": m.lesson_id, "role": m.role, "content": m.content, "created_at": iso(m.created_at)}
            for m in messages
        ],
    }
    return Response(
        json.dumps(data, ensure_ascii=False, indent=2),
        media_type="application/json",
        headers={"Content-Disposition": 'attachment; filename="studymate-export.json"'},
    )
