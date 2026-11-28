from __future__ import annotations

from datetime import datetime, timedelta

import pytest

import extract
import generate
import prompts as P
import srs
import youtube
from ai import AIError
from config import Settings
from filing import keyword_filing

NOW = datetime(2026, 11, 8, 10, 0, 0)


# ------------------------------------------------------------------ srs


def test_new_card_intervals():
    s = srs.CardState()
    assert srs.schedule(s, "hard", NOW).state.interval_days == 1
    assert srs.schedule(s, "good", NOW).state.interval_days == 1
    assert srs.schedule(s, "easy", NOW).state.interval_days == 4
    again = srs.schedule(s, "again", NOW)
    assert again.due_at == NOW + timedelta(minutes=10) and again.state.lapses == 0


def test_intervals_grow_and_stay_ordered():
    state = srs.CardState()
    seen = []
    for _ in range(8):
        r = srs.schedule(state, "good", NOW)
        seen.append(r.state.interval_days)
        state = r.state
    assert seen == sorted(seen) and seen[-1] > 30
    for reps, interval, ease in [(1, 1, 2.5), (2, 3, 1.3), (5, 40, 3.2), (9, 300, 2.5)]:
        st = srs.CardState(ease=ease, interval_days=interval, repetitions=reps)
        hard, good, easy = (srs.schedule(st, g, NOW).state.interval_days for g in ("hard", "good", "easy"))
        assert hard <= good <= easy <= srs.MAX_INTERVAL
        if easy < srs.MAX_INTERVAL:  # below the one-year cap the buttons never collapse
            assert hard < good < easy


def test_ease_bounds_and_lapses():
    st = srs.CardState(ease=1.35, interval_days=10, repetitions=3)
    after = srs.schedule(st, "again", NOW).state
    assert after.ease == srs.MIN_EASE and after.repetitions == 0 and after.lapses == 1
    st = srs.CardState(ease=3.15, interval_days=10, repetitions=3)
    assert srs.schedule(st, "easy", NOW).state.ease == srs.MAX_EASE
    with pytest.raises(ValueError):
        srs.schedule(st, "great", NOW)


def test_status_and_preview_labels():
    assert srs.status(0, 0, False) == "new"
    assert srs.status(0, 0, True) == "learning"
    assert srs.status(3, 6, True) == "learning"
    assert srs.status(3, 7, True) == "mastered"
    assert srs.preview(srs.CardState(interval_days=40, repetitions=4)) == {
        "again": "10m", "hard": "2mo", "good": "3mo", "easy": "4mo",
    }


# --------------------------------------------------------------- filing


COURSES = [
    {"id": 1, "name": "Computer Networks", "topics": [{"id": 11, "title": "TCP three-way handshake"}, {"id": 12, "title": "Routing algorithms"}]},
    {"id": 2, "name": "Database Systems", "topics": [{"id": 21, "title": "Normalization and normal forms"}]},
]


def test_keyword_filing_picks_course_and_topic():
    assert keyword_filing("Dijkstra routing algorithms compute shortest paths between routers. Routing tables...", COURSES) == (1, 12)
    assert keyword_filing("Third normal form removes transitive dependency; normalization of a database", COURSES) == (2, 21)
    assert keyword_filing("Photosynthesis in plants", COURSES) == (0, 0)
    assert keyword_filing("", COURSES) == (0, 0)


def test_keyword_filing_course_without_topic_match():
    assert keyword_filing("Computer networks connect computers. Networks share data over links.", COURSES) == (1, 0)


# --------------------------------------------------------------- extract


@pytest.mark.parametrize(
    "name,ctype,expected",
    [
        ("lecture.webm", "audio/webm;codecs=opus", ("audio", "audio/webm")),
        ("Recording.M4A", "audio/x-m4a", ("audio", "audio/mp4")),
        ("blob", "audio/mpeg", ("audio", "audio/mp3")),
        ("rec.ogg", None, ("audio", "audio/ogg")),
        ("photo.JPG", "image/jpeg", ("image", "image/jpeg")),
        ("slides.pptx", None, ("document", None)),
        ("notes.md", None, ("text", None)),
        ("data", "text/csv", ("text", None)),
    ],
)
def test_kind_of(name, ctype, expected):
    assert extract.kind_of(name, ctype) == expected


def test_kind_of_rejects_unknown_types():
    with pytest.raises(extract.ExtractError):
        extract.kind_of("movie.mkv", "video/x-matroska")


def test_decode_text_handles_bom_and_legacy_encodings():
    assert extract.decode_text("﻿Salaam".encode("utf-8")) == "Salaam"
    assert extract.decode_text("café".encode("utf-16")) == "café"
    assert extract.decode_text("naïve".encode("cp1252")) == "naïve"


# ------------------------------------------------------------- cleaning


def test_clean_outline_strips_numbering_and_duplicates():
    outline = P.Outline(
        units=[
            P.OutlineUnit(title="Unit 1: Foundations", topics=["Week 1: Intro to OS", "1. Processes", "processes", " "]),
            P.OutlineUnit(title="Module 2 - Memory", topics=["Lecture 4: Paging", "3D page tables"]),
            P.OutlineUnit(title="Empty", topics=[]),
        ]
    )
    assert generate.clean_outline(outline) == [
        {"title": "Foundations", "topics": ["Intro to OS", "Processes"]},
        {"title": "Memory", "topics": ["Paging", "3D page tables"]},
    ]
    with pytest.raises(AIError):
        generate.clean_outline(P.Outline(units=[]))


