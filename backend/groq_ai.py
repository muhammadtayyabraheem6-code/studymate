"""Groq: the backup when Gemini is busy, or the first choice when the admin page says so.

Groq runs open models very fast and speaks the OpenAI chat API, so plain httpx is enough. On the
free plan one model may use about 8,000 tokens a minute, and a single request bigger than that is
refused, so long material is shortened to fit (GROQ_TPM in .env). Lecture recordings are written
down by Whisper. Photos and scanned PDFs still need Gemini.
"""

from __future__ import annotations

import asyncio
import json
import logging
import random
import re
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass

from pydantic import BaseModel

from ai_errors import AIError
from config import Settings

log = logging.getLogger("studymate.groq")

# httpx is installed by requirements.txt. Without it StudyMate still starts; only Groq stays off.
try:
    import httpx
except ImportError:  # an environment made before Groq was added
    httpx = None
MISSING_HTTPX = "Groq needs the httpx package. In the backend folder run: pip install -r requirements.txt"

BASE_URL = "https://api.groq.com/openai/v1"
WHISPER_MODEL = "whisper-large-v3-turbo"
WHISPER_LIMIT = 25 * 1024 * 1024  # the largest recording the free plan takes
CHARS_PER_TOKEN = 3.2  # a careful guess: English runs near 4 characters a token, code and Urdu fewer
ATTEMPTS = 2  # per model, when Groq is busy or a rate limit clears soon
SHRINKS = 2  # times a request Groq found too big is made smaller and sent again
WAIT_S = 20.0  # a rate limit that clears within this is waited out (background work: 60 s)
# Tokens kept free for the answer (the rest of a request's room is the prompt), and the most asked for.
ANSWER = {
    "study_set": (4500, 9000),
    "outline": (1800, 4000),
    "syllabus": (2500, 5000),
    "classify": (500, 1200),
    "explain": (3500, 8000),
    "explain_part": (1200, 2500),
    "tutor": (1200, 3000),
    "check": (200, 400),
}
DEFAULT_ANSWER = (2000, 6000)
WRAPPED = re.compile(
    r"(<(material|course|lesson|source|syllabus|excerpt|courses)\b[^>]*>\n?)(.*?)(\n?</\2>)", re.S
)
CUT_NOTE = "\n[... the rest was left out here: it was too long for Groq's free plan ...]"
AUDIO_EXT = {
    "audio/webm": "webm", "video/webm": "webm", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp3": "mp3",
    "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/mp4": "m4a", "audio/m4a": "m4a",
    "audio/x-m4a": "m4a", "audio/flac": "flac", "video/mp4": "mp4",
}


@dataclass
class _Tries:
    """One model's attempts within a request."""

    attempt: int = 0
    shrinks: int = 0


