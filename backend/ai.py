"""The AI layer: Gemini with retries and fallbacks, Groq as the backup, structured JSON, file
uploads, mock mode, and a note of every request for the admin page.

Routes never talk to Google or Groq directly; they call generate.py, which calls AI.text(),
AI.structured(), AI.stream_text() or AI.audio_text(). Gemini is asked first (the admin page can
switch that); when it is busy, rate-limited or stuck, Groq answers instead. Any problem reaches the
student as an AIError with a readable message.
"""

from __future__ import annotations

import asyncio
import io
import logging
import random
import re
import time
from collections.abc import Awaitable, Callable
from contextlib import aclosing, asynccontextmanager
from typing import Any, AsyncIterator, NamedTuple, TypeVar

from pydantic import BaseModel, ValidationError

import mock_ai
from ai_errors import AIError
from config import Settings
from groq_ai import Groq

log = logging.getLogger("studymate.ai")
T = TypeVar("T", bound=BaseModel)

RETRY_CODES = {408, 429, 500, 502, 503, 504}
ATTEMPTS_PER_MODEL = 3
REQUEST_TIMEOUT_MS = 10 * 60 * 1000  # a request with a file in it: a long lecture takes minutes
TEXT_TIMEOUT_MS = 240 * 1000  # only text in it (outlines, lessons): busy Gemini has taken 190 s; past this it is stuck
# When every model is busy (503 "high demand", 429), work running in the background (patient=True)
# first asks other flash models this key can use, then waits and asks again. Spikes usually pass.
BUSY_WAITS_S = (20.0, 40.0, 60.0)
# Streaming (the tutor chat): a model that has written nothing for this long is given up on and the
# next one is asked; an answer that stops for STREAM_GAP_S in the middle ends with an error.
STREAM_FIRST_TEXT_S = 75.0
STREAM_GAP_S = 60.0
# A request may be at most 20 MB, and inline bytes grow by a third when base64 encoded.
INLINE_LIMIT = 14 * 1024 * 1024
BLOCKED = {"SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION", "IMAGE_SAFETY"}
# Errors the other AI may not have: busy, rate-limited, stuck, unreachable, a missing model or key.
# A refusal or a broken request (422) goes straight to the student.
BACKUP_ON = {429, 502, 503, 504}
PROVIDERS = ("gemini", "groq")


class Reply(NamedTuple):
    value: Any
    model: str
    shortened: bool = False


