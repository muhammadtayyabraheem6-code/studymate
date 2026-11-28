"""Spaced repetition: an SM-2 style scheduler with four buttons (again, hard, good, easy).

Intervals are whole days. "again" brings the card back in 10 minutes and resets its streak.
Hard < good < easy is guaranteed for every card state.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta

GRADES = ("again", "hard", "good", "easy")
START_EASE = 2.5
MIN_EASE = 1.3
MAX_EASE = 3.2
MAX_INTERVAL = 365
RELEARN_MINUTES = 10
MASTERED_DAYS = 7  # a card whose next gap is a week or more counts as mastered


@dataclass(frozen=True)
class CardState:
    ease: float = START_EASE
    interval_days: int = 0
    repetitions: int = 0
    lapses: int = 0


@dataclass(frozen=True)
class Result:
    state: CardState
    due_at: datetime


def _intervals(state: CardState) -> dict[str, int]:
    """Days until the next review for each passing grade."""
    if state.repetitions == 0:
        return {"hard": 1, "good": 1, "easy": 4}
    prev = max(1, state.interval_days)
    hard = max(prev + 1, math.ceil(prev * 1.2))
    good = max(hard + 1, math.ceil(prev * state.ease))
    easy = max(good + 1, math.ceil(prev * state.ease * 1.3))
    return {k: min(v, MAX_INTERVAL) for k, v in {"hard": hard, "good": good, "easy": easy}.items()}


def schedule(state: CardState, grade: str, now: datetime) -> Result:
    if grade not in GRADES:
        raise ValueError(f"grade must be one of {GRADES}")

    if grade == "again":
        new = CardState(
            ease=max(MIN_EASE, round(state.ease - 0.2, 2)),
            interval_days=0,
            repetitions=0,
            lapses=state.lapses + (1 if state.repetitions > 0 else 0),
        )
        return Result(new, now + timedelta(minutes=RELEARN_MINUTES))

    days = _intervals(state)[grade]
    ease = state.ease
    if grade == "hard":
        ease = max(MIN_EASE, round(ease - 0.15, 2))
    elif grade == "easy":
        ease = min(MAX_EASE, round(ease + 0.15, 2))
    new = CardState(ease=ease, interval_days=days, repetitions=state.repetitions + 1, lapses=state.lapses)
    return Result(new, now + timedelta(days=days))


def preview(state: CardState) -> dict[str, str]:
    """Labels for the four buttons, e.g. {"again": "10m", "good": "3d"}."""
    days = _intervals(state)
    return {"again": f"{RELEARN_MINUTES}m", **{k: _label(v) for k, v in days.items()}}


def _label(days: int) -> str:
    if days < 30:
        return f"{days}d"
    if days < 365:
        return f"{round(days / 30)}mo"
    return "1y"


def status(repetitions: int, interval_days: int, reviewed: bool) -> str:
    if not reviewed:
        return "new"
    if repetitions > 0 and interval_days >= MASTERED_DAYS:
        return "mastered"
    return "learning"
