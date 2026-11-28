"""Tutor chat about one lesson, a whole course (all its lessons), or anything.

POST /api/chat answers when the whole reply is ready. POST /api/chat/stream sends the reply as it is
written, one JSON object per line, so the page shows the first words within seconds.
"""

from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass, field

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

import generate
import usage
import prompts as P
from ai import AI, AIError
from auth import current_user
from db import get_db
from deps import get_ai, owned_course, owned_lesson
from models import ChatMessage, Course, Lesson, User, utcnow
from serializers import message_out

router = APIRouter(prefix="/api/chat", tags=["chat"])
log = logging.getLogger("studymate.chat")

LESSON_BUDGET = 120_000  # characters of material sent with each question
COURSE_BUDGET = 240_000
HISTORY_TURNS = 12


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=8000)
    lesson_id: int | None = None
    course_id: int | None = None


def _scope(stmt, user: User, lesson_id: int | None, course_id: int | None):  # noqa: ANN001, ANN202
    stmt = stmt.where(ChatMessage.user_id == user.id)
    if lesson_id is not None:
        return stmt.where(ChatMessage.lesson_id == lesson_id)
    if course_id is not None:
        return stmt.where(ChatMessage.course_id == course_id, ChatMessage.lesson_id.is_(None))
    return stmt.where(ChatMessage.course_id.is_(None), ChatMessage.lesson_id.is_(None))


def _check(db: Session, user: User, lesson_id: int | None, course_id: int | None) -> None:
    if lesson_id is not None and course_id is not None:
        raise HTTPException(422, "Ask about one lesson or one course, not both.")
    if lesson_id is not None:
        owned_lesson(db, user, lesson_id)
    if course_id is not None:
        owned_course(db, user, course_id)


def _attr(value: str) -> str:
    return value.replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;")


def lesson_material(lesson: Lesson) -> str:
    material = lesson.notes_md
    room = LESSON_BUDGET - len(material)
    if lesson.source_text and room > 2000:
        material += f"\n\n<source>\n{lesson.source_text[:room]}\n</source>"
    return material[:LESSON_BUDGET]


def course_material(course: Course, lessons: list[Lesson]) -> tuple[str, list[dict]]:
    """Every lesson's notes, plus as much of each original source as the budget allows."""
    order = {t.id: i for i, t in enumerate(course.ordered_topics())}
    lessons = sorted(lessons, key=lambda l: (order.get(l.topic_id, 10**6), l.created_at))
    notes_size = sum(len(l.notes_md) for l in lessons)
    source_share = max(0, COURSE_BUDGET - notes_size) // max(1, len(lessons))

    blocks, used, size = [], [], 0
    for l in lessons:
        block = f'<lesson title="{_attr(l.title)}">\n{l.notes_md}'
        if source_share > 1500 and l.source_text:
            block += f"\n<source>\n{l.source_text[:source_share]}\n</source>"
        block += "\n</lesson>"
        if blocks and size + len(block) > COURSE_BUDGET:
            break
        blocks.append(block[:COURSE_BUDGET])
        used.append({"lesson_id": l.id, "title": l.title})
        size += len(block)
    return "\n\n".join(blocks), used


@dataclass
class Turn:
    """Everything one question needs before Gemini is asked."""

    message: str
    system: str
    history: list[dict]
    scope: str
    sources: list[dict] = field(default_factory=list)
    notice: str | None = None


def prepare(db: Session, user: User, body: ChatIn) -> Turn:
    _check(db, user, body.lesson_id, body.course_id)
    message = body.message.strip()
    if not message:
        raise HTTPException(422, "Type a question first.")
    sources: list[dict] = []
    notice = None
    if body.lesson_id is not None:
        lesson = owned_lesson(db, user, body.lesson_id)
        system = P.TUTOR_LESSON.format(title=_attr(lesson.title), material=lesson_material(lesson))
        sources = [{"lesson_id": lesson.id, "title": lesson.title}]
        scope = "lesson"
    elif body.course_id is not None:
        course = owned_course(db, user, body.course_id)
        lessons = db.scalars(select(Lesson).where(Lesson.course_id == course.id)).all()
        scope = "course"
        if lessons:
            material, sources = course_material(course, list(lessons))
            system = P.TUTOR_COURSE.format(course=_attr(course.name), material=material)
            if len(sources) < len(lessons):
                notice = f"This course is large, so the answer uses {len(sources)} of its {len(lessons)} lessons."
        else:
            system = P.TUTOR_GENERAL.format(
                course_hint=f' The student takes the course "{course.name}", which has no lessons yet.'
            )
            notice = "This course has no lessons yet, so the answer comes from general knowledge."
    else:
        system = P.TUTOR_GENERAL.format(course_hint="")
        scope = "general"

    recent = db.scalars(
        _scope(select(ChatMessage), user, body.lesson_id, body.course_id)
        .order_by(ChatMessage.id.desc())
        .limit(HISTORY_TURNS)
    ).all()
    history = [{"role": m.role, "content": m.content} for m in reversed(recent)]
    return Turn(message, system, history, scope, sources, notice)


