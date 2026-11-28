"""The admin page: who uses StudyMate, how much AI they use, and whether Gemini and Groq answer.

Only admins may call these (auth.is_admin). An admin cannot block or delete their own account or
another admin's here.
"""

from __future__ import annotations

from datetime import datetime, time as clock, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session

import jobs
from ai import AI
from auth import current_user, is_admin
from config import Settings
from db import get_db
from models import AICall, AppSetting, Course, Flashcard, Job, Lesson, QuizAttempt, ReviewLog, User, utcnow
from serializers import iso

router = APIRouter(prefix="/api/admin", tags=["admin"])
WEEK = timedelta(days=7)
PROVIDERS = ("gemini", "groq")


def admin_user(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)) -> User:
    if not is_admin(db, request.app.state.settings, user):
        raise HTTPException(403, "Only the StudyMate admin can open this page.")
    return user


# ------------------------------------------------------------------ helpers


def _flush(request: Request) -> None:
    """Write the AI request rows still waiting in memory, so the page shows the latest ones."""
    recorder = getattr(request.app.state, "recorder", None)
    if recorder is not None:
        recorder.flush()


def _count(db: Session, stmt) -> int:  # noqa: ANN001
    return int(db.scalar(stmt) or 0)


def _call_out(c: AICall) -> dict:
    return {
        "id": c.id,
        "at": iso(c.at),
        "task": c.task,
        "provider": c.provider,
        "model": c.model,
        "ok": c.ok,
        "backup": c.backup,
        "shortened": c.shortened,
        "seconds": round(c.seconds or 0.0, 1),
        "error": c.error,
    }


def _trouble(error: str | None) -> str:
    """The kind of failure, in one word, from its message."""
    low = (error or "").lower()
    if "key" in low:
        return "key"
    if "reach" in low or "internet" in low:
        return "offline"
    if any(word in low for word in ("busy", "limit", "too long to answer", "took too long", "stuck")):
        return "busy"
    return "error"


def _provider(db: Session, ai: AI, name: str, day_start: datetime) -> dict:
    status = ai.status()
    if name == "gemini":
        ready, model, fallbacks, extra = ai.gemini_ready, status["model"], status["fallbacks"], {"thinking": status["thinking"]}
    else:
        g = status["groq"]
        ready, model, fallbacks = g["ready"], g["model"], g["fallbacks"]
        extra = {"tpm": g["tpm"], "whisper": g["whisper"], "problem": g["problem"]}
    mine = AICall.provider == name
    use = AICall.task != "check"  # the admin's own checks show in the state, not in the counts
    last = db.scalars(select(AICall).where(mine).order_by(AICall.at.desc(), AICall.id.desc()).limit(1)).first()
    last_ok = db.scalar(select(func.max(AICall.at)).where(mine, AICall.ok.is_(True)))
    today = AICall.at >= day_start
    if ai.is_mock:
        state = "mock"
    elif not ready:
        state = "off"
    elif last is None:
        state = "unused"
    elif last.ok:
        state = "working"
    else:
        state = _trouble(last.error)
    return {
        "ready": ready,
        "model": model,
        "fallbacks": fallbacks,
        "state": state,
        "last": _call_out(last) if last else None,
        "last_ok_at": iso(last_ok),
        "today": {
            "calls": _count(db, select(func.count(AICall.id)).where(mine, use, today)),
            "failed": _count(db, select(func.count(AICall.id)).where(mine, use, today, AICall.ok.is_(False))),
            "backups": _count(db, select(func.count(AICall.id)).where(mine, use, today, AICall.ok.is_(True), AICall.backup.is_(True))),
        },
        **extra,
    }


def _rule_admin(settings: Settings, oldest: int | None, user: User) -> bool:
    """is_admin without asking the database again for the oldest account."""
    if settings.admin_emails:
        return user.email.lower() in settings.admin_emails
    return user.id == oldest


def _other(request: Request, db: Session, admin: User, user_id: int) -> User:
    """The account an admin acts on: never their own, never another admin."""
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "Account not found.")
    if user.id == admin.id:
        raise HTTPException(409, "This is your own account. Change it on the Settings page.")
    if is_admin(db, request.app.state.settings, user):
        raise HTTPException(409, "Admins cannot be blocked or deleted here.")
    return user


