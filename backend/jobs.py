"""Slow AI work in the background.

Making a lesson or an outline can take minutes when Gemini is busy. Instead of keeping the request
open that long (browsers give up on very long requests, although the server finishes the work), the
route saves a Job row, starts the work as an asyncio task and answers at once. The page checks the
job every few seconds (GET /api/jobs/{id}); the student can leave the page meanwhile.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta

from fastapi import FastAPI, HTTPException
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

import usage
from ai import AIError
from extract import ExtractError
from models import Job, User, utcnow
from serializers import iso
from youtube import YouTubeError

log = logging.getLogger("studymate.jobs")

# Work receives its own database session and the user, and returns (lesson_id, notice).
Work = Callable[[Session, User], Awaitable[tuple[int | None, str | None]]]

_running: dict[int, asyncio.Task] = {}  # job id -> task; also keeps the tasks from being garbage-collected
RECENT = timedelta(days=1)  # finished jobs stay listed this long unless dismissed


def job_out(job: Job, now: datetime | None = None) -> dict:
    now = now or utcnow()
    end = job.finished_at or now
    return {
        "id": job.id,
        "kind": job.kind,
        "status": job.status,
        "title": job.title,
        "source": job.source,
        "course_id": job.course_id,
        "topic_id": job.topic_id,
        "lesson_id": job.lesson_id,
        "error": job.error,
        "notice": job.notice,
        "seen": job.seen,
        "started_at": iso(job.created_at),
        "finished_at": iso(job.finished_at),
        "seconds": max(0, int((end - job.created_at).total_seconds())),
    }


def create(db: Session, user: User, kind: str, title: str, **fields) -> Job:
    job = Job(user_id=user.id, kind=kind, title=(title or "Untitled")[:200], **fields)
    db.add(job)
    db.commit()
    return job


def visible(db: Session, user_id: int) -> list[Job]:
    """Jobs still working, and finished ones the student has not dismissed yet (newest first)."""
    since = utcnow() - RECENT
    return list(
        db.scalars(
            select(Job)
            .where(
                Job.user_id == user_id,
                or_(Job.status == "working", (Job.seen.is_(False)) & (Job.created_at >= since)),
            )
            .order_by(Job.id.desc())
            .limit(20)
        )
    )


def _message(exc: BaseException) -> str:
    if isinstance(exc, (AIError, ExtractError, YouTubeError)):
        return exc.message
    if isinstance(exc, HTTPException):
        return str(exc.detail)
    return "Something went wrong on the server. Please try again."


def start(app: FastAPI, job: Job, work: Work) -> None:
    """Run work for this job in the background, with its own database session."""
    job_id, user_id, kind = job.id, job.user_id, job.kind

    async def run() -> None:
        usage.for_user(user_id)  # the AI requests this work makes are counted for this student
        began = time.monotonic()
        with app.state.Session() as db:
            row = db.get(Job, job_id)
            try:
                user = db.get(User, user_id)
                if user is None:
                    raise HTTPException(404, "This account no longer exists.")
                lesson_id, notice = await work(db, user)
                row = db.get(Job, job_id)
                if row is not None:
                    row.status, row.lesson_id, row.notice = "done", lesson_id, notice
            except asyncio.CancelledError:
                db.rollback()
                row = db.get(Job, job_id)
                if row is not None:
                    row.status, row.error, row.seen = "failed", "Stopped.", True
                _finish(db, row)
                raise
            except BaseException as exc:  # noqa: BLE001 - every failure must reach the student
                db.rollback()
                if not isinstance(exc, (AIError, ExtractError, YouTubeError, HTTPException)):
                    log.exception("job %s (%s) failed", job_id, kind, exc_info=exc)
                row = db.get(Job, job_id)
                if row is not None:
                    row.status, row.error = "failed", _message(exc)
            _finish(db, row)
            log.info("job %s (%s) %s in %.1f s", job_id, kind, row.status if row else "gone", time.monotonic() - began)

    task = asyncio.get_running_loop().create_task(run(), name=f"job-{job_id}")
    _running[job_id] = task
    task.add_done_callback(lambda _t: _running.pop(job_id, None))


def _finish(db: Session, row: Job | None) -> None:
    if row is not None:
        row.finished_at = utcnow()
        db.commit()


def stop(job_id: int) -> bool:
    task = _running.get(job_id)
    if task is None or task.done():
        return False
    task.cancel()
    return True


def fail_leftovers(db: Session) -> None:
    """Jobs that were working when the server stopped can never finish."""
    db.execute(
        update(Job)
        .where(Job.status == "working")
        .values(status="failed", error="The server stopped before this was finished. Please make it again.", finished_at=utcnow())
    )
    db.commit()
