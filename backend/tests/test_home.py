from __future__ import annotations

import json
from datetime import timedelta

from conftest import TCP_TEXT, make_course, make_lesson, topic_named
from models import Lesson, ReviewLog, utcnow


def test_home_for_a_new_student(client, auth):
    home = client.get("/api/home", headers=auth).json()
    assert home["user"]["name"] == "Ali Raza"
    assert home["totals"] == {
        "courses": 0, "lessons": 0, "topics_total": 0, "topics_covered": 0, "topics_done": 0,
        "quizzes_taken": 0, "quiz_accuracy": None,
    }
    assert home["resume"] is None and home["next_up"] is None and home["courses"] == []
    assert home["review"]["due_now"] == 0
    assert home["activity"]["streak_days"] == 0 and len(home["activity"]["week"]) == 7


def test_home_map_resume_and_next_up(client, app, auth, two_courses):
    networks, databases = two_courses
    for title in ("Network models and the OSI layers", "Physical layer and transmission media"):
        make_lesson(client, auth, source="topic", topic_id=topic_named(networks, title)["id"])
    db_lesson = make_lesson(client, auth, source="topic", topic_id=topic_named(databases, "Entity relationship diagrams")["id"])

    home = client.get("/api/home?tz_offset=300", headers=auth).json()
    assert home["totals"]["courses"] == 2 and home["totals"]["lessons"] == 3
    assert home["totals"]["topics_total"] == 9 and home["totals"]["topics_covered"] == 3

    maps = {c["name"]: c for c in home["courses"]}
    statuses = [t["status"] for t in maps["Computer Networks"]["topics"]]
    assert statuses == ["started", "started", "todo", "todo", "todo"]
    assert maps["Computer Networks"]["topics"][2]["unit_index"] == 1
    assert maps["Computer Networks"]["code"] == "CS-342"

    # Databases is 1/4 covered, Networks 2/5: the next topic comes from Databases
    assert home["next_up"]["course"]["id"] == databases["id"]
    assert home["next_up"]["topic"]["title"] == "Normalization and normal forms"

    # the most recently opened unfinished lesson is offered to resume
    assert home["resume"]["id"] == db_lesson["id"]
    first_networks = client.get("/api/lessons?course_id=%d&sort=recent" % networks["id"], headers=auth).json()["lessons"][-1]
    client.get(f"/api/lessons/{first_networks['id']}", headers=auth)
    assert client.get("/api/home", headers=auth).json()["resume"]["id"] == first_networks["id"]


def test_finished_lesson_marks_topic_done(client, app, auth, two_courses):
    networks, _ = two_courses
    tcp = topic_named(networks, "TCP three-way handshake")
    lesson = make_lesson(client, auth, source="topic", topic_id=tcp["id"])
    client.patch(f"/api/lessons/{lesson['id']}", headers=auth, json={"notes_read": True})
    for card in lesson["flashcards"]:
        client.post(f"/api/flashcards/{card['id']}/review", headers=auth, json={"grade": "good"})
    client.post(f"/api/lessons/{lesson['id']}/quiz-attempts", headers=auth, json={"answers": []})

    detail = client.get(f"/api/lessons/{lesson['id']}", headers=auth).json()["lesson"]
    assert detail["progress"]["done"] == 3
    home = client.get("/api/home", headers=auth).json()
    assert home["totals"]["topics_done"] == 1
    status = {t["title"]: t["status"] for t in home["courses"][0]["topics"]}
    assert status["TCP three-way handshake"] == "done"
    assert home["resume"] is None  # nothing unfinished


def test_streak_counts_consecutive_days(client, app, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    card_id = lesson["flashcards"][0]["id"]
    with app.state.Session() as db:
        now = utcnow()
        for days_ago in (1, 2, 3, 5):
            db.add(ReviewLog(card_id=card_id, user_id=1, grade="good", interval_days=1, reviewed_at=now - timedelta(days=days_ago)))
        db.get(Lesson, lesson["id"]).created_at = now - timedelta(days=1)  # nothing done today yet
        db.commit()

    activity = client.get("/api/home", headers=auth).json()["activity"]
    assert activity["active_today"] is False
    assert activity["streak_days"] == 3  # yesterday, 2 and 3 days ago; day 4 breaks it
    assert [d["reviews"] for d in activity["week"]] == [0, 1, 0, 1, 1, 1, 0]

    client.post(f"/api/flashcards/{card_id}/review", headers=auth, json={"grade": "good"})
    assert client.get("/api/home", headers=auth).json()["activity"]["streak_days"] == 4


def test_export_contains_everything(client, auth):
    course = make_course(client, auth, "Computer Networks", "Unit 1: Basics\nWeek 1: TCP three-way handshake")
    make_lesson(client, auth, source="text", text=TCP_TEXT)
    client.post("/api/chat", headers=auth, json={"message": "hello"})
    r = client.get("/api/export", headers=auth)
    assert r.status_code == 200
    assert "attachment" in r.headers["content-disposition"]
    data = json.loads(r.content)
    assert data["user"]["email"] == "ali@example.com"
    assert data["courses"][0]["id"] == course["id"] and data["courses"][0]["units"][0]["topics"]
    lesson = data["lessons"][0]
    assert lesson["source_text"] == TCP_TEXT and lesson["flashcards"] and "answer_index" in lesson["quiz"][0]
    assert [m["role"] for m in data["chat"]] == ["user", "model"]


def test_quiz_accuracy_uses_first_attempts_only(client, app, auth):
    from models import QuizQuestion

    a = make_lesson(client, auth, source="text", text=TCP_TEXT)
    b = make_lesson(client, auth, source="text", text=TCP_TEXT + " Ports identify applications.")
    with app.state.Session() as db:
        key = {q.id: q.answer_index for q in db.query(QuizQuestion).filter_by(lesson_id=a["id"])}
    perfect = [{"question_id": q, "choice": c} for q, c in key.items()]
    client.post(f"/api/lessons/{a['id']}/quiz-attempts", headers=auth, json={"answers": []})  # 0/5 first
    client.post(f"/api/lessons/{a['id']}/quiz-attempts", headers=auth, json={"answers": perfect})  # retake 5/5
    with app.state.Session() as db:
        key_b = {q.id: q.answer_index for q in db.query(QuizQuestion).filter_by(lesson_id=b["id"])}
    client.post(f"/api/lessons/{b['id']}/quiz-attempts", headers=auth, json={"answers": [{"question_id": q, "choice": c} for q, c in key_b.items()]})
    totals = client.get("/api/home", headers=auth).json()["totals"]
    assert totals["quizzes_taken"] == 2 and totals["quiz_accuracy"] == 50  # (0 + 5) / (5 + 5)