class Groq:
    def __init__(self, settings: Settings, *, transport: httpx.AsyncBaseTransport | None = None, sleep=asyncio.sleep):
        self.key = settings.groq_api_key
        self.models = list(dict.fromkeys([settings.groq_model, *settings.groq_fallbacks]))
        self.tpm = max(2000, settings.groq_tpm)  # lowered when Groq names a smaller limit
        self.last_model: str | None = None
        self._transport = transport  # tests answer requests here instead of Groq
        self._sleep = sleep
        self._client: httpx.AsyncClient | None = None
        self._missing: set[str] = set()  # models Groq says are gone, skipped until the server restarts
        self._plain: set[str] = set()  # models that refused the reasoning settings
        if self.key and httpx is None:
            log.warning(MISSING_HTTPX)

    # ------------------------------------------------------------------ info

    @property
    def problem(self) -> str | None:
        """Why Groq cannot be used although its key is set."""
        return MISSING_HTTPX if self.key and httpx is None else None

    @property
    def ready(self) -> bool:
        return bool(self.key) and httpx is not None

    def status(self) -> dict:
        return {
            "key_set": bool(self.key),
            "ready": self.ready,
            "problem": self.problem,
            "model": self.models[0],
            "fallbacks": self.models[1:],
            "tpm": self.tpm,
            "whisper": WHISPER_MODEL,
        }

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                base_url=BASE_URL,
                headers={"Authorization": f"Bearer {self.key}"},
                timeout=httpx.Timeout(180.0, connect=20.0),
                transport=self._transport,
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    def _order(self) -> list[str]:
        return [m for m in self.models if m not in self._missing] or list(self.models)

    # ---------------------------------------------------------------- public

    async def complete(
        self,
        task: str,
        system: str,
        contents: list,
        *,
        max_tokens: int,
        schema: type[BaseModel] | None = None,
        fast: bool = False,
        patient: bool = False,
    ) -> tuple[str, str, bool]:
        """One answer: (text, model, whether the input had to be shortened to fit)."""
        if schema is not None:
            system += json_rule(schema)
        messages = to_messages(system, contents)
        kind = "explain_part" if task == "explain" and fast else task
        need, cap = ANSWER.get(kind, DEFAULT_ANSWER)
        need = min(need, max_tokens)
        # A whole lesson rewritten in Roman Urdu is saved, and half of one would stay half.
        may_cut = kind != "explain"
        scale = 1.0  # grows when Groq counts more tokens than we guessed
        last: AIError | None = None
        for model in self._order():
            tries = _Tries()
            while True:
                room = int(self.tpm * 0.92)
                sent, cut = fit(messages, room, need, scale, may_cut)
                answer = max(256, min(max_tokens, cap, room - tokens(sent, scale)))
                body = self._body(model, sent, answer, json_mode=schema is not None)
                began = time.monotonic()
                try:
                    r = await self._http().post("/chat/completions", json=body)
                except httpx.TimeoutException:
                    last = AIError("Groq took too long to answer. Please try again.", 504)
                    break
                except httpx.HTTPError as exc:
                    log.info("groq %s: %s", model, type(exc).__name__)
                    last = AIError("Could not reach Groq. Check your internet connection and try again.", 503)
                    if tries.attempt + 1 < ATTEMPTS:
                        tries.attempt += 1
                        await self._sleep(_backoff(tries.attempt))
                        continue
                    break
                if r.status_code == 200:
                    choice = ((_json(r) or {}).get("choices") or [{}])[0]
                    text = clean((choice.get("message") or {}).get("content") or "")
                    if choice.get("finish_reason") == "length" and (schema is not None or kind == "explain"):
                        # Cut off: a JSON answer or a saved rewrite is no use half written.
                        if may_cut and answer < cap and tries.shrinks < SHRINKS:
                            tries.shrinks += 1
                            need = min(cap, int(answer * 1.5))
                            continue
                        last = AIError("Groq's answer was too long and got cut off. Try shorter material.", 502)
                        break
                    if not text:
                        last = AIError("Groq returned an empty answer. Please try again.", 502)
                        if tries.attempt + 1 < ATTEMPTS:
                            tries.attempt += 1
                            continue
                        break
                    self.last_model = model
                    log.info("groq %s answered in %.1f s", model, time.monotonic() - began)
                    return text, model, cut
                step, last, scale = await self._after_error(
                    r, model, tries, patient=patient, may_cut=may_cut, scale=scale, sent=sent, answer=answer
                )
                if step == "next":
                    break
        raise last or AIError("Groq could not answer. Please try again.", 503)

    async def stream(self, task: str, system: str, contents: list, *, max_tokens: int) -> AsyncIterator[str]:
        """The answer piece by piece (the tutor chat). Until the first words arrive it retries and
        moves to the next model like complete(); after that a failure ends the answer with an error."""
        messages = to_messages(system, contents)
        need, cap = ANSWER.get(task, DEFAULT_ANSWER)
        need = min(need, max_tokens)
        scale = 1.0
        last: AIError | None = None
        for model in self._order():
            tries = _Tries()
            while True:
                room = int(self.tpm * 0.92)
                sent, _cut = fit(messages, room, need, scale, True)
                answer = max(256, min(max_tokens, cap, room - tokens(sent, scale)))
                body = self._body(model, sent, answer, json_mode=False, stream=True)
                began = time.monotonic()
                written = 0
                step = ""
                try:
                    async with self._http().stream("POST", "/chat/completions", json=body) as r:
                        if r.status_code == 200:
                            async for piece in _pieces(r):
                                written += len(piece)
                                yield piece
                        else:
                            await r.aread()
                            step, last, scale = await self._after_error(
                                r, model, tries, patient=False, may_cut=True, scale=scale, sent=sent, answer=answer
                            )
                except AIError:
                    raise
                except httpx.TimeoutException as exc:
                    if written:
                        raise AIError("Groq stopped in the middle of the answer. Please ask again.", 504) from exc
                    last = AIError("Groq took too long to answer. Please try again.", 504)
                    break
                except httpx.HTTPError as exc:
                    if written:
                        raise AIError("Groq stopped in the middle of the answer. Please ask again.", 504) from exc
                    last = AIError("Could not reach Groq. Check your internet connection and try again.", 503)
                    if tries.attempt + 1 < ATTEMPTS:
                        tries.attempt += 1
                        await self._sleep(_backoff(tries.attempt))
                        continue
                    break
                if step == "":
                    if not written:
                        raise AIError("Groq sent an empty answer. Please ask again.", 502)
                    self.last_model = model
                    log.info("groq %s wrote %d characters in %.1f s", model, written, time.monotonic() - began)
                    return
                if step == "next":
                    break
        raise last or AIError("Groq could not answer. Please try again.", 503)

    async def transcribe(self, data: bytes, mime: str, name: str) -> tuple[str, str]:
        """A recording written down by Whisper: (text, model). "NO_SPEECH" when it heard nothing."""
        if len(data) > WHISPER_LIMIT:
            raise AIError(
                "This recording is over 25 MB, which is more than Groq's free plan takes. Gemini can read it "
                "when it is less busy.",
                503,
            )
        ext = AUDIO_EXT.get((mime or "").split(";")[0].strip().lower())
        stem = (name or "lecture").rsplit(".", 1)[0][:80] or "lecture"
        filename = f"{stem}.{ext}" if ext else (name or "lecture.webm")
        last: AIError | None = None
        for attempt in range(ATTEMPTS + 1):
            began = time.monotonic()
            try:
                r = await self._http().post(
                    "/audio/transcriptions",
                    files={"file": (filename, data, mime or "application/octet-stream")},
                    data={"model": WHISPER_MODEL, "response_format": "json", "temperature": "0"},
                    timeout=httpx.Timeout(600.0, connect=20.0),
                )
            except httpx.TimeoutException as exc:
                raise AIError("Groq took too long to write down the recording. Please try again.", 504) from exc
            except httpx.HTTPError:
                last = AIError("Could not reach Groq. Check your internet connection and try again.", 503)
                await self._sleep(_backoff(attempt))
                continue
            if r.status_code == 200:
                text = str((_json(r) or {}).get("text") or "").strip()
                self.last_model = WHISPER_MODEL
                log.info("groq %s wrote down %d characters in %.1f s", WHISPER_MODEL, len(text), time.monotonic() - began)
                return (text or "NO_SPEECH"), WHISPER_MODEL
            step, last, _ = await self._after_error(
                r, WHISPER_MODEL, _Tries(attempt=attempt), patient=True, may_cut=False, scale=1.0, sent=[], answer=0
            )
            if step == "next":
                break
        raise last or AIError("Groq could not write down the recording. Please try again.", 503)

    # -------------------------------------------------------------- internals

    def _body(self, model: str, messages: list[dict], answer: int, *, json_mode: bool, stream: bool = False) -> dict:
        body: dict = {"model": model, "messages": messages, "max_completion_tokens": answer}
        if json_mode:
            body["response_format"] = {"type": "json_object"}
            body["temperature"] = 0.5
        if stream:
            body["stream"] = True
        if model not in self._plain:
            # Think briefly and keep the thinking out of the answer.
            if model.startswith("openai/gpt-oss"):
                body["reasoning_effort"] = "low"
                body["include_reasoning"] = False
            elif model.startswith("qwen/"):
                body["reasoning_format"] = "hidden"
        return body

    async def _after_error(
        self,
        r: httpx.Response,
        model: str,
        tries: _Tries,
        *,
        patient: bool,
        may_cut: bool,
        scale: float,
        sent: list[dict],
        answer: int,
    ) -> tuple[str, AIError, float]:
        """After an error answer: ("again" | "next", the error to show if nothing works, scale).
        Raises when asking again cannot help (a wrong key, a request Groq cannot do)."""
        problem = error_text(r)
        low = problem.lower()
        status = r.status_code
        log.info("groq %s: error %s: %s", model, status, problem[:200])
        if status in (401, 403):
            raise AIError("Groq rejected the API key. Check GROQ_API_KEY in backend/.env.", 503)
        if status == 400 and "reasoning" in low and model not in self._plain:
            self._plain.add(model)  # this model takes no reasoning settings; ask again without them
            return "again", AIError("Groq could not answer. Please try again.", 503), scale
        if status == 404 or "decommissioned" in low or "does not exist" in low or "model_not_found" in low:
            self._missing.add(model)
            return "next", AIError(
                f"The Groq model {model} is not available. Set GROQ_MODEL in backend/.env to a current model.", 502
            ), scale
        if status == 413 or (status == 429 and "too large" in low):
            limit, asked = _sizes(problem)
            if limit:
                self.tpm = min(self.tpm, limit)
            if asked and asked > answer:
                scale *= max(1.15, (asked - answer) / max(1, tokens(sent, scale)))
            else:
                scale *= 1.3
            error = AIError(
                "This is too long for Groq's free plan, so it needs Gemini. Please try again when Gemini is less busy.",
                503,
            )
            if not may_cut or tries.shrinks >= SHRINKS:
                return "next", error, scale
            tries.shrinks += 1
            return "again", error, scale
        if status == 429:
            daily = "per day" in low or "(tpd)" in low or "(rpd)" in low or "(asd)" in low
            error = AIError(
                "Groq's free limit for today is used up. It starts again within a day."
                if daily
                else "Groq's free limit for this minute is used up. Please try again in a minute.",
                429,
            )
            wait = _retry_after(r)
            if not daily and wait is not None and wait <= (60.0 if patient else WAIT_S) and tries.attempt < ATTEMPTS:
                tries.attempt += 1
                await self._sleep(wait + 0.5)
                return "again", error, scale
            return "next", error, scale  # the next model has limits of its own
        if status == 400 and "json_validate_failed" in low:
            error = AIError("Groq returned an incomplete answer. Please try again.", 502)
            if tries.attempt + 1 < ATTEMPTS:
                tries.attempt += 1
                return "again", error, scale
            return "next", error, scale
        if status >= 500 or status == 498:
            error = AIError("Groq is busy right now. Please try again in a few minutes.", 503)
            if tries.attempt + 1 < ATTEMPTS:
                tries.attempt += 1
                await self._sleep(_backoff(tries.attempt))
                return "again", error, scale
            return "next", error, scale
        raise AIError(f"Groq could not process this request: {problem[:240]}", 422)