def _stop_work(db: Session, user_id: int) -> None:
    for job_id in db.scalars(select(Job.id).where(Job.user_id == user_id, Job.status == "working")).all():
        jobs.stop(job_id)


# ------------------------------------------------------------------ routes


@router.get("/overview")
def overview(
    request: Request,
    tz_offset: int = Query(default=0, ge=-840, le=840, description="Minutes ahead of UTC, e.g. 300 for Pakistan"),
    admin: User = Depends(admin_user),
    db: Session = Depends(get_db),
):
    """Totals, and how each AI is doing: its state, today's requests, and the last seven days."""
    _flush(request)
    settings, ai = request.app.state.settings, request.app.state.ai
    now = utcnow()
    week = now - WEEK
    shift = timedelta(minutes=tz_offset)
    today = (now + shift).date()
    first_day = today - timedelta(days=6)
    since = datetime.combine(first_day, clock.min) - shift  # when the first of the seven days began, in UTC
    day_start = datetime.combine(today, clock.min) - shift

    totals = {
        "users": _count(db, select(func.count(User.id))),
        "users_new": _count(db, select(func.count(User.id)).where(User.created_at >= week)),
        "users_active": _count(db, select(func.count(User.id)).where(User.last_seen_at >= week)),
        "users_blocked": _count(db, select(func.count(User.id)).where(User.blocked_at.is_not(None))),
        "courses": _count(db, select(func.count(Course.id))),
        "lessons": _count(db, select(func.count(Lesson.id))),
        "lessons_new": _count(db, select(func.count(Lesson.id)).where(Lesson.created_at >= week)),
        "flashcards": _count(db, select(func.count(Flashcard.id))),
        "reviews": _count(db, select(func.count(ReviewLog.id)).where(ReviewLog.reviewed_at >= week)),
        "quizzes": _count(db, select(func.count(QuizAttempt.id)).where(QuizAttempt.created_at >= week)),
        "jobs_working": _count(db, select(func.count(Job.id)).where(Job.status == "working")),
        "jobs_failed": _count(db, select(func.count(Job.id)).where(Job.status == "failed", Job.created_at >= week)),
    }

    days = [
        {"day": (first_day + timedelta(days=i)).isoformat(), "gemini": 0, "groq": 0, "mock": 0, "failed": 0}
        for i in range(7)
    ]
    asked = select(AICall.at, AICall.provider, AICall.ok).where(AICall.at >= since, AICall.task != "check")
    for at, provider, ok in db.execute(asked).all():
        i = ((at + shift).date() - first_day).days
        if 0 <= i < 7:
            days[i][provider if ok and provider in days[i] else "failed"] += 1

    tasks = [
        {"task": task, "calls": calls, "failed": int(failed or 0), "seconds": round(float(seconds or 0.0), 1)}
        for task, calls, failed, seconds in db.execute(
            select(
                AICall.task,
                func.count(AICall.id),
                func.sum(case((AICall.ok.is_(False), 1), else_=0)),
                func.avg(case((AICall.ok.is_(True), AICall.seconds))),
            )
            .where(AICall.at >= week, AICall.task != "check")
            .group_by(AICall.task)
            .order_by(func.count(AICall.id).desc())
        ).all()
    ]
    return {
        "you": {"id": admin.id, "name": admin.name},
        "admins_by": "list" if settings.admin_emails else "oldest",
        "totals": totals,
        "ai": {
            "mode": ai.mode,
            "first": ai.first,
            "providers": {name: _provider(db, ai, name, day_start) for name in PROVIDERS},
            "days": days,
            "tasks": tasks,
        },
    }


