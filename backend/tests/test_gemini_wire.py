"""The real google-genai SDK against a local fake Gemini server.

No key and no internet: this checks that our configs serialize into the request Gemini
expects, that its answers parse back, and that retries, fallbacks and the resumable
Files API upload work through the actual SDK code.
"""

from __future__ import annotations

import asyncio
import base64
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from google import genai
from google.genai import types

import generate
from ai import INLINE_LIMIT, AI, AIError
from config import Settings

STUDY_SET = {
    "title": "TCP handshake",
    "notes": "## 🧠 Core idea\nTCP opens a connection with SYN, SYN-ACK and ACK before any data moves.",
    "flashcards": [{"front": "First TCP flag sent?", "back": "SYN"}],
    "quiz": [{"question": "Which comes second?", "options": ["SYN", "SYN-ACK", "ACK", "FIN"], "answer_index": 1, "explanation": "The server answers SYN-ACK."}],
}


def model_path(model: str) -> str:
    """The SDK picks the API version (v1 in google-genai 3.x, v1beta before), so match either."""
    return rf"/v1(beta)?/models/{re.escape(model)}:generateContent"


def field(d: dict, camel: str):  # noqa: ANN201
    """The SDK writes some keys in camelCase and some in snake_case; Gemini accepts both."""
    snake = re.sub(r"(?<!^)(?=[A-Z])", "_", camel).lower()
    return d[camel] if camel in d else d[snake]


def candidate(text: str) -> dict:
    return {"candidates": [{"content": {"role": "model", "parts": [{"text": text}]}, "finishReason": "STOP"}]}


class FakeGemini:
    def __init__(self):
        self.requests: list[dict] = []
        self.script: list[tuple[int, dict]] = []  # responses for generateContent, in order
        self.uploaded = b""
        self.file_polls = 0
        self.deleted: list[str] = []
        self.clients: list[genai.Client] = []
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def _handler(self):  # noqa: ANN202
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):  # noqa: ANN002
                pass

            def _send(self, status: int, body: dict, headers: dict | None = None) -> None:
                raw = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(raw)

            def do_POST(self):  # noqa: N802
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                command = self.headers.get("X-Goog-Upload-Command", "")
                if self.path.startswith("/upload/") and command == "start":
                    fake.requests.append({"path": self.path, "upload_start": json.loads(body or b"{}")})
                    return self._send(200, {}, {"X-Goog-Upload-URL": f"{fake.url}/upload-session/1", "X-Goog-Upload-Status": "active"})
                if self.path.startswith("/upload-session/"):
                    fake.uploaded += body
                    if "finalize" in command:
                        file = {"name": "files/lecture1", "state": "PROCESSING", "mimeType": "audio/webm", "uri": f"{fake.url}/v1beta/files/lecture1"}
                        return self._send(200, {"file": file}, {"X-Goog-Upload-Status": "final"})
                    return self._send(200, {}, {"X-Goog-Upload-Status": "active"})
                fake.requests.append({"path": self.path, "key": self.headers.get("x-goog-api-key"), "json": json.loads(body)})
                status, payload = fake.script.pop(0)
                return self._send(status, payload)

            def do_GET(self):  # noqa: N802
                fake.file_polls += 1
                state = "ACTIVE" if fake.file_polls >= 2 else "PROCESSING"
                return self._send(200, {"name": "files/lecture1", "state": state, "mimeType": "audio/webm", "uri": f"{fake.url}/v1beta/files/lecture1"})

            def do_DELETE(self):  # noqa: N802
                fake.deleted.append(self.path)
                return self._send(200, {})

        return Handler

    def ai(self, **settings) -> AI:
        client = genai.Client(api_key="test-key", http_options=types.HttpOptions(base_url=self.url))
        self.clients.append(client)

        async def no_sleep(_seconds: float) -> None:
            return None

        base = {"gemini_model": "gemini-3.8-flash", "gemini_fallbacks": ["gemini-flash-latest"], **settings}
        return AI(Settings(**base), client=client, sleep=no_sleep)

    def run(self, coro):  # noqa: ANN001, ANN201
        """Run a coroutine and close the SDK's HTTP connections in the same event loop."""

        async def main():  # noqa: ANN202
            try:
                return await coro
            finally:
                for client in self.clients:
                    await client.aio.aclose()
                self.clients.clear()

        return asyncio.run(main())


@pytest.fixture
def gemini():
    fake = FakeGemini()
    yield fake
    fake.server.shutdown()
    fake.server.server_close()