# ------------------------------------------------------------------ helpers


def to_messages(system: str, contents: list) -> list[dict]:
    """Gemini-style contents as chat messages: plain text joins into one student message, chat turns
    keep their roles. A file cannot go to Groq."""
    messages = [{"role": "system", "content": system}] if system else []
    loose: list[str] = []
    for item in contents:
        if isinstance(item, str):
            loose.append(item)
        elif isinstance(item, dict) and isinstance(item.get("parts"), list):
            texts = [p.get("text") for p in item["parts"] if isinstance(p, dict)]
            if len(texts) != len(item["parts"]) or any(t is None for t in texts):
                raise AIError("This needs Gemini: Groq cannot read files.", 503)
            role = "assistant" if item.get("role") == "model" else "user"
            messages.append({"role": role, "content": "\n".join(texts)})
        elif isinstance(getattr(item, "text", None), str) and item.text and not (
            getattr(item, "inline_data", None) or getattr(item, "file_data", None)
        ):
            loose.append(item.text)
        else:
            raise AIError("This needs Gemini: Groq cannot read files.", 503)
    if loose:
        messages.append({"role": "user", "content": "\n\n".join(loose)})
    return messages


def json_rule(schema: type[BaseModel]) -> str:
    shape = json.dumps(schema.model_json_schema(), ensure_ascii=False, separators=(",", ":"))
    return (
        "\n\nAnswer with one JSON object and nothing else: no markdown fences and no comments. "
        f"It must follow this JSON Schema:\n{shape}"
    )


