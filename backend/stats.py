"""Aggregate queries shared by the courses, lessons, review and home routes."""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timedelta

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from models import Course, Flashcard, Lesson, QuizQuestion, Topic


def card_counts(db: Session, user_id: int, now: datetime) -> dict[int, tuple[int, int]]:
    """lesson_id -> (cards, cards due now)."""
    due = func.sum(case((Flashcard.due_at <= now, 1), else_=0))
    rows = db.execute(
        select(Flashcard.lesson_id, func.count(), due)
        .where(Flashcard.user_id == user_id)
        .group_by(Flashcard.lesson_id)
    )
    return {lesson_id: (total, int(due_n or 0)) for lesson_id, total, due_n in rows}


def question_counts(db: Session, lesson_ids: list[int]) -> dict[int, int]:
    if not lesson_ids:
        return {}
    rows = db.execute(
        select(QuizQuestion.lesson_id, func.count())
        .where(QuizQuestion.lesson_id.in_(lesson_ids))
        .group_by(QuizQuestion.lesson_id)
    )
    return dict(rows.all())


def lessons_by_topic(db: Session, user_id: int) -> dict[int, list[Lesson]]:
    out: dict[int, list[Lesson]] = defaultdict(list)
    rows = db.scalars(
        select(Lesson)
        .where(Lesson.user_id == user_id, Lesson.topic_id.is_not(None))
        .order_by(Lesson.created_at)
    )
    for lesson in rows:
        out[lesson.topic_id].append(lesson)
    return out


def topic_status(lessons: list[Lesson]) -> str:
    if not lessons:
        return "todo"
    return "done" if any(l.steps_done == 3 for l in lessons) else "started"


def course_stats(db: Session, user_id: int, now: datetime) -> dict[int, dict]:
    stats: dict[int, dict] = defaultdict(
        lambda: {"topics_total": 0, "topics_covered": 0, "topics_done": 0, "lessons": 0, "cards_due": 0}
    )
    for course_id, n in db.execute(
        select(Topic.course_id, func.count())
        .join(Course, Course.id == Topic.course_id)
        .where(Course.user_id == user_id)
        .group_by(Topic.course_id)
    ):
        stats[course_id]["topics_total"] = n

    by_topic: dict[tuple[int, int], list[Lesson]] = defaultdict(list)
    for lesson in db.scalars(select(Lesson).where(Lesson.user_id == user_id, Lesson.course_id.is_not(None))):
        stats[lesson.course_id]["lessons"] += 1
        if lesson.topic_id:
            by_topic[(lesson.course_id, lesson.topic_id)].append(lesson)
    for (course_id, _), lessons in by_topic.items():
        stats[course_id]["topics_covered"] += 1
        stats[course_id]["topics_done"] += topic_status(lessons) == "done"

    for course_id, n in db.execute(
        select(Lesson.course_id, func.count())
        .join(Flashcard, Flashcard.lesson_id == Lesson.id)
        .where(Flashcard.user_id == user_id, Flashcard.due_at <= now, Lesson.course_id.is_not(None))
        .group_by(Lesson.course_id)
    ):
        stats[course_id]["cards_due"] = n
    return stats


def local_day(dt: datetime, tz_offset_min: int) -> date:
    return (dt + timedelta(minutes=tz_offset_min)).date()


def day_start_utc(now: datetime, tz_offset_min: int) -> datetime:
    """UTC time at which the student's local day began."""
    local = now + timedelta(minutes=tz_offset_min)
    return local.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(minutes=tz_offset_min)


def review_numbers(db: Session, user_id: int, now: datetime, tz_offset_min: int) -> dict:
    """Counts for the review page and the home screen. Days follow the student's clock."""
    import srs
    from models import ReviewLog

    start = day_start_utc(now, tz_offset_min)
    end = start + timedelta(days=1)
    today = local_day(now, tz_offset_min)
    rows = db.execute(
        select(Flashcard.due_at, Flashcard.repetitions, Flashcard.interval_days, Flashcard.last_reviewed_at, Lesson.course_id)
        .join(Lesson, Lesson.id == Flashcard.lesson_id)
        .where(Flashcard.user_id == user_id)
    ).all()

    counts = {"new": 0, "learning": 0, "mastered": 0}
    due_now = due_today = 0
    by_course: dict[int | None, int] = defaultdict(int)
    upcoming: dict[date, int] = defaultdict(int)
    for due_at, reps, interval, reviewed_at, course_id in rows:
        counts[srs.status(reps, interval, reviewed_at is not None)] += 1
        if due_at <= now:
            due_now += 1
            by_course[course_id] += 1
        if due_at < end:
            due_today += 1
        else:
            day = local_day(due_at, tz_offset_min)
            if 1 <= (day - today).days <= 7:
                upcoming[day] += 1

    reviewed_today = db.scalar(
        select(func.count()).select_from(ReviewLog).where(ReviewLog.user_id == user_id, ReviewLog.reviewed_at >= start)
    )
    courses = {c.id: c for c in db.scalars(select(Course).where(Course.user_id == user_id))}
    return {
        "total": len(rows),
        "due_now": due_now,
        "due_today": due_today,
        **counts,
        "reviewed_today": reviewed_today,
        "upcoming": [
            {"date": (today + timedelta(days=i)).isoformat(), "count": upcoming[today + timedelta(days=i)]}
            for i in range(1, 8)
        ],
        "by_course": [
            {
                "course_id": cid,
                "name": courses[cid].name if cid in courses else None,
                "color": courses[cid].color if cid in courses else None,
                "due": n,
            }
            for cid, n in sorted(by_course.items(), key=lambda kv: -kv[1])
        ],
    }


def activity(db: Session, user_id: int, now: datetime, tz_offset_min: int) -> dict:
    """Study streak and the last seven days. A day counts when you reviewed cards, took a
    quiz or made a lesson. Today not being done yet does not break the streak."""
    from models import QuizAttempt, ReviewLog

    since = now - timedelta(days=400)
    per_day: dict[date, dict[str, int]] = defaultdict(lambda: {"reviews": 0, "quizzes": 0, "lessons": 0})
    for key, column, uid_col in (
        ("reviews", ReviewLog.reviewed_at, ReviewLog.user_id),
        ("quizzes", QuizAttempt.created_at, QuizAttempt.user_id),
        ("lessons", Lesson.created_at, Lesson.user_id),
    ):
        for (stamp,) in db.execute(select(column).where(uid_col == user_id, column >= since)):
            per_day[local_day(stamp, tz_offset_min)][key] += 1

    today = local_day(now, tz_offset_min)
    day = today if today in per_day else today - timedelta(days=1)
    streak = 0
    while day in per_day:
        streak += 1
        day -= timedelta(days=1)
    week = []
    for i in range(6, -1, -1):
        d = today - timedelta(days=i)
        week.append({"date": d.isoformat(), **(per_day[d] if d in per_day else {"reviews": 0, "quizzes": 0, "lessons": 0})})
    return {"streak_days": streak, "active_today": today in per_day, "week": week}