class AI:
    def __init__(self, settings: Settings, client: Any = None, sleep=asyncio.sleep, groq: Groq | None = None):
        self.mode = "mock" if settings.ai_mode == "mock" else "gemini"
        self.models = list(dict.fromkeys([settings.gemini_model, *settings.gemini_fallbacks]))
        self._key = settings.gemini_api_key
        self.thinking = settings.gemini_thinking
        self._client = client  # tests inject a fake client here
        self._sleep = sleep
        self.last_model: str | None = None
        self._missing: set[str] = set()  # models Google said do not exist (404), skipped from then on
        self._extra: list[str] | None = None  # more flash models found with models.list, asked once
        self.groq = groq or Groq(settings, sleep=sleep)
        self.first = "gemini"  # which AI is asked first; the admin page can choose Groq
        # The app sets this to keep a row per request for the admin page (usage.Recorder).
        self.record: Callable[[dict], None] = lambda _row: None

    # ------------------------------------------------------------------ info

    @property
    def is_mock(self) -> bool:
        return self.mode == "mock"

    @property
    def gemini_ready(self) -> bool:
        return bool(self._key) or self._client is not None

    @property
    def ready(self) -> bool:
        return self.is_mock or self.gemini_ready or self.groq.ready

    def status(self) -> dict:
        return {
            "mode": self.mode,
            "ready": self.ready,
            "key_set": bool(self._key),
            "model": self.models[0],
            "fallbacks": self.models[1:],
            "thinking": self.thinking,
            "first": self.first,
            "groq": self.groq.status(),
        }

    def _gemini(self) -> Any:
        if self._client is None:
            if not self._key:
                raise AIError(
                    "GEMINI_API_KEY is missing. Add it to backend/.env and restart the server.", 503
                )
            from google import genai
            from google.genai import types

            # A long lecture can take minutes to transcribe, but nothing should hang forever.
            self._client = genai.Client(
                api_key=self._key, http_options=types.HttpOptions(timeout=REQUEST_TIMEOUT_MS)
            )
        return self._client

    # ---------------------------------------------------------------- public

    async def text(
        self,
        task: str,
        system: str,
        contents: list,
        *,
        max_tokens: int = 8192,
        fast: bool = False,
        patient: bool = False,
    ) -> str:
        if self.is_mock:
            return self._mocked(task, lambda: mock_ai.text(task, system, contents))

        async def gemini(wait: bool) -> Reply:
            resp, model = await self._generate(system, contents, max_tokens=max_tokens, fast=fast, patient=wait)
            out = _response_text(resp)
            if not out:
                message, retry = _empty_reason(resp)
                raise AIError(message, 502 if retry else 422)
            return Reply(out, model)

        async def groq() -> Reply:
            out, model, cut = await self.groq.complete(
                task, system, contents, max_tokens=max_tokens, fast=fast, patient=patient
            )
            return Reply(out, model, cut)

        return await self._either(task, gemini, groq, patient=patient, media=_has_media(contents))

    async def structured(
        self,
        task: str,
        system: str,
        contents: list,
        schema: type[T],
        *,
        max_tokens: int = 16384,
        fast: bool = False,
        patient: bool = False,
    ) -> T:
        if self.is_mock:
            return self._mocked(task, lambda: schema.model_validate(mock_ai.structured(task, system, contents)))

        async def gemini(wait: bool) -> Reply:
            problem, status = "The AI returned an incomplete answer. Please try again.", 502
            for attempt in range(2):
                resp, model = await self._generate(
                    system, contents, schema=schema, max_tokens=max_tokens * (attempt + 1), fast=fast, patient=wait
                )
                parsed = getattr(resp, "parsed", None)
                if isinstance(parsed, schema):
                    return Reply(parsed, model)
                raw = _response_text(resp)
                if not raw:
                    problem, retry = _empty_reason(resp)
                    if not retry:
                        status = 422
                        break
                    continue
                try:
                    return Reply(schema.model_validate_json(_strip_fences(raw)), model)
                except ValidationError as exc:
                    log.warning("invalid JSON from %s (attempt %d): %s", model, attempt + 1, exc)
            raise AIError(problem, status)

        async def groq() -> Reply:
            for attempt in range(2):
                raw, model, cut = await self.groq.complete(
                    task, system, contents, max_tokens=max_tokens, schema=schema, fast=fast, patient=patient
                )
                try:
                    return Reply(schema.model_validate_json(_strip_fences(raw)), model, cut)
                except ValidationError as exc:
                    log.warning("invalid JSON from Groq %s (attempt %d): %s", model, attempt + 1, exc)
            raise AIError("Groq returned an incomplete answer. Please try again.", 502)

        return await self._either(task, gemini, groq, patient=patient, media=_has_media(contents))

    async def stream_text(
        self, task: str, system: str, contents: list, *, max_tokens: int = 8192, thinking: str = "minimal"
    ) -> AsyncIterator[str]:
        """The answer piece by piece as it is written (the tutor chat). The first AI is left for the
        other one only before any words were sent; after that a failure ends the answer."""
        if self.is_mock:
            began = time.monotonic()
            for piece in _pieces(mock_ai.text(task, system, contents)):
                await asyncio.sleep(0.012)
                yield piece
            self._note(task, "mock", "mock", began)
            return
        names = self._order()
        if not names:
            raise AIError(_no_key_message(), 503)
        failures: list[tuple[str, AIError]] = []
        for i, name in enumerate(names):
            began = time.monotonic()
            sent = False
            source = (
                self._gemini_stream(system, contents, max_tokens=max_tokens, thinking=thinking)
                if name == "gemini"
                else self.groq.stream(task, system, contents, max_tokens=max_tokens)
            )
            try:
                async with aclosing(source) as pieces:
                    async for piece in pieces:
                        sent = True
                        yield piece
            except AIError as exc:
                self._note(task, name, self._first_model(name), began, error=exc, backup=i > 0)
                if sent or exc.status not in BACKUP_ON:
                    raise
                failures.append((name, exc))
                continue
            model = (self.last_model if name == "gemini" else self.groq.last_model) or self._first_model(name)
            self._note(task, name, model, began, backup=i > 0)
            return
        raise _together(failures)

    async def audio_text(self, system: str, prompt: str, data: bytes, mime: str, name: str) -> str:
        """A recording written down (a lecture): Gemini, or Groq's Whisper when Gemini is busy."""
        task = "transcribe"
        if self.is_mock:
            began = time.monotonic()
            async with self.media(data, mime, name) as part:
                out = mock_ai.text(task, system, [part, prompt])
            self._note(task, "mock", "mock", began)
            return out

        async def gemini(wait: bool) -> Reply:
            async with self.media(data, mime, name) as part:
                resp, model = await self._generate(system, [part, prompt], max_tokens=65536, fast=False, patient=wait)
            out = _response_text(resp)
            if not out:
                message, retry = _empty_reason(resp)
                raise AIError(message, 502 if retry else 422)
            return Reply(out, model)

        async def groq() -> Reply:
            out, model = await self.groq.transcribe(data, mime, name)
            return Reply(out, model)

        return await self._either(task, gemini, groq, patient=True)

    async def check(self) -> dict:
        """One tiny request to each AI, for the admin page's "Check now": did it answer, and how fast."""
        results: dict[str, dict] = {}
        for name in PROVIDERS:
            ready = self.gemini_ready if name == "gemini" else self.groq.ready
            if self.is_mock:
                results[name] = {"ok": True, "model": "mock", "seconds": 0.0, "message": "Mock mode: no real AI is asked."}
                continue
            if not ready:
                problem = self.groq.problem if name == "groq" else None
                results[name] = {"ok": False, "model": self._first_model(name), "seconds": 0.0, "message": problem or "No key in backend/.env."}
                continue
            began = time.monotonic()
            try:
                model = await (self._gemini_check() if name == "gemini" else self._groq_check())
            except AIError as exc:
                self._note("check", name, self._first_model(name), began, error=exc)
                results[name] = {"ok": False, "model": self._first_model(name), "seconds": round(time.monotonic() - began, 1), "message": exc.message}
                continue
            self._note("check", name, model, began)
            results[name] = {"ok": True, "model": model, "seconds": round(time.monotonic() - began, 1), "message": "Answered."}
        return results

    # ------------------------------------------------------- choosing an AI

    def _order(self, media: bool = False) -> list[str]:
        """The AIs to ask, in order. Files (photos, PDFs) only go to Gemini."""
        names = ["groq", "gemini"] if self.first == "groq" else ["gemini", "groq"]
        usable = {"gemini": self.gemini_ready, "groq": self.groq.ready and not media}
        return [n for n in names if usable[n]]

    async def _either(
        self,
        task: str,
        gemini: Callable[[bool], Awaitable[Reply]],
        groq: Callable[[], Awaitable[Reply]],
        *,
        patient: bool,
        media: bool = False,
    ) -> Any:
        """Ask the AIs in order until one answers. Gemini waits out a busy spell (patient work) only
        when nothing comes after it; if Groq could not answer either, Gemini then takes the long way
        (other models, then waiting)."""
        names = self._order(media)
        if not names:
            raise AIError(_no_key_message(media), 503)
        failures: list[tuple[str, AIError]] = []
        for i, name in enumerate(names):
            last = i == len(names) - 1
            began = time.monotonic()
            try:
                reply = await (gemini(patient and last) if name == "gemini" else groq())
            except AIError as exc:
                self._note(task, name, self._first_model(name), began, error=exc, backup=i > 0)
                failures.append((name, exc))
                if exc.status not in BACKUP_ON:
                    raise _together(failures) from exc
                continue
            return self._answered(task, name, reply, began, backup=i > 0)
        if patient and len(names) > 1 and names[0] == "gemini":
            began = time.monotonic()
            try:
                reply = await gemini(True)
            except AIError as exc:
                self._note(task, "gemini", self._first_model("gemini"), began, error=exc, backup=True)
                failures.append(("gemini", exc))
            else:
                return self._answered(task, "gemini", reply, began, backup=True)
        raise _together(failures)

    def _answered(self, task: str, name: str, reply: Reply, began: float, *, backup: bool) -> Any:
        self.last_model = reply.model
        if backup:
            log.info("%s answered %s instead (%s)", name, task, reply.model)
        self._note(task, name, reply.model, began, backup=backup, shortened=reply.shortened)
        return reply.value

    def _first_model(self, name: str) -> str:
        if name == "gemini":
            return next((m for m in self.models if m not in self._missing), self.models[0])
        if name == "groq":
            return self.groq.models[0]
        return name

    def _note(
        self,
        task: str,
        provider: str,
        model: str,
        began: float,
        *,
        error: AIError | None = None,
        backup: bool = False,
        shortened: bool = False,
    ) -> None:
        """A row for the admin page. Never gets in the way of an answer."""
        try:
            self.record({
                "task": task[:16],
                "provider": provider,
                "model": (model or "")[:80],
                "ok": error is None,
                "backup": backup,
                "shortened": shortened,
                "seconds": round(time.monotonic() - began, 2),
                "error": error.message[:300] if error else None,
            })
        except Exception:  # noqa: BLE001
            log.warning("could not note an AI request", exc_info=True)

    def _mocked(self, task: str, make: Callable[[], Any]) -> Any:
        began = time.monotonic()
        value = make()
        self._note(task, "mock", "mock", began)
        return value

    async def _gemini_check(self) -> str:
        from google.genai import errors, types

        model = self._first_model("gemini")
        config = types.GenerateContentConfig(
            max_output_tokens=256,
            thinking_config=_thinking_config(types, "low"),
            http_options=types.HttpOptions(timeout=60_000),
        )
        try:
            resp = await self._gemini().aio.models.generate_content(
                model=model, contents=["Reply with the single word OK."], config=config
            )
        except errors.APIError as exc:
            raise _final_error(exc, [model]) from exc
        except AIError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _final_error(exc, [model]) from exc
        if not _response_text(resp):
            raise AIError(_empty_reason(resp)[0], 502)
        return model

    async def _groq_check(self) -> str:
        _text, model, _cut = await self.groq.complete(
            "check", "Reply with the single word OK.", ["Are you there?"], max_tokens=400, fast=True
        )
        return model

    async def _gemini_stream(
        self, system: str, contents: list, *, max_tokens: int, thinking: str
    ) -> AsyncIterator[str]:
        """Gemini's answer as it is written. Until the first words arrive it retries and falls back
        like text(), and a model that has sent nothing for STREAM_FIRST_TEXT_S is left for the next
        one. Once words have been sent, a failure ends the answer with an AIError. A model that
        refuses the thinking level is asked again one level up (minimal, then low, then the model's
        own choice)."""
        from google.genai import errors, types

        client = self._gemini()
        last_exc: Exception | None = None
        for model in self.models:
            levels = _levels_from(thinking)
            attempt = 0
            while attempt < ATTEMPTS_PER_MODEL:
                config = types.GenerateContentConfig(
                    system_instruction=system,
                    max_output_tokens=max_tokens,
                    thinking_config=_thinking_config(types, levels[0] or ""),
                )
                began = time.monotonic()
                stream = None
                try:
                    stream = (
                        await client.aio.models.generate_content_stream(model=model, contents=contents, config=config)
                    ).__aiter__()
                    first, last = await asyncio.wait_for(_first_text(stream), STREAM_FIRST_TEXT_S)
                except asyncio.TimeoutError as exc:
                    last_exc = exc
                    log.info("%s: no words after %.0f s, asking the next model", model, time.monotonic() - began)
                    await _close(stream)
                    break
                except errors.APIError as exc:
                    last_exc = exc
                    code = exc.code or 0
                    message = str(exc.message or exc).lower()
                    log.info("%s: error %s after %.1f s", model, code, time.monotonic() - began)
                    if code == 400 and "think" in message and len(levels) > 1:
                        levels.pop(0)  # this model takes no such thinking level; ask again one level up
                        continue
                    if code in (401, 403) or "api key not valid" in message or "api_key_invalid" in message:
                        raise AIError(
                            "Gemini rejected the API key. Check GEMINI_API_KEY in backend/.env.", 503
                        ) from exc
                    if code in RETRY_CODES and attempt + 1 < ATTEMPTS_PER_MODEL:
                        await self._sleep(_backoff(attempt))
                        attempt += 1
                        continue
                    log.warning("Gemini %s on %s: %s", code, model, message[:300])
                    break
                except Exception as exc:  # noqa: BLE001 - network trouble
                    last_exc = exc
                    log.info("%s: %s after %.1f s", model, type(exc).__name__, time.monotonic() - began)
                    if attempt + 1 < ATTEMPTS_PER_MODEL and "Timeout" not in type(exc).__name__:
                        await self._sleep(_backoff(attempt))
                        attempt += 1
                        continue
                    break
                if not first:
                    raise AIError(_empty_reason(last)[0])
                self.last_model = model
                log.info("%s: first words after %.1f s", model, time.monotonic() - began)
                yield first
                size = len(first)
                try:
                    while True:
                        piece = _chunk_text(await asyncio.wait_for(stream.__anext__(), STREAM_GAP_S))
                        if piece:
                            size += len(piece)
                            yield piece
                except StopAsyncIteration:
                    pass
                except asyncio.TimeoutError as exc:
                    await _close(stream)
                    raise AIError("Gemini stopped in the middle of the answer. Please ask again.", 504) from exc
                except Exception as exc:  # noqa: BLE001
                    raise _final_error(exc, self.models) from exc
                log.info("%s wrote %d characters in %.1f s", model, size, time.monotonic() - began)
                return
        raise _final_error(last_exc, self.models)

    @asynccontextmanager
    async def media(self, data: bytes, mime: str, name: str = "upload") -> AsyncIterator[Any]:
        """A content part for audio, images or PDFs. Large files go through the Files API
        and are deleted from Google's side afterwards."""
        if self.is_mock:
            yield mock_ai.MediaStub(size=len(data), mime=mime, name=name)
            return
        from google.genai import types

        if len(data) <= INLINE_LIMIT:
            yield types.Part.from_bytes(data=data, mime_type=mime)
            return
        uploaded = await self._upload(data, mime, name)
        try:
            yield uploaded
        finally:
            try:
                await self._gemini().aio.files.delete(name=uploaded.name)
            except Exception:  # noqa: BLE001 - files expire on their own after 48 hours
                log.info("could not delete uploaded file %s", uploaded.name)

    # -------------------------------------------------------------- internals

    async def _generate(
        self,
        system: str,
        contents: list,
        *,
        schema: type[BaseModel] | None = None,
        max_tokens: int,
        fast: bool,
        patient: bool = False,
    ) -> tuple[Any, str]:
        """Ask the models in order: (answer, the model that gave it). patient=True is for work running
        in the background: when every model is busy it also tries other flash models, then waits and
        asks again (BUSY_WAITS_S)."""
        client = self._gemini()
        media = _has_media(contents)
        models = [m for m in self.models if m not in self._missing] or list(self.models)
        ask = models
        waits = list(BUSY_WAITS_S) if patient else []
        looked = False
        busy_exc: Exception | None = None
        while True:
            resp, last_exc, busy = await self._ask(
                client, ask, system, contents, schema=schema, max_tokens=max_tokens, fast=fast, media=media
            )
            if resp is not None:
                return resp
            if busy:
                busy_exc = last_exc
            if not (patient and busy_exc is not None):
                break
            if not looked:
                looked = True
                more = [m for m in await self._more_models() if m not in models and m not in self._missing]
                if more:
                    log.info("every model is busy; also trying %s", ", ".join(more))
                    models = [*models, *more]
                    ask = more
                    continue
            if not waits:
                break
            wait = waits.pop(0)
            log.info("every model is busy; asking again in %.0f s", wait)
            await self._sleep(wait)
            ask = models = [m for m in models if m not in self._missing] or models
        raise _final_error(busy_exc or last_exc, self.models)

    async def _ask(
        self,
        client: Any,
        models: list[str],
        system: str,
        contents: list,
        *,
        schema: type[BaseModel] | None,
        max_tokens: int,
        fast: bool,
        media: bool,
    ) -> tuple[tuple[Any, str] | None, Exception | None, bool]:
        """One pass over the models: ((answer, model), None, False), or (None, the error to show,
        whether any model was only busy, which waiting can fix; a busy error is shown before a
        missing model)."""
        from google.genai import errors, types

        last_exc: Exception | None = None
        busy_exc: Exception | None = None
        for model in models:
            if model in self._missing:
                continue
            thinking = _thinking_config(types, "low" if fast else self.thinking)
            attempt = 0
            while attempt < ATTEMPTS_PER_MODEL:
                config = types.GenerateContentConfig(
                    system_instruction=system,
                    max_output_tokens=max_tokens,
                    response_mime_type="application/json" if schema else None,
                    response_schema=schema,
                    thinking_config=thinking,
                    # Only text in it: an answer this late means the request is stuck, so ask the next model.
                    http_options=None if media else types.HttpOptions(timeout=TEXT_TIMEOUT_MS),
                )
                began = time.monotonic()
                try:
                    resp = await client.aio.models.generate_content(
                        model=model, contents=contents, config=config
                    )
                    self.last_model = model
                    # Shown in the server window, so slow answers can be traced to the model.
                    log.info("%s answered in %.1f s", model, time.monotonic() - began)
                    return (resp, model), None, False
                except errors.APIError as exc:
                    last_exc = exc
                    code = exc.code or 0
                    message = str(exc.message or exc).lower()
                    log.info("%s: error %s after %.1f s", model, code, time.monotonic() - began)
                    if code == 400 and thinking is not None and "think" in message:
                        thinking = None  # this model takes no thinking level; ask again without it
                        continue
                    if code in (401, 403) or "api key not valid" in message or "api_key_invalid" in message:
                        raise AIError(
                            "Gemini rejected the API key. Check GEMINI_API_KEY in backend/.env.", 503
                        ) from exc
                    busy = code in RETRY_CODES or code >= 500
                    if busy and attempt + 1 < ATTEMPTS_PER_MODEL:
                        await self._sleep(_backoff(attempt))
                        attempt += 1
                        continue
                    if busy:
                        busy_exc = exc
                    if code == 404:
                        self._missing.add(model)  # not asked again until the server restarts
                    log.warning("Gemini %s on %s: %s", code, model, message[:300])
                    break  # try the next model
                except Exception as exc:  # noqa: BLE001 - network trouble, timeouts
                    last_exc = exc
                    if "Timeout" in type(exc).__name__:
                        if media:
                            # a file waited ten minutes already; asking again would wait ten more
                            raise _final_error(exc, self.models) from exc
                        log.info("%s: no answer after %.0f s, asking the next model", model, time.monotonic() - began)
                        busy_exc = exc
                        break
                    if attempt + 1 < ATTEMPTS_PER_MODEL:
                        await self._sleep(_backoff(attempt))
                        attempt += 1
                        continue
                    break
        return None, busy_exc or last_exc, busy_exc is not None

    async def _more_models(self) -> list[str]:
        """Other flash models this key can use (newest first), found once with models.list."""
        if self._extra is None:
            self._extra = []
            try:
                found = []
                pager = await self._gemini().aio.models.list(config={"page_size": 200})
                async for m in pager:
                    name = (getattr(m, "name", "") or "").removeprefix("models/")
                    if "generateContent" in (getattr(m, "supported_actions", None) or []) and _general_flash(name):
                        found.append(name)
                self._extra = sorted({n for n in found if n not in self.models}, key=_newest_first)[:3]
                log.info("other Gemini models this key can use: %s", ", ".join(self._extra) or "none")
            except Exception as exc:  # noqa: BLE001 - only a way to find more models
                log.info("could not list Gemini models: %s: %s", type(exc).__name__, exc)
        return self._extra

    async def _upload(self, data: bytes, mime: str, name: str) -> Any:
        from google.genai import errors, types

        client = self._gemini()
        try:
            uploaded = await client.aio.files.upload(
                file=io.BytesIO(data),
                config=types.UploadFileConfig(mime_type=mime, display_name=name[:120]),
            )
            for _ in range(120):  # about four minutes
                if uploaded.state == types.FileState.FAILED:
                    raise AIError("Gemini could not read this file. Try MP3, WAV or PDF.", 422)
                if uploaded.state in (None, types.FileState.ACTIVE):
                    return uploaded
                await self._sleep(2)
                uploaded = await client.aio.files.get(name=uploaded.name)
        except errors.APIError as exc:
            raise _final_error(exc, self.models) from exc
        except AIError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _final_error(exc, self.models) from exc
        raise AIError("Gemini took too long to process the file. Try a shorter recording.", 504)


