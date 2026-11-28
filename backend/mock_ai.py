"""Deterministic stand-ins for Gemini, used only when AI_MODE=mock (tests and offline UI work).

Every answer is labelled as mock output so nobody mistakes it for a real AI answer.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass

from filing import keyword_filing

LABEL = "Mock AI (AI_MODE=mock)"


@dataclass
class MediaStub:
    size: int
    mime: str
    name: str


def _part_text(item) -> str:  # noqa: ANN001
    if isinstance(item, str):
        return item
    if isinstance(item, MediaStub):
        return f"[{item.mime}, {item.size} bytes, {item.name}]"
    if isinstance(item, dict):
        return "\n".join(_part_text(p) for p in item.get("parts", []) if p) if "parts" in item else str(
            item.get("text", "")
        )
    return str(getattr(item, "text", "") or "")


def prompt_text(contents: list) -> str:
    return "\n".join(t for t in (_part_text(c) for c in contents) if t)


def _between(text: str, tag: str) -> str:
    m = re.search(rf"<{tag}[^>]*>\n?(.*?)\n?</{tag}>", text, re.S)
    return m.group(1).strip() if m else ""


def _field(text: str, name: str) -> str:
    m = re.search(rf"^{name}:\s*(.+)$", text, re.M)
    return m.group(1).strip() if m else ""


def _sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[.!?])\s+|\n+", text)
    return [p.strip(" -•*#\t") for p in parts if len(p.strip(" -•*#\t")) > 12]


# ------------------------------------------------------------------ text tasks


def text(task: str, system: str, contents: list) -> str:
    prompt = prompt_text(contents)
    media = next((c for c in contents if isinstance(c, MediaStub)), None)

    if task == "transcribe":
        size = media.size if media else 0
        return (
            f"[{LABEL}] Transcript of a {size}-byte recording. In real mode Gemini writes the "
            "lecture here. Today we discussed how a TCP connection starts with the TCP three-way "
            "handshake: the client sends SYN, the server replies SYN-ACK, and the client sends ACK. "
            "After that, TCP gives both sides reliable delivery."
        )
    if task in ("image_text", "pdf_text"):
        return (
            f"[{LABEL}] Text read from {media.name if media else 'the file'} appears here in "
            "real mode. Normalization and normal forms: normalization removes redundancy from "
            "relational tables. First normal form requires atomic values; second normal form "
            "removes partial dependencies."
        )
    if task == "tutor":
        last = _part_text(contents[-1]) if contents else ""
        material = _between(system, "material") or _between(system, "course")
        scope = f"{len(material)} characters of your material" if material else "general knowledge"
        return f"**{LABEL}.** You asked: “{last[:200]}”. In real mode Gemini answers from {scope}."
    if task == "explain":
        body = _between(prompt, "material") or prompt
        lines = [ln for ln in body.splitlines() if ln.strip()][:6]
        return f"> {LABEL}: Roman Urdu explanation.\n\nAasan alfaaz mein:\n\n" + "\n".join(lines)
    return f"[{LABEL}] {task}"


# ------------------------------------------------------------ structured tasks


def structured(task: str, system: str, contents: list) -> dict:
    prompt = prompt_text(contents)
    if task == "outline":
        return _outline(_field(prompt, "Course") or "Course")
    if task == "syllabus":
        return _syllabus(_between(prompt, "syllabus"))
    if task == "study_set":
        return _study_set(prompt)
    if task == "classify":
        courses = json.loads(_between(prompt, "courses") or "[]")
        course_id, topic_id = keyword_filing(_between(prompt, "excerpt"), courses)
        return {"course_id": course_id, "topic_id": topic_id}
    raise ValueError(f"mock has no structured task {task!r}")


def _outline(name: str) -> dict:
    stages = [
        ("Foundations", ["What {n} is about", "Key terms in {n}", "History of {n}"]),
        ("Core ideas", ["Main models of {n}", "Core techniques in {n}", "Worked problems in {n}"]),
        ("Building blocks", ["Design choices in {n}", "Tools for {n}", "Common mistakes in {n}"]),
        ("Advanced topics", ["Performance in {n}", "Security in {n}", "Research directions in {n}"]),
        ("Revision and project", ["Project planning", "Exam revision", "Past paper practice"]),
    ]
    return {"units": [{"title": t, "topics": [x.format(n=name) for x in topics]} for t, topics in stages]}


SKIP = re.compile(r"grading|marks|assessment|textbook|reference|attendance|office hours|email|@", re.I)
UNIT_LINE = re.compile(r"^(unit|module|part|section)\s*\d*\s*[:.\-–]\s*(.+)$", re.I)
NUMBERING = re.compile(r"^(week|lecture|lec|wk)?\s*\d+\s*[:.)\-–]\s*", re.I)


def _syllabus(text: str) -> dict:
    lines = [raw.strip(" \t-•*") for raw in text.splitlines()]
    lines = [ln for ln in lines if ln and not SKIP.search(ln)]
    has_units = any(UNIT_LINE.match(ln) for ln in lines)
    units: list[dict] = []
    for line in lines:
        m = UNIT_LINE.match(line)
        if m:
            units.append({"title": m.group(2).strip(), "topics": []})
            continue
        if has_units and not units:
            continue  # a title line above the first unit, e.g. the course name
        topic = NUMBERING.sub("", line).strip()
        if not topic:
            continue
        if not units or len(units[-1]["topics"]) >= 8:
            units.append({"title": "Topics" if not units else "More topics", "topics": []})
        units[-1]["topics"].append(topic)
    return {"units": [u for u in units if u["topics"]]}


def _study_set(prompt: str) -> dict:
    topic = _field(prompt, "Topic")
    material = _between(prompt, "material")
    title = topic or " ".join(material.split()[:6]) or "Study notes"
    facts = _sentences(material) or [
        f"{title} is a topic in {_field(prompt, 'Course') or 'this course'}.",
        f"Real notes about {title} are written by Gemini when AI_MODE is not mock.",
    ]
    while len(facts) < 8:
        facts = facts + facts
    notes = (
        f"> {LABEL}. Real notes are generated by Gemini.\n\n"
        f"These notes cover **{title}**.\n\n"
        "## 🧠 Key points\n" + "\n".join(f"- {f}" for f in facts[:5]) + "\n\n"
        "## ✅ Quick recap\n" + "\n".join(f"- {f}" for f in facts[:3])
    )
    cards = [{"front": f"Point {i + 1} about {title}?", "back": f} for i, f in enumerate(facts[:8])]
    quiz = []
    for i in range(5):
        correct = facts[i]
        others = [f"Not stated in the material ({k})" for k in "abc"]
        options = others[:]
        options.insert(i % 4, correct)
        quiz.append(
            {
                "question": f"Which statement matches the material about {title}? ({i + 1})",
                "options": options,
                "answer_index": i % 4,
                "explanation": "It is taken directly from the material.",
            }
        )
    return {"title": title[:80], "notes": notes, "flashcards": cards, "quiz": quiz}