def save(db: Session, user_id: int, body: ChatIn, turn: Turn, reply: str) -> dict:
    now = utcnow()
    question = ChatMessage(
        user_id=user_id, course_id=body.course_id, lesson_id=body.lesson_id, role="user", content=turn.message,
        created_at=now,
    )
    answer = ChatMessage(
        user_id=user_id, course_id=body.course_id, lesson_id=body.lesson_id, role="model", content=reply,
        sources_json=json.dumps(turn.sources, ensure_ascii=False) if turn.sources else None, created_at=now,
    )
    db.add_all([question, answer])
    db.commit()
    return {
        "scope": turn.scope,
        "question": message_out(question),
        "reply": message_out(answer),
        "sources": turn.sources,
        "notice": turn.notice,
    }


@router.post("")
async def chat(
    body: ChatIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    ai: AI = Depends(get_ai),
):
    turn = prepare(db, user, body)
    reply = await generate.tutor(ai, turn.system, turn.history, turn.message)
    return save(db, user.id, body, turn, reply)


_writing: set[asyncio.Task] = set()  # answers still being written; kept so they are not garbage-collected


@router.post("/stream")
async def chat_stream(
    body: ChatIn,
    request: Request,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    ai: AI = Depends(get_ai),
):
    """The reply as it is written: {"type": "delta", "text"} lines, then {"type": "done", ...}
    (the saved question and reply, as POST /api/chat returns them) or {"type": "error", "detail"}.
    The answer is written to the end and saved even if the page is closed in the middle."""
    turn = prepare(db, user, body)
    user_id = user.id
    make_session = request.app.state.Session
    queue: asyncio.Queue = asyncio.Queue()

    async def write() -> None:
        usage.for_user(user_id)
        parts: list[str] = []
        try:
            async for piece in generate.tutor_stream(ai, turn.system, turn.history, turn.message):
                parts.append(piece)
                queue.put_nowait({"type": "delta", "text": piece})
            reply = "".join(parts).strip()
            if not reply:
                raise AIError("Gemini sent an empty answer. Please ask again.")
            with make_session() as s:
                queue.put_nowait({"type": "done", **save(s, user_id, body, turn, reply)})
        except AIError as exc:
            queue.put_nowait({"type": "error", "detail": exc.message})
        except Exception:  # noqa: BLE001
            log.exception("chat answer failed")
            queue.put_nowait({"type": "error", "detail": "Something went wrong on the server. Please try again."})
        finally:
            queue.put_nowait(None)

    task = asyncio.get_running_loop().create_task(write())
    _writing.add(task)
    task.add_done_callback(_writing.discard)

    async def lines():
        yield json.dumps({"type": "start", "scope": turn.scope}) + "\n"
        while (item := await queue.get()) is not None:
            yield json.dumps(item, ensure_ascii=False) + "\n"

    return StreamingResponse(
        lines(), media_type="application/x-ndjson", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
    )


@router.get("/history")
def chat_history(
    lesson_id: int | None = None,
    course_id: int | None = None,
    limit: int = Query(default=60, ge=1, le=200),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    _check(db, user, lesson_id, course_id)
    rows = db.scalars(
        _scope(select(ChatMessage), user, lesson_id, course_id).order_by(ChatMessage.id.desc()).limit(limit)
    ).all()
    return {"messages": [message_out(m) for m in reversed(rows)]}


@router.delete("/history")
def clear_history(
    lesson_id: int | None = None,
    course_id: int | None = None,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    _check(db, user, lesson_id, course_id)
    result = db.execute(_scope(delete(ChatMessage), user, lesson_id, course_id))
    db.commit()
    return {"deleted": result.rowcount}