# ------------------------------------------------------------------ helpers


def _no_key_message(media: bool = False) -> str:
    if media:
        return "Reading photos and scanned PDFs needs Gemini. Add GEMINI_API_KEY to backend/.env and restart the server."
    return "No AI key is set. Add GEMINI_API_KEY (or GROQ_API_KEY) to backend/.env and restart the server."


def _together(failures: list[tuple[str, AIError]]) -> AIError:
    """One message when every AI failed: the first one's reason, then the other's."""
    if not failures:
        return AIError("The AI could not answer. Please try again.", 503)
    first_name, first = failures[0]
    others = [e for n, e in failures[1:] if n != first_name]
    if not others:
        return failures[-1][1]
    other = others[-1]
    label = "Groq" if first_name == "gemini" else "Gemini"
    message = f"{first.message} The backup, {label}, could not answer either: {other.message}"
    return AIError(message, first.status if first.status in BACKUP_ON else other.status)


def _thinking_config(types, level: str):  # noqa: ANN001, ANN202
    """None means: send nothing and let the model decide."""
    levels = {
        "minimal": types.ThinkingLevel.MINIMAL,
        "low": types.ThinkingLevel.LOW,
        "medium": types.ThinkingLevel.MEDIUM,
        "high": types.ThinkingLevel.HIGH,
    }
    return types.ThinkingConfig(thinking_level=levels[level]) if level in levels else None


