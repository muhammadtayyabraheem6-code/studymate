from __future__ import annotations

from datetime import timedelta

from conftest import TCP_TEXT, make_lesson, signup, topic_named
from models import Flashcard, utcnow


def correct_answers(app, lesson_id: int) -> dict[int, int]:
    from models import QuizQuestion

    with app.state.Session() as db:
        return {q.id: q.answer_index for q in db.query(QuizQuestion).filter_by(lesson_id=lesson_id)}


def answers(mapping: dict[int, int], wrong: int = 0) -> list[dict]:
    out = []
    for i, (qid, idx) in enumerate(mapping.items()):
        choice = (idx + 1) % 4 if i < wrong else idx
        out.append({"question_id": qid, "choice": choice})
    return out


def test_quiz_is_graded_on_the_server_and_xp_cannot_be_farmed(client, app, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    key = correct_answers(app, lesson["id"])
    url = f"/api/lessons/{lesson['id']}/quiz-attempts"

    r = client.post(url, headers=auth, json={"answers": answers(key, wrong=2)})
    assert r.status_code == 201, r.text
    first = r.json()
    assert first["score"] == 3 and first["total"] == 5 and first["percent"] == 60
    assert first["first_attempt"] is True and first["xp_gained"] == 30  # 3 correct, not perfect
    assert [x["correct"] for x in first["results"]] == [False, False, True, True, True]
    assert all("explanation" in x and "correct_index" in x for x in first["results"])
    assert first["progress"]["quiz"] is True and first["user"]["xp"] == 30

    again = client.post(url, headers=auth, json={"answers": answers(key, wrong=2)}).json()
    assert again["xp_gained"] == 0 and again["best"] == 3  # same score earns nothing

    perfect = client.post(url, headers=auth, json={"answers": answers(key)}).json()
    assert perfect["score"] == 5 and perfect["xp_gained"] == 20  # only the 2 new correct answers
    assert perfect["user"]["xp"] == 50 and perfect["best"] == 5

    worse = client.post(url, headers=auth, json={"answers": []}).json()
    assert worse["score"] == 0 and worse["xp_gained"] == 0 and worse["best"] == 5


def test_perfect_first_attempt_bonus(client, app, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    key = correct_answers(app, lesson["id"])
    r = client.post(f"/api/lessons/{lesson['id']}/quiz-attempts", headers=auth, json={"answers": answers(key)})
    assert r.json()["xp_gained"] == 5 * 10 + 20
    assert r.json()["user"]["level"] == 1 and r.json()["user"]["level_xp"] == 70


def test_due_queue_review_and_lesson_progress(client, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    queue = client.get("/api/review/due", headers=auth).json()
    assert queue["total"] == len(lesson["flashcards"])
    card = queue["cards"][0]
    assert card["lesson"] == {"id": lesson["id"], "title": lesson["title"]}
    assert card["buttons"] == {"again": "10m", "hard": "1d", "good": "1d", "easy": "4d"}

    r = client.post(f"/api/flashcards/{card['id']}/review", headers=auth, json={"grade": "good"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["card"]["interval_days"] == 1 and body["card"]["status"] == "learning"
    assert body["card"]["due"] is False and body["xp_gained"] == 2
    assert body["due_now"] == queue["total"] - 1
    assert body["lesson_progress"]["cards"] is False

    # reviewing it again before it is due still reschedules it, but gives no XP
    early = client.post(f"/api/flashcards/{card['id']}/review", headers=auth, json={"grade": "good"}).json()
    assert early["xp_gained"] == 0 and early["card"]["interval_days"] == 3

    for other in client.get("/api/review/due", headers=auth).json()["cards"]:
        last = client.post(f"/api/flashcards/{other['id']}/review", headers=auth, json={"grade": "easy"}).json()
    assert last["lesson_progress"]["cards"] is True
    assert client.get("/api/review/due", headers=auth).json()["total"] == 0


def test_again_brings_the_card_back_in_ten_minutes(client, app, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    card_id = lesson["flashcards"][0]["id"]
    client.post(f"/api/flashcards/{card_id}/review", headers=auth, json={"grade": "good"})
    with app.state.Session() as db:  # pretend a day passed
        card = db.get(Flashcard, card_id)
        card.due_at = utcnow() - timedelta(minutes=1)
        db.commit()

    r = client.post(f"/api/flashcards/{card_id}/review", headers=auth, json={"grade": "again"}).json()
    assert r["card"]["interval_days"] == 0 and r["card"]["lapses"] == 1 and r["xp_gained"] == 2
    with app.state.Session() as db:
        card = db.get(Flashcard, card_id)
        minutes = (card.due_at - utcnow()).total_seconds() / 60
        assert 9 < minutes <= 10 and card.ease == 2.3

    bad = client.post(f"/api/flashcards/{card_id}/review", headers=auth, json={"grade": "perfect"})
    assert bad.status_code == 422


def test_filters_on_the_due_queue(client, auth, two_courses):
    networks, databases = two_courses
    make_lesson(client, auth, source="topic", topic_id=topic_named(networks, "TCP three-way handshake")["id"])
    db_lesson = make_lesson(client, auth, source="topic", topic_id=topic_named(databases, "SQL joins and subqueries")["id"])
    total = client.get("/api/review/due", headers=auth).json()["total"]
    only_db = client.get(f"/api/review/due?course_id={databases['id']}", headers=auth).json()
    assert 0 < only_db["total"] < total
    assert {c["course"]["id"] for c in only_db["cards"]} == {databases["id"]}
    only_lesson = client.get(f"/api/review/due?lesson_id={db_lesson['id']}&limit=3", headers=auth).json()
    assert only_lesson["total"] == len(db_lesson["flashcards"]) and len(only_lesson["cards"]) == 3


def test_edit_add_and_delete_cards(client, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    card_id = lesson["flashcards"][0]["id"]
    r = client.patch(f"/api/flashcards/{card_id}", headers=auth, json={"front": "What does SYN mean?", "back": "Synchronize"})
    assert r.json()["card"]["front"] == "What does SYN mean?"

    r = client.post(f"/api/lessons/{lesson['id']}/flashcards", headers=auth, json={"front": "Port of HTTPS?", "back": "443"})
    assert r.status_code == 201 and r.json()["card"]["status"] == "new"
    new_id = r.json()["card"]["id"]
    detail = client.get(f"/api/lessons/{lesson['id']}", headers=auth).json()["lesson"]
    assert detail["flashcards"][-1]["id"] == new_id

    assert client.delete(f"/api/flashcards/{new_id}", headers=auth).json() == {"deleted": True}
    assert client.delete(f"/api/flashcards/{new_id}", headers=auth).status_code == 404


def test_cards_are_private(client, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    card_id = lesson["flashcards"][0]["id"]
    other = signup(client, email="other@example.com")
    assert client.post(f"/api/flashcards/{card_id}/review", headers=other, json={"grade": "good"}).status_code == 404
    assert client.patch(f"/api/flashcards/{card_id}", headers=other, json={"front": "x"}).status_code == 404
    assert client.get(f"/api/review/due?lesson_id={lesson['id']}", headers=other).status_code == 404
    assert client.get("/api/review/due", headers=other).json()["total"] == 0
    key = {q["id"]: 0 for q in lesson["quiz"]}
    r = client.post(f"/api/lessons/{lesson['id']}/quiz-attempts", headers=other, json={"answers": answers(key)})
    assert r.status_code == 404


def test_review_summary_counts(client, app, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    cards = lesson["flashcards"]
    client.post(f"/api/flashcards/{cards[0]['id']}/review", headers=auth, json={"grade": "easy"})  # 4 days
    client.post(f"/api/flashcards/{cards[1]['id']}/review", headers=auth, json={"grade": "good"})  # 1 day
    with app.state.Session() as db:  # one card that has been learned for a long time
        card = db.get(Flashcard, cards[2]["id"])
        card.repetitions, card.interval_days, card.last_reviewed_at = 4, 30, utcnow()
        card.due_at = utcnow() + timedelta(days=30)
        db.commit()

    s = client.get("/api/review/summary?tz_offset=300", headers=auth).json()
    n = len(cards)
    assert s["total"] == n and s["due_now"] == n - 3
    assert s["new"] == n - 3 and s["learning"] == 2 and s["mastered"] == 1
    assert s["reviewed_today"] == 2 and s["streak_days"] == 1 and s["active_today"] is True
    assert len(s["upcoming"]) == 7 and sum(d["count"] for d in s["upcoming"]) == 2
    assert s["by_course"] == [{"course_id": None, "name": None, "color": None, "due": n - 3}]
    assert s["week"][-1]["reviews"] == 2 and s["week"][-1]["lessons"] == 1