def test_study_set_request_and_parsed_answer(gemini):
    gemini.script = [(200, candidate(json.dumps(STUDY_SET)))]
    out = gemini.run(generate.study_set_from_material(gemini.ai(), "The TCP handshake uses SYN, SYN-ACK and ACK.", "TCP"))
    assert out["title"] == "TCP handshake" and out["quiz"][0]["answer_index"] == 1

    req = gemini.requests[0]
    assert re.fullmatch(model_path("gemini-3.8-flash"), req["path"])
    assert req["key"] == "test-key"
    body = req["json"]
    assert "STUDY_SET_RULES" not in json.dumps(body) and "StudyMate" in body["systemInstruction"]["parts"][0]["text"]
    cfg = body["generationConfig"]
    assert cfg["responseMimeType"] == "application/json" and cfg["maxOutputTokens"] == 32768
    schema = cfg.get("responseSchema") or cfg.get("responseJsonSchema")
    assert schema and "flashcards" in json.dumps(schema)
    assert field(field(cfg, "thinkingConfig"), "thinkingLevel") == "LOW"  # fast answers by default
    assert "<material>" in body["contents"][0]["parts"][0]["text"]


def test_chat_history_roles_and_fast_thinking(gemini):
    gemini.script = [(200, candidate("SYN matlab synchronize."))]
    history = [{"role": "user", "content": "Hi"}, {"role": "model", "content": "Hello!"}]
    answer = gemini.run(generate.tutor(gemini.ai(), "You are a tutor.", history, "SYN kya hai?"))
    assert answer == "SYN matlab synchronize."
    body = gemini.requests[0]["json"]
    assert [c["role"] for c in body["contents"]] == ["user", "model", "user"]
    assert body["contents"][-1]["parts"][0]["text"] == "SYN kya hai?"
    thinking = field(field(body, "generationConfig"), "thinkingConfig")
    assert field(thinking, "thinkingLevel") == "LOW"


def test_retry_then_fallback_through_the_sdk(gemini):
    busy = {"error": {"code": 503, "message": "The model is overloaded.", "status": "UNAVAILABLE"}}
    missing = {"error": {"code": 404, "message": "models/gemini-3.8-flash is not found", "status": "NOT_FOUND"}}
    gemini.script = [(503, busy), (404, missing), (200, candidate("ok from fallback"))]
    ai = gemini.ai()
    assert gemini.run(ai.text("t", "sys", ["hi"])) == "ok from fallback"
    paths = [r["path"] for r in gemini.requests]
    expected = ["gemini-3.8-flash", "gemini-3.8-flash", "gemini-flash-latest"]
    assert len(paths) == 3 and all(re.fullmatch(model_path(m), p) for m, p in zip(expected, paths, strict=True))
    assert ai.last_model == "gemini-flash-latest"


def test_bad_key_message_through_the_sdk(gemini):
    bad = {"error": {"code": 400, "message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT"}}
    gemini.script = [(400, bad)]
    with pytest.raises(AIError) as exc:
        gemini.run(gemini.ai().text("t", "sys", ["hi"]))
    assert "GEMINI_API_KEY" in exc.value.message and len(gemini.requests) == 1


def test_small_recording_is_sent_inline(gemini):
    gemini.script = [(200, candidate("Aaj hum TCP handshake parhenge."))]
    audio = b"\x1aE\xdf\xa3" + b"\x00" * 2000
    text = gemini.run(generate.transcribe(gemini.ai(), audio, "audio/webm", "lecture.webm"))
    assert text.startswith("Aaj hum")
    part = gemini.requests[0]["json"]["contents"][0]["parts"][0]
    inline = field(part, "inlineData")
    assert field(inline, "mimeType") == "audio/webm"
    assert base64.b64decode(inline["data"]) == audio


def test_long_recording_uses_resumable_upload(gemini):
    gemini.script = [(200, candidate("A very long lecture transcript."))]
    audio = b"\x01" * (INLINE_LIMIT + 1024)
    text = gemini.run(generate.transcribe(gemini.ai(), audio, "audio/webm", "long-lecture.webm"))
    assert text == "A very long lecture transcript."
    assert gemini.uploaded == audio  # every byte arrived, across chunks
    assert gemini.file_polls >= 1  # waited for PROCESSING to become ACTIVE
    generate_call = next(r for r in gemini.requests if r["path"].endswith(":generateContent"))
    file_part = generate_call["json"]["contents"][0]["parts"][0]
    file_data = field(file_part, "fileData")
    assert field(file_data, "fileUri").endswith("/files/lecture1")
    assert field(file_data, "mimeType") == "audio/webm"
    assert len(gemini.deleted) == 1 and gemini.deleted[0].endswith("/files/lecture1")