def _levels_from(level: str) -> list[str | None]:
    """Thinking levels to try in order: the one asked for, then the next ones up, then none."""
    order = ["minimal", "low", "medium", "high"]
    if level not in order:
        return [None]
    return [*order[order.index(level): order.index(level) + 2], None]


def _chunk_text(chunk: Any) -> str:
    """The visible text in one streamed piece (thoughts and signatures left out). Not stripped:
    the spaces between pieces matter."""
    try:
        parts = chunk.candidates[0].content.parts or []
    except (AttributeError, IndexError, TypeError):
        return getattr(chunk, "text", None) or ""
    return "".join(p.text for p in parts if getattr(p, "text", None) and not getattr(p, "thought", False))


async def _first_text(stream: Any) -> tuple[str, Any]:
    """Read until the first words (models that think send empty pieces first)."""
    last = None
    async for chunk in stream:
        last = chunk
        text = _chunk_text(chunk)
        if text:
            return text, chunk
    return "", last


async def _close(stream: Any) -> None:
    try:
        if stream is not None:
            await stream.aclose()
    except Exception:  # noqa: BLE001 - it is being abandoned anyway
        pass


def _pieces(text: str, words: int = 3) -> list[str]:
    """Mock mode: the answer in small pieces, the way a stream arrives."""
    tokens = re.findall(r"\S+\s*", text)
    return ["".join(tokens[i : i + words]) for i in range(0, len(tokens), words)] or [text]