def test_clean_study_set_drops_broken_items():
    s = P.StudySet(
        title='"Unit 2: TCP basics"',
        notes="## 🧠 Core idea\nTCP is a reliable, connection-oriented transport protocol.",
        flashcards=[P.Card(front="What is TCP?", back="A protocol"), P.Card(front="what is tcp?", back="dup"), P.Card(front="", back="x")],
        quiz=[
            P.QuizItem(question="Q1", options=["a", "b", "c", "d"], answer_index=2, explanation="because"),
            P.QuizItem(question="Q2", options=["a", "b"], answer_index=5, explanation=""),
            P.QuizItem(question="Q3", options=["only one"], answer_index=0, explanation=""),
        ],
    )
    out = generate.clean_study_set(s)
    assert out["title"] == "TCP basics"
    assert [c["front"] for c in out["flashcards"]] == ["What is TCP?"]
    assert [q["question"] for q in out["quiz"]] == ["Q1"]
    with pytest.raises(AIError):
        generate.clean_study_set(P.StudySet(title="x", notes="short", flashcards=[], quiz=[]))


# -------------------------------------------------------------- youtube


@pytest.mark.parametrize(
    "url",
    [
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://youtu.be/dQw4w9WgXcQ?si=abc",
        "https://www.youtube.com/shorts/dQw4w9WgXcQ",
        "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share",
        "https://m.youtube.com/watch?app=desktop&v=dQw4w9WgXcQ&t=10s",
        "dQw4w9WgXcQ",
    ],
)
def test_video_id(url):
    assert youtube.video_id(url) == "dQw4w9WgXcQ"


def test_video_id_rejects_other_links():
    with pytest.raises(youtube.YouTubeError):
        youtube.video_id("https://example.com/video")


def test_youtube_errors_are_explained():
    RequestBlocked = type("RequestBlocked", (Exception,), {})
    TranscriptsDisabled = type("TranscriptsDisabled", (Exception,), {})
    NoTranscriptFound = type("NoTranscriptFound", (Exception,), {})
    assert "blocking" in youtube.explain(RequestBlocked("x"))
    assert "turned off captions" in youtube.explain(TranscriptsDisabled("x"))
    assert "no captions" in youtube.explain(NoTranscriptFound("x"))


# --------------------------------------------------------------- config


def test_settings_from_env(monkeypatch, tmp_path):
    monkeypatch.setenv("GEMINI_API_KEY", " key-123 ")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.5-flash")
    monkeypatch.setenv("GEMINI_FALLBACK_MODELS", "a, b,,")
    monkeypatch.setenv("AI_MODE", "MOCK")
    monkeypatch.setenv("JWT_SECRET", "s" * 40)
    monkeypatch.setenv("PORT", "not-a-number")
    monkeypatch.setenv("GEMINI_THINKING", " Medium ")
    s = Settings.from_env()
    assert s.gemini_thinking == "medium"
    assert s.gemini_api_key == "key-123" and s.gemini_model == "gemini-3.5-flash"
    assert s.gemini_fallbacks == ["a", "b"] and s.ai_mode == "mock" and s.port == 8000
    monkeypatch.setenv("GEMINI_FALLBACK_MODELS", "")
    assert Settings.from_env().gemini_fallbacks == []


def test_lesson_rules_teach_each_subject_its_own_way():
    rules = P.STUDY_SET_RULES
    # code only for programming, or when the material has code
    assert "Code appears only under the first rule, or when the student's material itself contains code." in rules
    # mathematics: solved examples step by step, no code
    assert '"## ✏️ Solved examples"' in rules and "Mathematics and statistics" in rules
    # diagrams only where words are not enough
    assert "Never draw one for a definition, a list, a formula or a calculation" in rules
    assert P.STUDY_SET_RULES in P.TOPIC_SYSTEM and P.STUDY_SET_RULES in P.MATERIAL_SYSTEM


class PromptCatcher:
    """Stands in for the AI and keeps what it was asked."""

    def __init__(self):
        self.prompts: list[str] = []

    async def structured(self, task, system, contents, schema, **kw):  # noqa: ANN001, ANN003, ANN201
        self.prompts.append(contents[0])
        return P.StudySet(title="T", notes="Some notes that are long enough to keep.", flashcards=[], quiz=[])


def test_material_prompt_names_the_course_the_student_chose():
    import asyncio

    ai = PromptCatcher()
    asyncio.run(generate.study_set_from_material(ai, "Find P(A|B) when ...", "file \"week3.pdf\"", course="Probability and Statistics", topic="Conditional probability"))
    asyncio.run(generate.study_set_from_material(ai, "Some material text here."))
    first, second = ai.prompts
    assert first.startswith("Course: Probability and Statistics\nTopic: Conditional probability\nSource: file")
    assert second.startswith("<material>")
