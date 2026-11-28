"""Tables. Every row that belongs to a student carries user_id so queries stay scoped."""

from __future__ import annotations

import json
from datetime import datetime, timezone

from sqlalchemy import ForeignKey, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from db import Base


def utcnow() -> datetime:
    """Naive UTC. SQLite has no time zones, so everything is stored as UTC and sent with a Z."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class User(Base):
    __tablename__ = "users"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    email: Mapped[str] = mapped_column(String(254), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    xp: Mapped[int] = mapped_column(default=0)
    # Bumped on password change: every token issued before that stops working.
    token_version: Mapped[int] = mapped_column(default=0)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    # Set by an admin: a blocked account cannot log in, and its tokens stop working.
    blocked_at: Mapped[datetime | None]
    # The last time the account used the app (kept to within a few minutes), for the admin page.
    last_seen_at: Mapped[datetime | None]


class Course(Base):
    __tablename__ = "courses"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    code: Mapped[str | None] = mapped_column(String(24))
    color: Mapped[str] = mapped_column(String(16), default="blue")
    position: Mapped[int] = mapped_column(default=0)
    # ai = generated from the name, syllabus = parsed from pasted text, manual, empty
    outline_source: Mapped[str] = mapped_column(String(12), default="empty")
    created_at: Mapped[datetime] = mapped_column(default=utcnow)

    units: Mapped[list[Unit]] = relationship(
        back_populates="course", cascade="all, delete-orphan", order_by="Unit.position"
    )

    def ordered_topics(self) -> list[Topic]:
        return [t for u in self.units for t in u.topics]


class Unit(Base):
    __tablename__ = "units"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    course_id: Mapped[int] = mapped_column(ForeignKey("courses.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(160))
    position: Mapped[int] = mapped_column(default=0)

    course: Mapped[Course] = relationship(back_populates="units")
    topics: Mapped[list[Topic]] = relationship(
        back_populates="unit", cascade="all, delete-orphan", order_by="Topic.position"
    )


class Topic(Base):
    __tablename__ = "topics"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    unit_id: Mapped[int] = mapped_column(ForeignKey("units.id", ondelete="CASCADE"), index=True)
    course_id: Mapped[int] = mapped_column(ForeignKey("courses.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    position: Mapped[int] = mapped_column(default=0)

    unit: Mapped[Unit] = relationship(back_populates="topics")


class Lesson(Base):
    __tablename__ = "lessons"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    course_id: Mapped[int | None] = mapped_column(
        ForeignKey("courses.id", ondelete="SET NULL"), index=True
    )
    topic_id: Mapped[int | None] = mapped_column(
        ForeignKey("topics.id", ondelete="SET NULL"), index=True
    )
    title: Mapped[str] = mapped_column(String(200))
    # topic | text | file | image | youtube | audio | lecture
    source_type: Mapped[str] = mapped_column(String(16))
    source_name: Mapped[str | None] = mapped_column(String(300))
    source_url: Mapped[str | None] = mapped_column(String(500))
    source_text: Mapped[str] = mapped_column(Text, default="")
    notes_md: Mapped[str] = mapped_column(Text, default="")
    notes_roman_urdu: Mapped[str | None] = mapped_column(Text)
    # who chose the course/topic: "you", "ai", or None when unfiled
    filed_by: Mapped[str | None] = mapped_column(String(8))
    notes_read_at: Mapped[datetime | None]
    cards_done_at: Mapped[datetime | None]
    quiz_done_at: Mapped[datetime | None]
    quiz_best: Mapped[int | None]
    last_opened_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=utcnow)

    flashcards: Mapped[list[Flashcard]] = relationship(
        back_populates="lesson", cascade="all, delete-orphan", order_by="Flashcard.position"
    )
    questions: Mapped[list[QuizQuestion]] = relationship(
        back_populates="lesson", cascade="all, delete-orphan", order_by="QuizQuestion.position"
    )

    @property
    def steps_done(self) -> int:
        return sum(x is not None for x in (self.notes_read_at, self.cards_done_at, self.quiz_done_at))


class Flashcard(Base):
    __tablename__ = "flashcards"
    __table_args__ = (Index("ix_flashcards_user_due", "user_id", "due_at"), {"sqlite_autoincrement": True})

    id: Mapped[int] = mapped_column(primary_key=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    front: Mapped[str] = mapped_column(Text)
    back: Mapped[str] = mapped_column(Text)
    position: Mapped[int] = mapped_column(default=0)
    # spaced repetition state (see srs.py)
    ease: Mapped[float] = mapped_column(default=2.5)
    interval_days: Mapped[int] = mapped_column(default=0)
    repetitions: Mapped[int] = mapped_column(default=0)
    lapses: Mapped[int] = mapped_column(default=0)
    due_at: Mapped[datetime] = mapped_column(default=utcnow)
    last_reviewed_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=utcnow)

    lesson: Mapped[Lesson] = relationship(back_populates="flashcards")


class ReviewLog(Base):
    __tablename__ = "review_logs"
    __table_args__ = (Index("ix_review_logs_user_time", "user_id", "reviewed_at"), {"sqlite_autoincrement": True})

    id: Mapped[int] = mapped_column(primary_key=True)
    card_id: Mapped[int] = mapped_column(ForeignKey("flashcards.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    grade: Mapped[str] = mapped_column(String(8))
    interval_days: Mapped[int] = mapped_column(default=0)
    was_due: Mapped[bool] = mapped_column(default=True)
    reviewed_at: Mapped[datetime] = mapped_column(default=utcnow)


class QuizQuestion(Base):
    __tablename__ = "quiz_questions"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"), index=True)
    question: Mapped[str] = mapped_column(Text)
    options_json: Mapped[str] = mapped_column(Text)
    answer_index: Mapped[int]
    explanation: Mapped[str] = mapped_column(Text, default="")
    position: Mapped[int] = mapped_column(default=0)

    lesson: Mapped[Lesson] = relationship(back_populates="questions")

    @property
    def options(self) -> list[str]:
        return json.loads(self.options_json)


class QuizAttempt(Base):
    __tablename__ = "quiz_attempts"
    __table_args__ = (Index("ix_quiz_attempts_user_time", "user_id", "created_at"), {"sqlite_autoincrement": True})

    id: Mapped[int] = mapped_column(primary_key=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    score: Mapped[int]
    total: Mapped[int]
    answers_json: Mapped[str] = mapped_column(Text, default="[]")
    xp_gained: Mapped[int] = mapped_column(default=0)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class ChatMessage(Base):
    __tablename__ = "chat_messages"
    __table_args__ = (Index("ix_chat_scope", "user_id", "course_id", "lesson_id", "id"), {"sqlite_autoincrement": True})

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    course_id: Mapped[int | None] = mapped_column(ForeignKey("courses.id", ondelete="CASCADE"))
    lesson_id: Mapped[int | None] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"))
    role: Mapped[str] = mapped_column(String(12))  # user | model
    content: Mapped[str] = mapped_column(Text)
    sources_json: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class Job(Base):
    """Slow AI work done in the background: a lesson, or a course outline. The page that asked for it
    gets the job at once and checks on it; the student can leave and come back."""

    __tablename__ = "jobs"
    __table_args__ = (Index("ix_jobs_user_status", "user_id", "status"), {"sqlite_autoincrement": True})

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(12))  # lesson | outline
    status: Mapped[str] = mapped_column(String(10), default="working")  # working | done | failed
    title: Mapped[str] = mapped_column(String(200))  # what is being made, in the student's words
    source: Mapped[str] = mapped_column(String(16), default="")  # topic, text, youtube, file, image, audio, lecture
    course_id: Mapped[int | None] = mapped_column(ForeignKey("courses.id", ondelete="SET NULL"))
    topic_id: Mapped[int | None] = mapped_column(ForeignKey("topics.id", ondelete="SET NULL"))
    lesson_id: Mapped[int | None] = mapped_column(ForeignKey("lessons.id", ondelete="SET NULL"))
    error: Mapped[str | None] = mapped_column(Text)
    notice: Mapped[str | None] = mapped_column(Text)
    seen: Mapped[bool] = mapped_column(default=False)  # the student has dismissed the result
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    finished_at: Mapped[datetime | None]


class AICall(Base):
    """One request to an AI model: who asked, for what, which model answered and how long it took.
    Only the admin page reads these."""

    __tablename__ = "ai_calls"
    __table_args__ = (Index("ix_ai_calls_at", "at"), Index("ix_ai_calls_user_at", "user_id", "at"), {"sqlite_autoincrement": True})

    id: Mapped[int] = mapped_column(primary_key=True)
    # Kept when the account is deleted, so the totals stay right. None: the landing page's demo.
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    # study_set, outline, syllabus, classify, transcribe, image_text, pdf_text, explain, tutor, check
    task: Mapped[str] = mapped_column(String(16))
    provider: Mapped[str] = mapped_column(String(8))  # gemini | groq | mock
    model: Mapped[str] = mapped_column(String(80), default="")
    ok: Mapped[bool] = mapped_column(default=True)
    backup: Mapped[bool] = mapped_column(default=False)  # asked because the first choice could not answer
    shortened: Mapped[bool] = mapped_column(default=False)  # long input was cut to fit Groq's free plan
    seconds: Mapped[float] = mapped_column(default=0.0)
    error: Mapped[str | None] = mapped_column(String(300))
    at: Mapped[datetime] = mapped_column(default=utcnow)


class AppSetting(Base):
    """A choice made on the admin page that must survive a restart, such as which AI to ask first."""

    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    value: Mapped[str] = mapped_column(String(200))