def tokens(messages: list[dict], scale: float = 1.0) -> int:
    """A cautious guess at how many tokens Groq will count."""
    chars = sum(len(m["content"]) + 16 for m in messages)
    return int(chars / CHARS_PER_TOKEN * scale) + 16


def fit(messages: list[dict], room: int, need: int, scale: float, may_cut: bool) -> tuple[list[dict], bool]:
    """The messages, made short enough to leave `need` tokens for the answer: (messages, shortened)."""
    if tokens(messages, scale) + need <= room:
        return messages, False
    if not may_cut:
        raise AIError(
            "This is too long for Groq's free plan, so it needs Gemini. Please try again when Gemini is less busy.",
            503,
        )
    chars = int((room - need - 16) * CHARS_PER_TOKEN / scale) - 16 * len(messages)
    return shorten(messages, max(600, chars)), True


def shorten(messages: list[dict], max_chars: int) -> list[dict]:
    """Cut the biggest wrapped block first (the material, a course's lessons), then the oldest chat
    turns, and only then the end of the longest message."""
    out = [dict(m) for m in messages]
    for _ in range(12):
        excess = sum(len(m["content"]) for m in out) - max_chars
        if excess <= 0:
            break
        best = None
        for i, m in enumerate(out):
            for block in WRAPPED.finditer(m["content"]):
                size = len(block.group(3))
                if size > 200 and (best is None or size > best[2]):
                    best = (i, block, size)
        if best is not None:
            i, block, size = best
            keep = max(0, size - excess - len(CUT_NOTE))
            text = out[i]["content"]
            out[i]["content"] = text[: block.start(3)] + block.group(3)[:keep] + CUT_NOTE + text[block.end(3) :]
            continue
        turns = [i for i, m in enumerate(out) if m["role"] in ("user", "assistant")]
        if len(turns) > 1:
            del out[turns[0]]
            continue
        i = max(range(len(out)), key=lambda k: len(out[k]["content"]))
        text = out[i]["content"]
        out[i]["content"] = text[: max(0, len(text) - excess - len(CUT_NOTE))] + CUT_NOTE
    return out


