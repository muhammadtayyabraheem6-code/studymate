"""Background work the student started: lessons and outlines being made (see jobs.py)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

import jobs
from auth import current_user
from db import get_db
from models import Job, User, utcnow

router = APIRouter(prefix="/api/jobs", tags=["jobs"])


def owned_job(db: Session, user: User, job_id: int) -> Job:
    job = db.get(Job, job_id)
    if job is None or job.user_id != user.id:
        raise HTTPException(404, "This job was not found.")
    return job


@router.get("")
def list_jobs(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Work still going on, and finished work the student has not dismissed yet."""
    now = utcnow()
    return {"jobs": [jobs.job_out(j, now) for j in jobs.visible(db, user.id)]}


@router.get("/{job_id}")
def get_job(job_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return {"job": jobs.job_out(owned_job(db, user, job_id))}


@router.delete("/{job_id}")
def dismiss_job(job_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Stops work that is still going on; hides a finished job from the lists."""
    job = owned_job(db, user, job_id)
    if job.status == "working" and jobs.stop(job.id):
        return {"ok": True, "stopped": True}
    if job.status == "working":  # nothing is running it any more
        job.status, job.error, job.finished_at = "failed", "Stopped.", utcnow()
    job.seen = True
    db.commit()
    return {"ok": True, "stopped": False}
