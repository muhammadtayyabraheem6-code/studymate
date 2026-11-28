"""Shared route helpers: the AI dependency and owner-checked lookups (404 for other users' rows)."""

from __future__ import annotations

from fastapi import HTTPException, Request
from sqlalchemy.orm import Session

from ai import AI
from models import Course, Flashcard, Lesson, Topic, User


def get_ai(request: Request) -> AI:
    return request.app.state.ai


def owned_course(db: Session, user: User, course_id: int) -> Course:
    course = db.get(Course, course_id)
    if course is None or course.user_id != user.id:
        raise HTTPException(404, "Course not found.")
    return course


def owned_topic(db: Session, user: User, topic_id: int) -> Topic:
    topic = db.get(Topic, topic_id)
    if topic is None or db.get(Course, topic.course_id).user_id != user.id:
        raise HTTPException(404, "Topic not found.")
    return topic


def owned_lesson(db: Session, user: User, lesson_id: int) -> Lesson:
    lesson = db.get(Lesson, lesson_id)
    if lesson is None or lesson.user_id != user.id:
        raise HTTPException(404, "Lesson not found.")
    return lesson


def owned_card(db: Session, user: User, card_id: int) -> Flashcard:
    card = db.get(Flashcard, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(404, "Flashcard not found.")
    return card