@router.get("/users")
def users(
    request: Request,
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=200, ge=1, le=500),
    admin: User = Depends(admin_user),
    db: Session = Depends(get_db),
):
    """Every account, newest first: courses, lessons, and AI requests in the last 7 days and in all."""
    _flush(request)
    settings = request.app.state.settings
    stmt = select(User)
    if q.strip():
        like = f"%{q.strip().lower()}%"
        stmt = stmt.where(or_(func.lower(User.name).like(like), func.lower(User.email).like(like)))
    total = _count(db, select(func.count()).select_from(stmt.subquery()))
    people = db.scalars(stmt.order_by(User.id.desc()).limit(limit)).all()
    ids = [u.id for u in people]
    week = utcnow() - WEEK

    def per_user(column, *where) -> dict[int, int]:  # noqa: ANN001
        if not ids:
            return {}
        rows = db.execute(select(column, func.count()).where(column.in_(ids), *where).group_by(column)).all()
        return {int(k): int(v) for k, v in rows}

    courses = per_user(Course.user_id)
    lessons = per_user(Lesson.user_id)
    ai_week = per_user(AICall.user_id, AICall.at >= week, AICall.task != "check")
    ai_all = per_user(AICall.user_id, AICall.task != "check")
    oldest = db.scalar(select(func.min(User.id)))
    return {
        "total": total,
        "users": [
            {
                "id": u.id,
                "name": u.name,
                "email": u.email,
                "created_at": iso(u.created_at),
                "last_seen_at": iso(u.last_seen_at),
                "blocked": u.blocked_at is not None,
                "blocked_at": iso(u.blocked_at),
                "is_admin": _rule_admin(settings, oldest, u),
                "is_you": u.id == admin.id,
                "courses": courses.get(u.id, 0),
                "lessons": lessons.get(u.id, 0),
                "ai_week": ai_week.get(u.id, 0),
                "ai_all": ai_all.get(u.id, 0),
            }
            for u in people
        ],
    }


# These change the account and stop its background work. They run on the server's event loop
# (async def), because stopping a job has to happen there.


@router.post("/users/{user_id}/block")
async def block(user_id: int, request: Request, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    """The account can no longer log in, and every device it is logged in on is logged out."""
    user = _other(request, db, admin, user_id)
    if user.blocked_at is None:
        user.blocked_at = utcnow()
        user.token_version += 1
        db.commit()
        _stop_work(db, user.id)
    return {"id": user.id, "blocked": True}


@router.post("/users/{user_id}/unblock")
async def unblock(user_id: int, request: Request, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    user = _other(request, db, admin, user_id)
    user.blocked_at = None
    db.commit()
    return {"id": user.id, "blocked": False}


@router.delete("/users/{user_id}")
async def delete_user(user_id: int, request: Request, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    """The account and everything in it: courses, lessons, cards, quizzes, chats. Its AI request rows
    stay, without a name, so the totals stay right."""
    user = _other(request, db, admin, user_id)
    _stop_work(db, user.id)
    db.delete(user)
    db.commit()
    return {"id": user_id, "deleted": True}


@router.get("/ai-calls")
def ai_calls(
    request: Request,
    limit: int = Query(default=40, ge=1, le=200),
    failed: bool = False,
    admin: User = Depends(admin_user),
    db: Session = Depends(get_db),
):
    """The latest AI requests: who asked, for what, which model, how long, and any error."""
    _flush(request)
    stmt = select(AICall, User.name).join(User, User.id == AICall.user_id, isouter=True)
    if failed:
        stmt = stmt.where(AICall.ok.is_(False))
    rows = db.execute(stmt.order_by(AICall.at.desc(), AICall.id.desc()).limit(limit)).all()
    return {
        "calls": [
            {**_call_out(c), "user": {"id": c.user_id, "name": name} if c.user_id is not None else None}
            for c, name in rows
        ]
    }


@router.post("/ai-check")
async def ai_check(request: Request, admin: User = Depends(admin_user)):
    """Ask each AI one tiny question now: did it answer, and how fast."""
    return {"results": await request.app.state.ai.check()}


class FirstIn(BaseModel):
    first: Literal["gemini", "groq"]


@router.put("/ai-first")
def ai_first(body: FirstIn, request: Request, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    """Which AI is asked first. The other one answers when it is busy. Kept across restarts."""
    ai: AI = request.app.state.ai
    ready = ai.gemini_ready if body.first == "gemini" else ai.groq.ready
    if not ready and not ai.is_mock:
        key = "GEMINI_API_KEY" if body.first == "gemini" else "GROQ_API_KEY"
        raise HTTPException(409, f"Add {key} to backend/.env and restart the server first.")
    ai.first = body.first
    db.merge(AppSetting(key="ai_first", value=body.first))
    db.commit()
    return {"first": ai.first}