def _has_media(contents: list) -> bool:
    """Whether a request carries a file (audio, image, PDF) rather than only text."""
    from google.genai import types

    for item in contents:
        if isinstance(item, types.File):
            return True
        if isinstance(item, types.Part) and (item.inline_data is not None or item.file_data is not None):
            return True
    return False


def _general_flash(name: str) -> bool:
    """A flash model for ordinary text, not an image, speech, live, embedding or preview one."""
    skip = ("image", "tts", "audio", "live", "embed", "exp", "preview", "think", "learnlm", "8b", "native")
    return name.startswith("gemini-") and "flash" in name and not any(word in name for word in skip)


def _newest_first(name: str) -> tuple:
    found = re.match(r"gemini-(\d+)(?:\.(\d+))?", name)
    major, minor = (int(found.group(1)), int(found.group(2) or 0)) if found else (0, 0)
    return (-major, -minor, "lite" in name, name)

def _backoff(attempt: int) -> float:
    return 1.5 * (2**attempt) + random.uniform(0, 0.5)


def _response_text(resp: Any) -> str:
    try:
        return (resp.text or "").strip()
    except Exception:  # noqa: BLE001
        return ""


def _empty_reason(resp: Any) -> tuple[str, bool]:
    """Why an answer came back empty, and whether asking again could help."""
    feedback = getattr(resp, "prompt_feedback", None)
    if feedback is not None and getattr(feedback, "block_reason", None):
        return "Gemini declined to process this material. Try different material.", False
    candidates = getattr(resp, "candidates", None) or []
    reason = getattr(candidates[0], "finish_reason", None) if candidates else None
    reason = getattr(reason, "name", str(reason or ""))
    if reason in BLOCKED:
        return "Gemini declined to process this material. Try different material.", False
    if reason == "MAX_TOKENS":
        return "The answer was too long and got cut off. Try shorter material.", True
    return "Gemini returned an empty answer. Please try again.", True


