"""Groq as the backup: it answers when Gemini is busy, long input is cut to fit the free plan,
recordings go to Whisper, and files never go to Groq. Groq is answered here by httpx.MockTransport."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest
from google.genai import errors, types

import generate
import prompts as P
from ai import AI, AIError
from config import Settings
from groq_ai import CUT_NOTE, WHISPER_MODEL, Groq

STUDY_SET = {
    "title": "TCP handshake",
    "notes": "## 🧠 Core idea\nTCP opens a connection with SYN, SYN-ACK and ACK.",
    "flashcards": [{"front": "First flag?", "back": "SYN"}],
    "quiz": [{"question": "Second step?", "options": ["SYN", "SYN-ACK", "ACK", "FIN"], "answer_index": 1, "explanation": "The server answers."}],
}


def api_error(code: int, message: str = "boom") -> errors.APIError:
    cls = errors.ServerError if code >= 500 else errors.ClientError
    return cls(code, {"error": {"code": code, "message": message, "status": "ERR"}})


def reply(text: str):  # noqa: ANN201
    return SimpleNamespace(
        text=text,
        parsed=None,
        candidates=[SimpleNamespace(finish_reason=SimpleNamespace(name="STOP"))],
        prompt_feedback=SimpleNamespace(block_reason=None),
    )


class FakeGemini:
    """Each call takes the next scripted item: an exception or an answer."""

    def __init__(self, script: list):
        self.script = list(script)
        self.calls: list[str] = []
        self.aio = SimpleNamespace(models=self, files=self)

    async def generate_content(self, *, model, contents, config):  # noqa: ANN001
        self.calls.append(model)
        item = self.script.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item

    async def generate_content_stream(self, *, model, contents, config):  # noqa: ANN001
        self.calls.append(model)
        item = self.script.pop(0)
        if isinstance(item, BaseException):
            raise item
        raise AssertionError("no streamed answers scripted")

    async def list(self, *, config=None):  # noqa: ANN001, ANN201
        raise RuntimeError("no model list here")


class FakeGroq:
    """Answers Groq requests from a script of (status, json body or text, headers) and keeps them."""

    def __init__(self, script: list):
        self.script = list(script)
        self.requests: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if not self.script:
            raise AssertionError(f"Groq was not expected to be asked: {request.url}")
        status, body, headers = self.script.pop(0)
        if isinstance(body, (dict, list)):
            return httpx.Response(status, json=body, headers=headers)
        return httpx.Response(status, text=body, headers={"content-type": "text/event-stream", **headers})

    def bodies(self) -> list[dict]:
        return [json.loads(r.content) for r in self.requests if r.url.path.endswith("/chat/completions")]


def chat(content: str, finish: str = "stop") -> dict:
    return {"choices": [{"message": {"role": "assistant", "content": content}, "finish_reason": finish}]}


def err(message: str, code: str = "") -> dict:
    return {"error": {"message": message, "type": "invalid_request_error", **({"code": code} if code else {})}}


def make(gemini_script: list | None, groq_script: list, *, gemini: bool = True, **kw) -> tuple[AI, FakeGemini | None, FakeGroq, list]:
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    fake = FakeGroq(groq_script)
    settings = Settings(
        gemini_api_key="g-key" if gemini else "",
        gemini_model="model-a",
        gemini_fallbacks=["model-b"],
        groq_api_key="test-groq-key",
        groq_model="openai/gpt-oss-120b",
        groq_fallbacks=["openai/gpt-oss-20b"],
        **kw,
    )
    groq = Groq(settings, transport=httpx.MockTransport(fake.handler), sleep=fake_sleep)
    client = FakeGemini(gemini_script) if gemini_script is not None else None
    ai = AI(settings, client=client, sleep=fake_sleep, groq=groq)
    rows: list[dict] = []
    ai.record = rows.append
    return ai, client, fake, rows


def run(coro):  # noqa: ANN001, ANN201
    return asyncio.run(coro)


BUSY = [api_error(503, "high demand")] * 6  # two models, three tries each


# ------------------------------------------------------------------ backup


def test_groq_answers_when_gemini_is_busy():
    ai, gem, groq, rows = make(list(BUSY), [(200, chat(json.dumps(STUDY_SET)), {})])
    out = run(ai.structured("study_set", P.TOPIC_SYSTEM, ["Course: Networks"], P.StudySet))
    assert out.title == "TCP handshake" and ai.last_model == "openai/gpt-oss-120b"
    assert gem.calls == ["model-a"] * 3 + ["model-b"] * 3
    body = groq.bodies()[0]
    assert body["model"] == "openai/gpt-oss-120b" and body["response_format"] == {"type": "json_object"}
    assert body["reasoning_effort"] == "low" and body["include_reasoning"] is False
    assert "JSON Schema" in body["messages"][0]["content"]  # the shape Gemini gets as a schema
    assert body["max_completion_tokens"] <= 8000
    assert groq.requests[0].headers["authorization"] == "Bearer test-groq-key"
    assert [(r["provider"], r["ok"], r["backup"]) for r in rows] == [("gemini", False, False), ("groq", True, True)]


def test_groq_is_asked_first_when_the_admin_chooses_it():
    ai, gem, groq, rows = make([], [(200, chat("TCP uses a three-way handshake."), {})])
    ai.first = "groq"
    assert run(ai.text("tutor", "sys", ["hi"])) == "TCP uses a three-way handshake."
    assert gem.calls == [] and rows[0]["provider"] == "groq" and rows[0]["backup"] is False


def test_gemini_answers_when_groq_is_used_up():
    minute = (429, err("Rate limit reached for model on tokens per minute (TPM): Limit 8000, Used 7990"), {"retry-after": "45"})
    ai, gem, groq, rows = make([reply("From Gemini")], [minute, minute])
    ai.first = "groq"
    assert run(ai.text("tutor", "sys", ["hi"])) == "From Gemini"
    # 45 s is longer than a quick request waits, so the second Groq model is asked, then Gemini
    assert [b["model"] for b in groq.bodies()] == ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]
    assert rows[-1]["provider"] == "gemini" and rows[-1]["backup"] is True


def test_a_short_rate_limit_is_waited_out():
    ai, gem, groq, rows = make(None, [(429, err("Rate limit reached (TPM)"), {"retry-after": "3"}), (200, chat("ok now"), {})], gemini=False)
    assert run(ai.text("tutor", "sys", ["hi"])) == "ok now"
    assert len(groq.bodies()) == 2


def test_daily_limit_moves_to_the_next_model_at_once():
    day = (429, err("Rate limit reached on tokens per day (TPD): Limit 200000, Used 199990"), {"retry-after": "3000"})
    ai, gem, groq, rows = make(None, [day, (200, chat("from the small model"), {})], gemini=False)
    assert run(ai.text("tutor", "sys", ["hi"])) == "from the small model"
    assert [b["model"] for b in groq.bodies()] == ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]


def test_both_busy_gives_one_clear_message():
    busy = (503, err("Service unavailable"), {})
    ai, gem, groq, rows = make(list(BUSY), [busy, busy, busy, busy])
    with pytest.raises(AIError) as exc:
        run(ai.text("tutor", "sys", ["hi"]))
    assert exc.value.status == 503
    assert "Gemini is busy" in exc.value.message and "Groq is busy" in exc.value.message


def test_a_refusal_is_not_sent_to_groq():
    blocked = SimpleNamespace(text=None, parsed=None, candidates=[], prompt_feedback=SimpleNamespace(block_reason="SAFETY"))
    ai, gem, groq, rows = make([blocked], [])
    with pytest.raises(AIError) as exc:
        run(ai.text("study_set", "sys", ["x"]))
    assert exc.value.status == 422 and "declined" in exc.value.message and groq.requests == []


def test_patient_work_tries_groq_before_waiting_for_gemini():
    ai, gem, groq, rows = make(list(BUSY), [(200, chat(json.dumps({"units": [{"title": "Basics", "topics": ["OSI"]}]})), {})])
    out = run(generate.outline_from_name(ai, "Computer Networks"))
    assert out == [{"title": "Basics", "topics": ["OSI"]}]
    assert len(gem.calls) == 6  # no waiting rounds: Groq answered first


def test_wrong_groq_key_is_named():
    ai, gem, groq, rows = make(list(BUSY), [(401, err("Invalid API Key", "invalid_api_key"), {})])
    with pytest.raises(AIError) as exc:
        run(ai.text("tutor", "sys", ["hi"]))
    assert "GROQ_API_KEY" in exc.value.message and "Gemini is busy" in exc.value.message


def test_only_groq_works_without_a_gemini_key():
    ai, gem, groq, rows = make(None, [(200, chat("hello"), {})], gemini=False)
    assert ai.ready and ai.status()["groq"]["key_set"] is True
    assert run(ai.text("tutor", "sys", ["hi"])) == "hello"


# ------------------------------------------------------------------ fitting


def test_long_material_is_shortened_to_fit_the_free_plan():
    material = "TCP sends segments. " * 4000  # about 80,000 characters
    prompt = f"Course: Networks\n<material>\n{material}\n</material>"
    ai, gem, groq, rows = make(None, [(200, chat(json.dumps(STUDY_SET)), {})], gemini=False)
    run(ai.structured("study_set", P.MATERIAL_SYSTEM, [prompt], P.StudySet))
    body = groq.bodies()[0]
    sent = "".join(m["content"] for m in body["messages"])
    assert CUT_NOTE in sent and len(sent) < 25_000
    assert body["max_completion_tokens"] >= 4000  # room left for the answer
    assert rows[0]["shortened"] is True


def test_a_request_groq_finds_too_big_is_made_smaller():
    too_big = (413, err("Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 6000, Requested 9500, please reduce your message size", "rate_limit_exceeded"), {})
    material = "Normal forms remove repetition. " * 600
    ai, gem, groq, rows = make(None, [too_big, (200, chat(json.dumps(STUDY_SET)), {})], gemini=False)
    run(ai.structured("study_set", P.MATERIAL_SYSTEM, [f"<material>\n{material}\n</material>"], P.StudySet))
    first, second = groq.bodies()
    assert len(json.dumps(second["messages"])) < len(json.dumps(first["messages"]))
    assert ai.groq.tpm == 6000  # learned from Groq's message


def test_a_whole_roman_urdu_rewrite_is_never_cut():
    notes = "## Core idea\n" + "Deadlock needs four conditions. " * 3000
    ai, gem, groq, rows = make(list(BUSY), [])
    with pytest.raises(AIError) as exc:
        run(generate.roman_urdu(ai, notes))
    assert "too long for Groq" in exc.value.message and groq.requests == []


def test_old_chat_turns_go_before_the_question():
    history = [{"role": "user" if i % 2 == 0 else "model", "content": "Earlier question about paging. " * 300} for i in range(8)]
    ai, gem, groq, rows = make(None, [(200, chat("Paging splits memory into frames."), {})], gemini=False)
    run(generate.tutor(ai, "You are a tutor.", history, "What is a page fault?"))
    messages = groq.bodies()[0]["messages"]
    assert messages[0]["role"] == "system" and messages[-1] == {"role": "user", "content": "What is a page fault?"}
    assert len(messages) < 10  # the oldest turns were left out


# ------------------------------------------------------------------ model quirks


def test_reasoning_settings_a_model_refuses_are_dropped():
    refused = (400, err("`reasoning_effort` is not supported with this model"), {})
    ai, gem, groq, rows = make(None, [refused, (200, chat("fine"), {})], gemini=False)
    assert run(ai.text("tutor", "sys", ["hi"])) == "fine"
    first, second = groq.bodies()
    assert "reasoning_effort" in first and "reasoning_effort" not in second


def test_a_retired_model_is_skipped_from_then_on():
    gone = (404, err("The model `openai/gpt-oss-120b` does not exist or you do not have access to it.", "model_not_found"), {})
    ai, gem, groq, rows = make(None, [gone, (200, chat("one"), {}), (200, chat("two"), {})], gemini=False)
    assert run(ai.text("tutor", "sys", ["hi"])) == "one"
    assert run(ai.text("tutor", "sys", ["hi"])) == "two"
    assert [b["model"] for b in groq.bodies()] == ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "openai/gpt-oss-20b"]


def test_thinking_left_in_the_answer_is_removed():
    ai, gem, groq, rows = make(None, [(200, chat("<think>let me see</think>\nThe answer."), {})], gemini=False)
    assert run(ai.text("tutor", "sys", ["hi"])) == "The answer."


# ------------------------------------------------------------------ streaming


def sse(*pieces: str) -> str:
    lines = [f"data: {json.dumps({'choices': [{'delta': {'content': p}}]})}\n\n" for p in pieces]
    return "".join(lines) + "data: [DONE]\n\n"


def collect(ai: AI) -> str:
    async def go() -> str:
        return "".join([p async for p in ai.stream_text("tutor", "sys", ["hi"])])

    return asyncio.run(go())


def test_tutor_stream_moves_to_groq_before_any_words():
    ai, gem, groq, rows = make([api_error(503)] * 6, [(200, sse("TCP ", "opens ", "with SYN."), {})])
    assert collect(ai) == "TCP opens with SYN."
    body = groq.bodies()[0]
    assert body["stream"] is True and rows[-1]["provider"] == "groq" and rows[-1]["backup"] is True


def test_tutor_stream_error_from_groq_mid_answer():
    broken = "data: " + json.dumps({"choices": [{"delta": {"content": "TCP "}}]}) + "\n\ndata: " + json.dumps({"error": {"message": "overloaded"}}) + "\n\n"
    ai, gem, groq, rows = make(None, [(200, broken, {})], gemini=False)
    with pytest.raises(AIError) as exc:
        collect(ai)
    assert "middle of the answer" in exc.value.message


# ------------------------------------------------------------------ audio and files


def test_recording_goes_to_whisper_when_gemini_is_busy():
    whisper = (200, {"text": "Aaj hum TCP handshake parhain ge."}, {})
    ai, gem, groq, rows = make(list(BUSY), [whisper])
    text = run(generate.transcribe(ai, b"0" * 2000, "audio/webm;codecs=opus", "lecture"))
    assert text == "Aaj hum TCP handshake parhain ge."
    request = groq.requests[0]
    assert request.url.path.endswith("/audio/transcriptions")
    assert WHISPER_MODEL.encode() in request.content and b'filename="lecture.webm"' in request.content
    assert rows[-1]["task"] == "transcribe" and rows[-1]["model"] == WHISPER_MODEL


def test_silence_from_whisper_reads_as_no_speech():
    ai, gem, groq, rows = make(None, [(200, {"text": "  "}, {})], gemini=False)
    with pytest.raises(AIError) as exc:
        run(generate.transcribe(ai, b"0" * 2000, "audio/webm", "quiet.webm"))
    assert exc.value.status == 422 and "No speech" in exc.value.message


def test_a_big_recording_is_not_sent_to_groq():
    ai, gem, groq, rows = make(None, [], gemini=False)
    with pytest.raises(AIError) as exc:
        run(generate.transcribe(ai, b"0" * (26 * 1024 * 1024), "audio/webm", "long.webm"))
    assert "25 MB" in exc.value.message and groq.requests == []


def test_photos_never_go_to_groq():
    ai, gem, groq, rows = make(list(BUSY), [])
    with pytest.raises(AIError) as exc:
        run(generate.image_text(ai, b"\x89PNG" + b"0" * 100, "image/png", "notes.png"))
    assert "Gemini is busy" in exc.value.message and groq.requests == []


def test_photos_without_a_gemini_key_say_so():
    ai, gem, groq, rows = make(None, [], gemini=False)
    with pytest.raises(AIError) as exc:
        run(generate.image_text(ai, b"\x89PNG" + b"0" * 100, "image/png", "notes.png"))
    assert "needs Gemini" in exc.value.message


# ------------------------------------------------------------------ check


def test_check_asks_each_ai_once():
    ai, gem, groq, rows = make([reply("OK")], [(200, chat("OK"), {})])
    results = run(ai.check())
    assert results["gemini"]["ok"] and results["gemini"]["model"] == "model-a"
    assert results["groq"]["ok"] and results["groq"]["model"] == "openai/gpt-oss-120b"
    assert [r["task"] for r in rows] == ["check", "check"]


def test_check_reports_a_missing_groq_key():
    settings = Settings(gemini_api_key="g", gemini_model="model-a", gemini_fallbacks=[])
    ai = AI(settings, client=FakeGemini([reply("OK")]))
    results = run(ai.check())
    assert results["gemini"]["ok"] is True
    assert results["groq"]["ok"] is False and "No key" in results["groq"]["message"]


def test_without_httpx_the_app_starts_and_groq_says_why(monkeypatch):
    import groq_ai

    monkeypatch.setattr(groq_ai, "httpx", None)
    settings = Settings(gemini_api_key="g", gemini_model="model-a", gemini_fallbacks=[], groq_api_key="k")
    ai = AI(settings, client=FakeGemini([reply("OK")]))
    status = ai.status()["groq"]
    assert status["key_set"] is True and status["ready"] is False and "httpx" in status["problem"]
    assert ai._order() == ["gemini"]  # Groq is left out, Gemini still answers
    results = run(ai.check())
    assert results["gemini"]["ok"] and "httpx" in results["groq"]["message"]
