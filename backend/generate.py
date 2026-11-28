"""High-level AI tasks. Each function builds the prompt, calls the model and cleans the answer."""

from __future__ import annotations

import json
import logging
import re

import prompts as P
from ai import AI, AIError
from filing import keyword_filing

log = logging.getLogger("studymate.generate")

MAX_MATERIAL_CHARS = 200_000  # sent to the model for one lesson (about 65 pages)
NUMBER_PREFIX = re.compile(
    r"^\s*(?:(?:unit|module|part|week|weeks|lecture|chapter|topic)\s*[\d.\-–]+\s*[:.)\-–]?\s*|\d+[.)]\s+)",
    re.I,
)


def _clean_title(value: str, limit: int) -> str:
    value = str(value or "").strip().strip("\"'*#").strip()
    value = NUMBER_PREFIX.sub("", value).strip().strip("\"'*#").strip()
    return re.sub(r"\s+", " ", value)[:limit].strip()


# ---------------------------------------------------------------- outlines


def clean_outline(outline: P.Outline, max_units: int = 10, max_topics: int = 8) -> list[dict]:
    units, seen = [], set()
    for unit in outline.units[:max_units]:
        title = _clean_title(unit.title, 160)
        topics = []
        for t in unit.topics:
            t = _clean_title(t, 200)
            if t and t.lower() not in seen:
                seen.add(t.lower())
                topics.append(t)
        if title and topics:
            units.append({"title": title, "topics": topics[:max_topics]})
    if not units:
        raise AIError("Could not build an outline for this course. Please try again.")
    return units


async def outline_from_name(ai: AI, name: str, code: str | None = None) -> list[dict]:
    prompt = f"Course: {name}" + (f"\nCourse code: {code}" if code else "")
    out = await ai.structured("outline", P.OUTLINE_SYSTEM, [prompt], P.Outline, max_tokens=8192, patient=True)
    return clean_outline(out, max_units=6, max_topics=6)


async def outline_from_syllabus(ai: AI, name: str, syllabus: str) -> list[dict]:
    prompt = f"Course: {name}\n\n<syllabus>\n{syllabus[:60_000]}\n</syllabus>"
    out = await ai.structured("syllabus", P.SYLLABUS_SYSTEM, [prompt], P.Outline, max_tokens=8192, patient=True)
    return clean_outline(out, max_units=10, max_topics=8)


# -------------------------------------------------------------- study sets


def clean_study_set(s: P.StudySet) -> dict:
    notes = (s.notes or "").strip()
    if len(notes) < 40:
        raise AIError("The AI returned empty notes. Please try again.")

    cards, fronts = [], set()
    for c in s.flashcards:
        front, back = c.front.strip(), c.back.strip()
        if front and back and front.lower() not in fronts:
            fronts.add(front.lower())
            cards.append({"front": front[:600], "back": back[:1200]})

    quiz = []
    for q in s.quiz:
        options = [o.strip() for o in q.options if o and o.strip()]
        if q.question.strip() and 2 <= len(options) <= 6 and 0 <= q.answer_index < len(options):
            quiz.append(
                {
                    "question": q.question.strip(),
                    "options": options,
                    "answer_index": q.answer_index,
                    "explanation": (q.explanation or "").strip(),
                }
            )
    return {
        "title": _clean_title(s.title, 120),
        "notes": notes,
        "flashcards": cards[:20],
        "quiz": quiz[:10],
    }


async def study_set_from_topic(
    ai: AI, course: str, unit: str, topic: str, before: list[str], after: list[str]
) -> dict:
    prompt = (
        f"Course: {course}\nUnit: {unit}\nTopic: {topic}\n"
        f"Earlier topics: {'; '.join(before) or 'none'}\n"
        f"Later topics: {'; '.join(after) or 'none'}"
    )
    out = await ai.structured("study_set", P.TOPIC_SYSTEM, [prompt], P.StudySet, max_tokens=32768, patient=True)
    return clean_study_set(out)


async def study_set_from_material(
    ai: AI, material: str, source: str | None = None, course: str | None = None, topic: str | None = None
) -> dict:
    """source describes where the text came from, e.g. 'YouTube video "TCP explained"'. course and
    topic are given when the student chose them, so the notes follow that subject's way of teaching."""
    context = "".join(
        f"{label}: {value}\n" for label, value in (("Course", course), ("Topic", topic), ("Source", source)) if value
    )
    prompt = (f"{context}\n" if context else "") + f"<material>\n{material[:MAX_MATERIAL_CHARS]}\n</material>"
    out = await ai.structured("study_set", P.MATERIAL_SYSTEM, [prompt], P.StudySet, max_tokens=32768, patient=True)
    return clean_study_set(out)