def _strip_fences(raw: str) -> str:
    raw = raw.strip()
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[1] if "\n" in raw else ""
        raw = raw.rsplit("```", 1)[0]
    return raw.strip()


def _final_error(exc: Exception | None, models: list[str]) -> AIError:
    from google.genai import errors

    if isinstance(exc, errors.APIError):
        code = exc.code or 0
        if code == 429:
            return AIError(
                "Gemini's rate limit is reached for now. Wait a minute and try again.", 429
            )
        if code in RETRY_CODES or code >= 500:
            return AIError("Gemini is busy right now: Google has more requests than it can answer. Please try again in a few minutes.", 503)
        if code == 404:
            return AIError(
                "None of the configured Gemini models are available ("
                + ", ".join(models)
                + "). Set GEMINI_MODEL in backend/.env to a current model name.",
                502,
            )
        detail = (exc.message or str(exc)).strip()
        return AIError(f"Gemini could not process this request: {detail[:300]}", 422)

    name = type(exc).__name__ if exc else ""
    if "Timeout" in name:
        return AIError("Gemini took too long to answer. Please try again.", 504)
    if exc is not None:
        log.warning("Gemini unreachable: %s: %s", name, exc)
    return AIError("Could not reach Gemini. Check your internet connection and try again.", 503)
