"""The tutor's answer as it is written (POST /api/chat/stream), the streaming Gemini call behind it,
and the cache headers that keep the website's pages fresh."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from google.genai import errors, types

import ai as ai_module
from ai import AI, AIError
from config import Settings
from conftest import TCP_TEXT, make_lesson, signup
from factory import create_app


def lines(response) -> list[dict]:  # noqa: ANN001
    return [json.loads(line) for line in response.text.splitlines() if line.strip()]


# ------------------------------------------------------------------ the endpoint (mock AI)


def test_stream_sends_the_answer_in_pieces_and_saves_it(client, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    r = client.post("/api/chat/stream", headers=auth, json={"message": "SYN kya hai?", "lesson_id": lesson["id"]})
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("application/x-ndjson")
    events = lines(r)
    assert events[0] == {"type": "start", "scope": "lesson"}
    deltas = [e["text"] for e in events if e["type"] == "delta"]
    assert len(deltas) > 3  # it really came in pieces
    done = events[-1]
    assert done["type"] == "done" and done["scope"] == "lesson"
    assert "".join(deltas).strip() == done["reply"]["content"]
    assert done["question"]["content"] == "SYN kya hai?"
    assert done["sources"] == [{"lesson_id": lesson["id"], "title": lesson["title"]}]

    history = client.get(f"/api/chat/history?lesson_id={lesson['id']}", headers=auth).json()["messages"]
    assert [m["role"] for m in history] == ["user", "model"]
    assert history[1]["content"] == done["reply"]["content"]


def test_stream_general_question_and_the_next_one_sees_the_history(client, auth):
    first = lines(client.post("/api/chat/stream", headers=auth, json={"message": "Plan my mid-terms"}))
    assert first[-1]["type"] == "done" and first[-1]["scope"] == "general"
    client.post("/api/chat/stream", headers=auth, json={"message": "And for finals?"})
    history = client.get("/api/chat/history", headers=auth).json()["messages"]
    assert [m["content"] for m in history if m["role"] == "user"] == ["Plan my mid-terms", "And for finals?"]


def test_stream_checks_the_question_before_answering(client, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    assert client.post("/api/chat/stream", headers=auth, json={"message": "   "}).status_code == 422
    other = signup(client, email="other@example.com")
    r = client.post("/api/chat/stream", headers=other, json={"message": "hi", "lesson_id": lesson["id"]})
    assert r.status_code == 404
    assert client.post("/api/chat/stream", json={"message": "hi"}).status_code == 401


def test_stream_reports_gemini_errors_as_a_line(client, auth, app, monkeypatch):
    async def broken(*_a, **_k):  # noqa: ANN002, ANN003
        raise AIError("Gemini is busy right now. Please try again in a minute.", 503)
        yield ""  # pragma: no cover - makes this an async generator

    monkeypatch.setattr(app.state.ai, "stream_text", broken)
    events = lines(client.post("/api/chat/stream", headers=auth, json={"message": "hello"}))
    assert events[-1] == {"type": "error", "detail": "Gemini is busy right now. Please try again in a minute."}
    assert client.get("/api/chat/history", headers=auth).json()["messages"] == []


# ------------------------------------------------------------------ the streaming call (fake Gemini)


def piece(text: str, thought: bool = False):  # noqa: ANN201
    part = SimpleNamespace(text=text, thought=thought)
    return SimpleNamespace(
        candidates=[SimpleNamespace(content=SimpleNamespace(parts=[part]), finish_reason=SimpleNamespace(name="STOP"))],
        prompt_feedback=None,
        text=None if thought else text,
    )


def api_error(code: int, message: str = "boom") -> errors.APIError:
    cls = errors.ServerError if code >= 500 else errors.ClientError
    return cls(code, {"error": {"code": code, "message": message, "status": "ERR"}})


STALL = object()


class FakeStreamClient:
    """Each call takes the next item: an exception, STALL (never answers), or a list of pieces."""

    def __init__(self, script: list):
        self.script = list(script)
        self.calls: list[tuple[str, types.GenerateContentConfig]] = []
        self.aio = SimpleNamespace(models=self)

    async def generate_content_stream(self, *, model, contents, config):  # noqa: ANN001
        self.calls.append((model, config))
        item = self.script.pop(0)

        async def gen():  # noqa: ANN202
            if isinstance(item, BaseException):
                raise item
            if item is STALL:
                await asyncio.sleep(30)
            for p in item:
                yield p

        return gen()


def make(script: list) -> tuple[AI, FakeStreamClient]:
    client = FakeStreamClient(script)

    async def no_sleep(_s: float) -> None:
        return None

    settings = Settings(gemini_model="model-a", gemini_fallbacks=["model-b"])
    return AI(settings, client=client, sleep=no_sleep), client


def collect(ai: AI) -> str:
    async def go() -> str:
        return "".join([p async for p in ai.stream_text("tutor", "sys", ["hi"])])

    return asyncio.run(go())


def test_stream_skips_thoughts_and_keeps_spaces():
    ai, client = make([[piece("planning…", thought=True), piece("Hello "), piece("there, "), piece("student.")]])
    assert collect(ai) == "Hello there, student."
    assert client.calls[0][1].thinking_config.thinking_level == types.ThinkingLevel.MINIMAL


def test_stream_steps_the_thinking_level_up_when_refused():
    ai, client = make([api_error(400, "Thinking level MINIMAL is not supported for this model."), [piece("ok")]])
    assert collect(ai) == "ok"
    levels = [c.thinking_config.thinking_level for _, c in client.calls]
    assert levels == [types.ThinkingLevel.MINIMAL, types.ThinkingLevel.LOW]


def test_stream_retries_a_busy_model_then_falls_back():
    ai, client = make([api_error(503), api_error(503), api_error(503), [piece("from b")]])
    assert collect(ai) == "from b"
    assert [m for m, _ in client.calls] == ["model-a"] * 3 + ["model-b"]


def test_a_stuck_model_is_left_for_the_next_one(monkeypatch):
    monkeypatch.setattr(ai_module, "STREAM_FIRST_TEXT_S", 0.05)
    ai, client = make([STALL, [piece("quick answer")]])
    assert collect(ai) == "quick answer"
    assert [m for m, _ in client.calls] == ["model-a", "model-b"]


def test_stream_with_nothing_said_is_an_error():
    ai, _ = make([[piece("hmm", thought=True)]])
    with pytest.raises(AIError):
        collect(ai)


# ------------------------------------------------------------------ fresh pages


def test_pages_are_checked_every_time_and_libraries_are_kept(tmp_path):
    site = tmp_path / "frontend"
    (site / "app").mkdir(parents=True)
    (site / "vendor").mkdir()
    (site / "app" / "courses.html").write_text("<!doctype html><title>Courses</title>")
    (site / "app" / "app.out.css").write_text("body{}")
    (site / "vendor" / "lib.js").write_text("export {}")
    settings = Settings(
        ai_mode="mock",
        database_url=f"sqlite:///{(tmp_path / 'site.db').as_posix()}",
        jwt_secret="test-secret-" + "x" * 40,
        frontend_dir=site,
    )
    with TestClient(create_app(settings)) as c:
        assert c.get("/app/courses.html").headers["cache-control"] == "no-cache"
        assert c.get("/app/app.out.css").headers["cache-control"] == "no-cache"
        assert c.get("/vendor/lib.js").headers["cache-control"] == "public, max-age=604800"
        etag = c.get("/app/courses.html").headers["etag"]
        again = c.get("/app/courses.html", headers={"If-None-Match": etag})
        assert again.status_code == 304 and again.headers["cache-control"] == "no-cache"
