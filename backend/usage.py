"""Who asked the AI for what: one row per request, for the admin page.

The AI layer hands every answer and every failure to the Recorder. Rows wait in memory and are
written every few seconds (and before the admin page reads them), so a busy database never holds
up an answer. The request context tells the Recorder which student asked.
"""

from __future__ import annotations

import asyncio
import logging
import threading
from collections import deque
from contextvars import ContextVar

from sqlalchemy import select

from models import AICall, User, utcnow

log = logging.getLogger("studymate.usage")

# One small dict per request (or per piece of background work): {"user_id": ...}. It is shared by
# reference, so the login check, which runs in a worker thread, can fill it in for the whole request.
_request: ContextVar[dict | None] = ContextVar("studymate_request", default=None)


class RequestContext:
    """ASGI middleware: gives every HTTP request its own context dict."""

    def __init__(self, app):  # noqa: ANN001
        self.app = app

    async def __call__(self, scope, receive, send):  # noqa: ANN001
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        token = _request.set({})
        try:
            await self.app(scope, receive, send)
        finally:
            _request.reset(token)


def set_user(user_id: int) -> None:
    """Called by the login check: AI requests made for this request belong to this student."""
    info = _request.get()
    if info is not None:
        info["user_id"] = user_id


def for_user(user_id: int | None) -> None:
    """Background work (a lesson being made, a chat answer being written) belongs to this student."""
    _request.set({"user_id": user_id})


def current_user_id() -> int | None:
    info = _request.get()
    return info.get("user_id") if info else None


class Recorder:
    def __init__(self, make_session):  # noqa: ANN001
        self.make_session = make_session
        self.pending: deque[dict] = deque(maxlen=10_000)
        self._lock = threading.Lock()

    def __call__(self, row: dict) -> None:
        row = dict(row)
        row.setdefault("user_id", current_user_id())
        row.setdefault("at", utcnow())
        self.pending.append(row)

    def flush(self) -> int:
        """Write the waiting rows. Returns how many were written."""
        with self._lock:
            rows: list[dict] = []
            while self.pending:
                rows.append(self.pending.popleft())
            if not rows:
                return 0
            try:
                with self.make_session() as db:
                    ids = {r["user_id"] for r in rows if r.get("user_id") is not None}
                    alive = set(db.scalars(select(User.id).where(User.id.in_(ids)))) if ids else set()
                    for r in rows:
                        if r.get("user_id") not in alive:
                            r["user_id"] = None  # the account was deleted in the meantime
                    db.add_all([AICall(**r) for r in rows])
                    db.commit()
            except Exception:  # noqa: BLE001 - only bookkeeping; try again with the next flush
                log.warning("could not save %d AI request rows; trying again soon", len(rows), exc_info=True)
                self.pending.extendleft(reversed(rows))
                return 0
            return len(rows)

    async def run(self, every: float = 5.0) -> None:
        """Write waiting rows every few seconds until the server stops."""
        while True:
            await asyncio.sleep(every)
            if self.pending:
                await asyncio.to_thread(self.flush)
