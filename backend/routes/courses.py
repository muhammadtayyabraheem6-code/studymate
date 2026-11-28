"""Courses and their semester outlines (units > topics)."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

import generate
import jobs
from ai import AI
from auth import current_user
from db import get_db
from deps import get_ai, owned_course
from models import Course, Job, Lesson, Topic, Unit, User, utcnow
from serializers import course_brief, iso
from stats import course_stats, lessons_by_topic, topic_status

router = APIRouter(prefix="/api/courses", tags=["courses"])

PALETTE = ("blue", "emerald", "amber", "coral", "violet", "cyan")
Color = Literal["blue", "emerald", "amber", "coral", "violet", "cyan"]
EMPTY_STATS = {"topics_total": 0, "topics_covered": 0, "topics_done": 0, "lessons": 0, "cards_due": 0}


# ------------------------------------------------------------------ bodies


class CourseIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    code: str | None = Field(default=None, max_length=24)
    # Pasted syllabus text. When given, the outline follows it instead of being invented.
    syllabus: str | None = Field(default=None, max_length=100_000)
    # With no syllabus: True builds an outline from the course name, False starts empty.
    generate: bool = True
    # True: save the course at once and build its outline in the background (see "outline_job").
    background: bool = False


class CoursePatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    code: str | None = Field(default=None, max_length=24)
    color: Color | None = None


class RegenerateIn(BaseModel):
    syllabus: str | None = Field(default=None, max_length=100_000)
    background: bool = False


class TopicEdit(BaseModel):
    id: int | None = None
    title: str = Field(min_length=1, max_length=200)


class UnitEdit(BaseModel):
    id: int | None = None
    title: str = Field(min_length=1, max_length=160)
    topics: list[TopicEdit] = Field(default_factory=list, max_length=40)


class OutlineIn(BaseModel):
    units: list[UnitEdit] = Field(max_length=20)


class ReorderIn(BaseModel):
    ids: list[int] = Field(max_length=200)


# ------------------------------------------------------------------ helpers


def course_summary(c: Course, stats: dict | None) -> dict:
    return {
        **course_brief(c),
        "position": c.position,
        "outline_source": c.outline_source,
        "created_at": iso(c.created_at),
        **(stats or EMPTY_STATS),
    }


def course_detail(db: Session, user: User, course: Course) -> dict:
    now = utcnow()
    by_topic = lessons_by_topic(db, user.id)
    units = []
    for u in course.units:
        topics = []
        for t in u.topics:
            lessons = by_topic.get(t.id, [])
            topics.append(
                {
                    "id": t.id,
                    "title": t.title,
                    "position": t.position,
                    "status": topic_status(lessons),
                    "lessons": [{"id": l.id, "title": l.title, "steps_done": l.steps_done} for l in lessons],
                }
            )
        units.append({"id": u.id, "title": u.title, "position": u.position, "topics": topics})
    unfiled = db.scalars(
        select(Lesson)
        .where(Lesson.course_id == course.id, Lesson.topic_id.is_(None))
        .order_by(Lesson.created_at.desc())
    )
    # The newest outline job, while it works or until the student dismisses its result.
    job = db.scalar(
        select(Job)
        .where(Job.course_id == course.id, Job.kind == "outline", Job.user_id == user.id)
        .order_by(Job.id.desc())
        .limit(1)
    )
    return {
        **course_summary(course, course_stats(db, user.id, now).get(course.id)),
        "units": units,
        "unsorted_lessons": [{"id": l.id, "title": l.title, "steps_done": l.steps_done} for l in unfiled],
        "outline_job": jobs.job_out(job, now) if job and (job.status == "working" or not job.seen) else None,
    }


def _build_units(course: Course, units: list[dict]) -> list[Unit]:
    built = []
    for i, u in enumerate(units):
        unit = Unit(course_id=course.id, title=u["title"], position=i)
        unit.topics = [Topic(course_id=course.id, title=t, position=j) for j, t in enumerate(u["topics"])]
        built.append(unit)
    return built


def replace_outline(db: Session, course: Course, units: list[dict], source: str) -> None:
    """Swap in a new outline. Lessons stay linked when a topic with the same title survives."""
    old_titles = {t.id: t.title.strip().lower() for t in course.ordered_topics()}
    linked = db.scalars(select(Lesson).where(Lesson.course_id == course.id, Lesson.topic_id.is_not(None))).all()
    remembered = {l.id: old_titles.get(l.topic_id, "") for l in linked}
    for lesson in linked:
        lesson.topic_id = None
    db.flush()

    course.units = _build_units(course, units)
    course.outline_source = source
    db.flush()

    by_title = {t.title.strip().lower(): t.id for t in course.ordered_topics()}
    for lesson in linked:
        lesson.topic_id = by_title.get(remembered[lesson.id])


async def _make_outline(ai: AI, name: str, code: str | None, syllabus: str | None) -> tuple[list[dict], str]:
    if syllabus and syllabus.strip():
        return await generate.outline_from_syllabus(ai, name, syllabus.strip()), "syllabus"
    return await generate.outline_from_name(ai, name, code), "ai"


def _start_outline_job(request: Request, db: Session, user: User, course: Course, syllabus: str | None, ai: AI) -> Job:
    """Builds the course's outline in the background; the course page shows the job meanwhile."""
    course_id, name, code = course.id, course.name, course.code
    job = jobs.create(db, user, "outline", name, source="syllabus" if (syllabus or "").strip() else "ai", course_id=course_id)

    async def work(d: Session, u: User):
        units, source = await _make_outline(ai, name, code, syllabus)
        target = d.get(Course, course_id)
        if target is None or target.user_id != u.id:
            raise HTTPException(404, "The course was deleted before its outline was ready.")
        replace_outline(d, target, units, source)
        d.commit()
        return None, None

    jobs.start(request.app, job, work)
    return job


