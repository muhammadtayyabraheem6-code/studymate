"""Keyword filing: picks a course and topic by word overlap.

Used when the AI classifier fails, and as the classifier in mock mode.
"""

from __future__ import annotations

import re
from collections import Counter

STOP = set(
    """
    about above after again against all also and any are because been before being below between
    both but can cannot could did does doing down during each few for from further had has have
    having her here hers herself him himself his how into its itself just more most must not now
    off once only other our ours out over own same she should some such than that the their theirs
    them then there these they this those through too under until upon very was were what when
    where which while who whom why will with would you your yours introduction intro basics basic
    part unit week lecture chapter topic topics overview course using use used one two three
    """.split()
)
WORD = re.compile(r"[a-z0-9][a-z0-9+#]*")


def words(text: str) -> list[str]:
    return [w for w in WORD.findall(text.lower()) if len(w) > 2 and w not in STOP]


def keyword_filing(excerpt: str, courses: list[dict]) -> tuple[int, int]:
    """courses: [{"id", "name", "topics": [{"id", "title"}]}]. Returns (course_id, topic_id), 0 = none."""
    counts = Counter(words(excerpt))
    if not counts or not courses:
        return 0, 0

    best = (0.0, 0, 0)  # score, course_id, topic_id
    for course in courses:
        name_score = sum(min(counts[w], 5) for w in set(words(course.get("name", "")))) * 2.0
        topic_best = (0.0, 0)
        topic_total = 0.0
        for topic in course.get("topics", []):
            vocab = set(words(topic.get("title", "")))
            if not vocab:
                continue
            score = sum(min(counts[w], 3) for w in vocab) / (len(vocab) ** 0.5)
            topic_total += score
            if score > topic_best[0]:
                topic_best = (score, int(topic["id"]))
        score = name_score + topic_total
        if score > best[0]:
            best = (score, int(course["id"]), topic_best[1] if topic_best[0] >= 1.0 else 0)

    if best[0] < 2.0:
        return 0, 0
    return best[1], best[2]
