"""The real Gemini code path, driven by a fake client: retries, fallbacks, JSON repair, uploads."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import httpx
import pytest
from google.genai import errors, types

import generate
import prompts as P
from ai import INLINE_LIMIT, AI, AIError
from config import Settings


def api_error(code: int, message: str = "boom", status: str = "ERR") -> errors.APIError:
    cls = errors.ServerError if code >= 500 else errors.ClientError
    return cls(code, {"error": {"code": code, "message": message, "status": status}})


def reply(text: str | None = None, parsed=None, finish: str = "STOP", blocked: bool = False):  # noqa: ANN001
    return SimpleNamespace(
        text=text,
        parsed=parsed,
        candidates=[SimpleNamespace(finish_reason=SimpleNamespace(name=finish))],
        prompt_feedback=SimpleNamespace(block_reason="SAFETY" if blocked else None),
    )


class FakeFiles:
    def __init__(self, states: list[str]):
        self.states = states
        self.deleted: list[str] = []
        self.uploaded = 0

    def _file(self):  # noqa: ANN202
        return SimpleNamespace(name="files/abc123", state=getattr(types.FileState, self.states.pop(0)))

    async def upload(self, *, file, config):  # noqa: ANN001
        self.uploaded += 1
        assert config.mime_type == "audio/webm"
        return self._file()

    async def get(self, *, name):  # noqa: ANN001
        return self._file()

    async def delete(self, *, name):  # noqa: ANN001
        self.deleted.append(name)


class FakePager:
    def __init__(self, items: list):
        self.items = items

    async def __aiter__(self):  # noqa: ANN204
        for item in self.items:
            yield item


class FakeClient:
    def __init__(self, script: list, file_states: list[str] | None = None, listed: list[str] | None = None):
        self.listed = listed
        self.script = list(script)
        self.calls: list[tuple[str, types.GenerateContentConfig]] = []
        self.files = FakeFiles(file_states or ["ACTIVE"])
        self.aio = SimpleNamespace(models=self, files=self.files)

    async def list(self, *, config=None):  # noqa: ANN001, ANN201
        if self.listed is None:
            raise RuntimeError("listing models is not allowed here")
        return FakePager([SimpleNamespace(name=f"models/{n}", supported_actions=["generateContent"]) for n in self.listed])

    async def generate_content(self, *, model, contents, config):  # noqa: ANN001
        self.calls.append((model, config))
        item = self.script.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item


def make_ai(script: list, **kw) -> tuple[AI, FakeClient, list[float]]:
    client = FakeClient(script, kw.pop("file_states", None), kw.pop("listed", None))
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    settings = Settings(gemini_model="model-a", gemini_fallbacks=["model-b"], **kw)
    return AI(settings, client=client, sleep=fake_sleep), client, sleeps


def run(coro):  # noqa: ANN001, ANN201
    return asyncio.run(coro)


def test_retries_busy_model_then_succeeds():
    ai, client, sleeps = make_ai([api_error(503), api_error(503), reply("hello")])
    assert run(ai.text("t", "sys", ["hi"])) == "hello"
    assert [m for m, _ in client.calls] == ["model-a"] * 3
    assert len(sleeps) == 2 and sleeps[1] > sleeps[0]


def test_falls_back_when_model_is_missing():
    ai, client, _ = make_ai([api_error(404, "models/model-a is not found"), reply("from b")])
    assert run(ai.text("t", "sys", ["hi"])) == "from b"
    assert [m for m, _ in client.calls] == ["model-a", "model-b"] and ai.last_model == "model-b"


def test_rate_limit_everywhere_gives_a_clear_message():
    ai, client, _ = make_ai([api_error(429)] * 6)
    with pytest.raises(AIError) as exc:
        run(ai.text("t", "sys", ["hi"]))
    assert exc.value.status == 429 and "rate limit" in exc.value.message
    assert len(client.calls) == 6  # three tries on each model


def test_busy_everywhere():
    ai, _, _ = make_ai([api_error(503)] * 6)
    with pytest.raises(AIError) as exc:
        run(ai.text("t", "sys", ["hi"]))
    assert exc.value.status == 503 and "busy" in exc.value.message


def test_bad_key_stops_immediately():
    ai, client, _ = make_ai([api_error(400, "API key not valid. Please pass a valid API key.", "INVALID_ARGUMENT")])
    with pytest.raises(AIError) as exc:
        run(ai.text("t", "sys", ["hi"]))
    assert "GEMINI_API_KEY" in exc.value.message and len(client.calls) == 1


def test_thinking_level_is_dropped_for_models_that_reject_it():
    ai, client, _ = make_ai([api_error(400, "Thinking level is not supported for this model."), reply("ok")])
    assert run(ai.text("t", "sys", ["hi"], fast=True)) == "ok"
    (m1, c1), (m2, c2) = client.calls
    assert m1 == m2 == "model-a"
    assert c1.thinking_config.thinking_level == types.ThinkingLevel.LOW and c2.thinking_config is None


def test_network_errors_retry_then_explain():
    ai, client, _ = make_ai([httpx.ConnectError("no route")] * 6)
    with pytest.raises(AIError) as exc:
        run(ai.text("t", "sys", ["hi"]))
    assert exc.value.status == 503 and "internet" in exc.value.message


def test_structured_uses_schema_and_repairs_bad_json():
    good = '```json\n{"course_id": 3, "topic_id": 0}\n```'
    ai, client, _ = make_ai([reply('{"course_id": 3, "topic'), reply(good)])
    out = run(ai.structured("classify", "sys", ["x"], P.Filing, max_tokens=1000))
    assert out == P.Filing(course_id=3, topic_id=0)
    first, second = client.calls[0][1], client.calls[1][1]
    assert first.response_schema is P.Filing and first.response_mime_type == "application/json"
    assert first.max_output_tokens == 1000 and second.max_output_tokens == 2000


def test_structured_prefers_parsed_objects():
    parsed = P.Filing(course_id=1, topic_id=2)
    ai, client, _ = make_ai([reply("ignored", parsed=parsed)])
    assert run(ai.structured("classify", "sys", ["x"], P.Filing)) is parsed


def test_blocked_answers_are_not_retried():
    ai, client, _ = make_ai([reply(None, finish="SAFETY")])
    with pytest.raises(AIError) as exc:
        run(ai.structured("study_set", "sys", ["x"], P.StudySet))
    assert "declined" in exc.value.message and len(client.calls) == 1


def test_empty_text_answer():
    ai, _, _ = make_ai([reply("   ")])
    with pytest.raises(AIError) as exc:
        run(ai.text("t", "sys", ["hi"]))
    assert "empty" in exc.value.message


def test_missing_key_message():
    ai = AI(Settings(gemini_api_key=""))
    assert ai.ready is False and ai.status()["key_set"] is False
    with pytest.raises(AIError) as exc:
        run(ai.text("t", "sys", ["hi"]))
    assert exc.value.status == 503 and "GEMINI_API_KEY" in exc.value.message and "GROQ_API_KEY" in exc.value.message


def test_small_audio_is_sent_inline():
    ai, client, _ = make_ai([reply("Lecture transcript text")])
    text = run(generate.transcribe(ai, b"0" * 1000, "audio/webm", "lecture.webm"))
    assert text == "Lecture transcript text"
    assert client.files.uploaded == 0
    model, config = client.calls[0]
    assert config.system_instruction == P.TRANSCRIBE_SYSTEM and config.max_output_tokens == 65536


def test_large_audio_goes_through_the_files_api_and_is_deleted():
    ai, client, sleeps = make_ai([reply("Long lecture")], file_states=["PROCESSING", "PROCESSING", "ACTIVE"])
    text = run(generate.transcribe(ai, b"0" * (INLINE_LIMIT + 1), "audio/webm", "long.webm"))
    assert text == "Long lecture"
    assert client.files.uploaded == 1 and client.files.deleted == ["files/abc123"]
    assert sleeps == [2, 2]


def test_failed_upload_is_reported():
    ai, client, _ = make_ai([], file_states=["FAILED"])
    with pytest.raises(AIError) as exc:
        run(generate.transcribe(ai, b"0" * (INLINE_LIMIT + 1), "audio/webm", "long.webm"))
    assert exc.value.status == 422


def test_no_speech_is_an_error():
    ai, _, _ = make_ai([reply("NO_SPEECH")])
    with pytest.raises(AIError) as exc:
        run(generate.transcribe(ai, b"0" * 1000, "audio/webm", "silence.webm"))
    assert "No speech" in exc.value.message


def test_classifier_falls_back_to_keywords_when_gemini_fails():
    ai, _, _ = make_ai([api_error(503)] * 6)
    courses = [{"id": 7, "name": "Computer Networks", "topics": [{"id": 70, "title": "TCP three-way handshake"}]}]
    text = "TCP handshake: TCP sends SYN, the TCP server answers SYN-ACK."
    assert run(generate.classify(ai, text, courses)) == (7, 70)


def test_classifier_ignores_ids_that_do_not_exist():
    ai, _, _ = make_ai([reply('{"course_id": 99, "topic_id": 5}')])
    courses = [{"id": 7, "name": "Networks", "topics": [{"id": 70, "title": "TCP"}]}]
    assert run(generate.classify(ai, "anything at all", courses)) == (None, None)
    ai, _, _ = make_ai([reply('{"course_id": 7, "topic_id": 5}')])
    assert run(generate.classify(ai, "anything at all", courses)) == (7, None)


def test_a_stuck_text_request_moves_to_the_next_model():
    ai, client, sleeps = make_ai([httpx.ReadTimeout("slow"), reply("from b")])
    assert run(ai.text("t", "sys", ["hi"])) == "from b"
    assert [m for m, _ in client.calls] == ["model-a", "model-b"] and sleeps == []
    assert client.calls[0][1].http_options.timeout == 240_000  # only text in it: four minutes, not ten


def test_timeouts_everywhere_say_it_took_too_long():
    ai, client, sleeps = make_ai([httpx.ReadTimeout("slow")] * 2)
    with pytest.raises(AIError) as exc:
        run(ai.text("t", "sys", ["hi"]))
    assert exc.value.status == 504 and "too long" in exc.value.message
    assert len(client.calls) == 2 and sleeps == []


def test_a_timeout_with_a_file_is_not_retried():
    part = types.Part.from_bytes(data=b"x" * 10, mime_type="audio/webm")
    ai, client, sleeps = make_ai([httpx.ReadTimeout("slow")])
    with pytest.raises(AIError) as exc:
        run(ai.text("t", "sys", [part, "Transcribe this lecture."]))
    assert exc.value.status == 504 and len(client.calls) == 1 and sleeps == []
    assert client.calls[0][1].http_options is None  # a file keeps the client's ten minutes


def test_background_work_waits_out_a_busy_spike():
    ai, client, sleeps = make_ai([api_error(503)] * 6 + [reply("finally")])
    assert run(ai.text("t", "sys", ["hi"], patient=True)) == "finally"
    assert len(client.calls) == 7 and sleeps[-1] == 20.0  # one wait, then model-a again


def test_background_work_gives_up_after_the_waits():
    ai, client, sleeps = make_ai([api_error(503, "This model is currently experiencing high demand.")] * 24)
    with pytest.raises(AIError) as exc:
        run(ai.text("t", "sys", ["hi"], patient=True))
    assert exc.value.status == 503 and "busy" in exc.value.message
    assert [s for s in sleeps if s >= 20] == [20.0, 40.0, 60.0]
    assert len(client.calls) == 24  # four rounds of three tries on two models


def test_background_work_tries_other_flash_models_before_waiting():
    listed = ["gemini-9.1-flash-lite", "gemini-9.1-flash-image", "gemini-8-flash", "gemini-9.1-pro", "model-a"]
    ai, client, sleeps = make_ai([api_error(503)] * 9 + [reply("from 8")], listed=listed)
    assert run(ai.text("t", "sys", ["hi"], patient=True)) == "from 8"
    assert [m for m, _ in client.calls][6:] == ["gemini-9.1-flash-lite"] * 3 + ["gemini-8-flash"]
    assert all(s < 20 for s in sleeps)  # found more models, so no long wait


def test_quick_requests_do_not_wait():
    ai, client, sleeps = make_ai([api_error(503)] * 6, listed=["gemini-9-flash"])
    with pytest.raises(AIError):
        run(ai.text("t", "sys", ["hi"], fast=True))
    assert len(client.calls) == 6 and all(s < 20 for s in sleeps)


def test_a_missing_model_is_skipped_after_its_404():
    ai, client, _ = make_ai([api_error(404, "models/model-a is not found"), reply("b1"), reply("b2")])
    run(ai.text("t", "sys", ["hi"]))
    run(ai.text("t", "sys", ["hi"]))
    assert [m for m, _ in client.calls] == ["model-a", "model-b", "model-b"]


def test_busy_is_reported_before_a_missing_model():
    ai, _, _ = make_ai([api_error(503)] * 3 + [api_error(404, "models/model-b is not found")])
    with pytest.raises(AIError) as exc:
        run(ai.text("t", "sys", ["hi"]))
    assert exc.value.status == 503 and "busy" in exc.value.message


def test_real_client_gets_a_request_timeout():
    ai = AI(Settings(gemini_api_key="test-key"))
    client = ai._gemini()
    assert client._api_client._http_options.timeout == 10 * 60 * 1000


def test_low_thinking_is_the_default_for_every_task():
    ai, client, _ = make_ai([reply("a"), reply("b")])
    run(ai.text("t", "sys", ["hi"]))
    assert client.calls[0][1].thinking_config.thinking_level == types.ThinkingLevel.LOW
    ai, client, _ = make_ai([reply("a"), reply("b")], gemini_thinking="default")
    run(ai.text("t", "sys", ["hi"]))
    run(ai.text("t", "sys", ["hi"], fast=True))
    assert client.calls[0][1].thinking_config is None  # the model decides
    assert client.calls[1][1].thinking_config.thinking_level == types.ThinkingLevel.LOW  # quick tasks stay quick
    ai, client, _ = make_ai([reply("a")], gemini_thinking="high")
    run(ai.text("t", "sys", ["hi"]))
    assert client.calls[0][1].thinking_config.thinking_level == types.ThinkingLevel.HIGH