# ------------------------------------------------------------------ routes


@router.get("")
def list_courses(user: User = Depends(current_user), db: Session = Depends(get_db)):
    courses = db.scalars(
        select(Course).where(Course.user_id == user.id).order_by(Course.position, Course.id)
    ).all()
    stats = course_stats(db, user.id, utcnow())
    return {"courses": [course_summary(c, stats.get(c.id)) for c in courses]}


@router.post("", status_code=201)
async def create_course(
    body: CourseIn,
    request: Request,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    ai: AI = Depends(get_ai),
):
    name = " ".join(body.name.split())
    code = " ".join((body.code or "").split()) or None
    if not name:
        raise HTTPException(422, "Give the course a name.")

    units, source = [], "empty"
    wants_outline = bool((body.syllabus and body.syllabus.strip()) or body.generate)
    if wants_outline and not body.background:
        units, source = await _make_outline(ai, name, code, body.syllabus)

    count = db.scalar(select(func.count()).where(Course.user_id == user.id)) or 0
    last = db.scalar(select(func.max(Course.position)).where(Course.user_id == user.id))
    course = Course(
        user_id=user.id,
        name=name,
        code=code,
        color=PALETTE[count % len(PALETTE)],
        position=(last + 1) if last is not None else 0,
        outline_source=source,
    )
    db.add(course)
    db.flush()
    course.units = _build_units(course, units)
    db.commit()
    if wants_outline and body.background:
        _start_outline_job(request, db, user, course, body.syllabus, ai)
    return {"course": course_detail(db, user, course)}


@router.post("/reorder")
def reorder_courses(body: ReorderIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    courses = {c.id: c for c in db.scalars(select(Course).where(Course.user_id == user.id))}
    if sorted(body.ids) != sorted(courses):
        raise HTTPException(422, "Send every course id exactly once.")
    for i, cid in enumerate(body.ids):
        courses[cid].position = i
    db.commit()
    return list_courses(user, db)


@router.get("/{course_id}")
def get_course(course_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return {"course": course_detail(db, user, owned_course(db, user, course_id))}


@router.patch("/{course_id}")
def update_course(
    course_id: int, body: CoursePatch, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    course = owned_course(db, user, course_id)
    data = body.model_dump(exclude_unset=True)
    if "name" in data:
        name = " ".join((data["name"] or "").split())
        if not name:
            raise HTTPException(422, "Give the course a name.")
        course.name = name
    if "code" in data:
        course.code = " ".join((data["code"] or "").split()) or None
    if data.get("color"):
        course.color = data["color"]
    db.commit()
    return {"course": course_detail(db, user, course)}


@router.delete("/{course_id}")
def delete_course(
    course_id: int,
    delete_lessons: bool = False,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    course = owned_course(db, user, course_id)
    lessons = db.scalars(select(Lesson).where(Lesson.course_id == course.id)).all()
    for lesson in lessons:
        if delete_lessons:
            db.delete(lesson)
        else:  # keep the work, it moves to the library as unfiled
            lesson.course_id, lesson.topic_id, lesson.filed_by = None, None, None
    db.flush()
    db.delete(course)
    db.commit()
    return {"deleted": True, "lessons_deleted": len(lessons) if delete_lessons else 0,
            "lessons_kept": 0 if delete_lessons else len(lessons)}


@router.post("/{course_id}/outline")
async def regenerate_outline(
    course_id: int,
    body: RegenerateIn,
    request: Request,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    ai: AI = Depends(get_ai),
):
    course = owned_course(db, user, course_id)
    if body.background:
        job = _start_outline_job(request, db, user, course, body.syllabus, ai)
        return JSONResponse(status_code=202, content={"job": jobs.job_out(job)})
    units, source = await _make_outline(ai, course.name, course.code, body.syllabus)
    replace_outline(db, course, units, source)
    db.commit()
    return {"course": course_detail(db, user, course)}


@router.put("/{course_id}/outline")
def edit_outline(
    course_id: int, body: OutlineIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    course = owned_course(db, user, course_id)
    if sum(len(u.topics) for u in body.units) > 150:
        raise HTTPException(422, "An outline can have at most 150 topics.")
    sent = [t.id for u in body.units for t in u.topics if t.id is not None]
    if len(sent) != len(set(sent)):
        raise HTTPException(422, "A topic appears twice in the outline.")

    units_by_id = {u.id: u for u in course.units}
    topics_by_id = {t.id: t for t in course.ordered_topics()}
    removed = set(topics_by_id) - set(sent)
    if removed:
        for lesson in db.scalars(select(Lesson).where(Lesson.topic_id.in_(removed))):
            lesson.topic_id = None
        db.flush()

    new_units = []
    for i, ue in enumerate(body.units):
        unit = units_by_id.get(ue.id) if ue.id is not None else None
        if unit is None:
            unit = Unit(course_id=course.id)
        unit.title, unit.position = " ".join(ue.title.split()), i
        topics = []
        for j, te in enumerate(ue.topics):
            topic = topics_by_id.get(te.id) if te.id is not None else None
            if topic is None:
                topic = Topic(course_id=course.id)
            topic.title, topic.position = " ".join(te.title.split()), j
            topics.append(topic)
        unit.topics = topics
        new_units.append(unit)
    course.units = new_units
    course.outline_source = "manual" if new_units else "empty"
    db.commit()
    db.expire(course)
    return {"course": course_detail(db, user, course)}