# ------------------------------------------------------------------- filing


async def classify(ai: AI, excerpt: str, courses: list[dict]) -> tuple[int | None, int | None]:
    """courses: [{"id", "name", "topics": [{"id", "title"}]}]. Never raises for AI trouble:
    falls back to keyword matching so a lesson is still saved."""
    if not courses or not excerpt.strip():
        return None, None
    listing = json.dumps(courses, ensure_ascii=False)[:20_000]
    prompt = f"<courses>\n{listing}\n</courses>\n\n<excerpt>\n{excerpt[:4000]}\n</excerpt>"
    try:
        out = await ai.structured(
            "classify", P.CLASSIFY_SYSTEM, [prompt], P.Filing, max_tokens=2048, fast=True
        )
        course_id, topic_id = out.course_id, out.topic_id
    except AIError as exc:
        log.info("classifier failed (%s), using keyword filing", exc.message)
        course_id, topic_id = keyword_filing(excerpt, courses)

    course = next((c for c in courses if int(c["id"]) == course_id), None)
    if course is None:
        return None, None
    valid_topics = {int(t["id"]) for t in course.get("topics", [])}
    return int(course["id"]), (topic_id if topic_id in valid_topics else None)


# --------------------------------------------------------------- media text


async def transcribe(ai: AI, data: bytes, mime: str, name: str) -> str:
    """Gemini writes the lecture down; when it is busy, Groq's Whisper does (Urdu then comes out in
    Urdu script rather than Roman Urdu)."""
    out = await ai.audio_text(P.TRANSCRIBE_SYSTEM, "Transcribe this lecture.", data, mime, name)
    if out.strip().upper().startswith("NO_SPEECH"):
        raise AIError("No speech was found in this recording.", 422)
    return out


async def image_text(ai: AI, data: bytes, mime: str, name: str) -> str:
    async with ai.media(data, mime, name) as part:
        out = await ai.text(
            "image_text", P.IMAGE_TEXT_SYSTEM, [part, "Extract the text."], max_tokens=16384, patient=True
        )
    if out.strip().upper().startswith("NO_TEXT"):
        raise AIError("No readable text was found in this image.", 422)
    return out


async def scanned_pdf_text(ai: AI, data: bytes, name: str) -> str:
    async with ai.media(data, "application/pdf", name) as part:
        out = await ai.text(
            "pdf_text", P.PDF_TEXT_SYSTEM, [part, "Extract the text."], max_tokens=65536, patient=True
        )
    if out.strip().upper().startswith("NO_TEXT"):
        raise AIError("No readable text was found in this PDF.", 422)
    return out


# ---------------------------------------------------------------- explain


async def roman_urdu(ai: AI, material: str, *, snippet: bool = False, title: str = "") -> str:
    if snippet:
        prompt = (
            (f"The student is reading the lesson \"{title}\".\n" if title else "")
            + "Explain this part of their notes in Roman Urdu:\n\n"
            + f"<material>\n{material[:8000]}\n</material>"
        )
    else:
        prompt = f"Rewrite these study notes in Roman Urdu:\n\n<material>\n{material[:60_000]}\n</material>"
    return await ai.text("explain", P.ROMAN_URDU_SYSTEM, [prompt], max_tokens=32768, fast=snippet)


# -------------------------------------------------------------------- chat


def _chat_contents(history: list[dict], message: str) -> list[dict]:
    contents = [
        {"role": "user" if m["role"] == "user" else "model", "parts": [{"text": m["content"]}]}
        for m in history
    ]
    contents.append({"role": "user", "parts": [{"text": message}]})
    return contents


async def tutor(ai: AI, system: str, history: list[dict], message: str) -> str:
    return await ai.text("tutor", system, _chat_contents(history, message), max_tokens=8192, fast=True)


def tutor_stream(ai: AI, system: str, history: list[dict], message: str):  # noqa: ANN201
    """The tutor's answer as it is written. Minimal thinking, so the first words come quickly."""
    return ai.stream_text("tutor", system, _chat_contents(history, message), max_tokens=8192, thinking="minimal")