def clean(text: str) -> str:
    """The answer without any thinking a model left in it."""
    return re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()


def error_text(r: httpx.Response) -> str:
    data = _json(r)
    if isinstance(data, dict):
        err = data.get("error")
        if isinstance(err, dict):
            parts = [str(err.get("message") or ""), str(err.get("code") or ""), str(err.get("type") or "")]
            return " ".join(p for p in parts if p).strip() or f"HTTP {r.status_code}"
        if isinstance(err, str):
            return err
    try:
        return (r.text or "").strip()[:500] or f"HTTP {r.status_code}"
    except Exception:  # noqa: BLE001 - a streamed body that was not read
        return f"HTTP {r.status_code}"


def _json(r: httpx.Response):  # noqa: ANN202
    try:
        return r.json()
    except Exception:  # noqa: BLE001
        return None


def _sizes(problem: str) -> tuple[int | None, int | None]:
    """Groq names its limit and what it counted: "Limit 8000, Requested 9935"."""
    found = re.search(r"limit\D{0,3}(\d+)\D{1,6}requested\D{0,3}(\d+)", problem, re.I)
    return (int(found.group(1)), int(found.group(2))) if found else (None, None)


def _retry_after(r: httpx.Response) -> float | None:
    value = r.headers.get("retry-after")
    try:
        return float(value) if value is not None else None
    except ValueError:
        return None


def _backoff(attempt: int) -> float:
    return 1.0 * (2**attempt) + random.uniform(0, 0.5)


async def _pieces(r: httpx.Response) -> AsyncIterator[str]:
    """The text pieces of a streamed answer (server-sent events)."""
    async for line in r.aiter_lines():
        if not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if payload == "[DONE]":
            return
        try:
            chunk = json.loads(payload)
        except json.JSONDecodeError:
            continue
        if isinstance(chunk, dict) and chunk.get("error"):
            message = chunk["error"].get("message") if isinstance(chunk["error"], dict) else str(chunk["error"])
            raise AIError(f"Groq stopped in the middle of the answer: {str(message)[:200]}", 502)
        choices = (chunk.get("choices") or []) if isinstance(chunk, dict) else []
        delta = (choices[0].get("delta") or {}) if choices else {}
        piece = delta.get("content")
        if piece:
            yield piece
