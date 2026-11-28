from __future__ import annotations

from conftest import TCP_TEXT, make_course, make_lesson, signup, topic_named


def test_lesson_chat_keeps_its_own_history(client, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    r = client.post("/api/chat", headers=auth, json={"message": "SYN ka matlab kya hai?", "lesson_id": lesson["id"]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["scope"] == "lesson"
    assert body["sources"] == [{"lesson_id": lesson["id"], "title": lesson["title"]}]
    assert body["question"]["role"] == "user" and body["reply"]["role"] == "model"
    assert "characters of your material" in body["reply"]["content"]

    client.post("/api/chat", headers=auth, json={"message": "And ACK?", "lesson_id": lesson["id"]})
    client.post("/api/chat", headers=auth, json={"message": "general question"})
    history = client.get(f"/api/chat/history?lesson_id={lesson['id']}", headers=auth).json()["messages"]
    assert [m["role"] for m in history] == ["user", "model", "user", "model"]
    assert history[0]["content"] == "SYN ka matlab kya hai?"
    assert history[1]["sources"][0]["lesson_id"] == lesson["id"]
    general = client.get("/api/chat/history", headers=auth).json()["messages"]
    assert [m["content"] for m in general if m["role"] == "user"] == ["general question"]

    cleared = client.request("DELETE", f"/api/chat/history?lesson_id={lesson['id']}", headers=auth).json()
    assert cleared == {"deleted": 4}
    assert client.get("/api/chat/history", headers=auth).json()["messages"] != []


def test_course_chat_reads_every_lesson_in_the_course(client, auth, two_courses):
    networks, databases = two_courses
    first = make_lesson(client, auth, source="topic", topic_id=topic_named(networks, "UDP and port numbers")["id"])
    second = make_lesson(client, auth, source="text", text=TCP_TEXT)  # auto-filed into networks
    make_lesson(client, auth, source="topic", topic_id=topic_named(databases, "SQL joins and subqueries")["id"])

    r = client.post("/api/chat", headers=auth, json={"message": "Compare TCP and UDP", "course_id": networks["id"]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["scope"] == "course" and body["notice"] is None
    # sources follow the outline order: TCP (week 3) comes before UDP (week 4)
    assert [s["lesson_id"] for s in body["sources"]] == [second["id"], first["id"]]


def test_course_chat_without_lessons_says_so(client, auth):
    course = make_course(client, auth, "Discrete Mathematics", generate=False)
    body = client.post("/api/chat", headers=auth, json={"message": "What is a set?", "course_id": course["id"]}).json()
    assert body["sources"] == [] and "no lessons yet" in body["notice"]


def test_chat_validation_and_privacy(client, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    course = make_course(client, auth, "Networks", generate=False)
    both = {"message": "hi", "lesson_id": lesson["id"], "course_id": course["id"]}
    assert client.post("/api/chat", headers=auth, json=both).status_code == 422
    assert client.post("/api/chat", headers=auth, json={"message": "   "}).status_code == 422
    assert client.post("/api/chat", headers=auth, json={"message": ""}).status_code == 422

    other = signup(client, email="other@example.com")
    assert client.post("/api/chat", headers=other, json={"message": "hi", "lesson_id": lesson["id"]}).status_code == 404
    assert client.get(f"/api/chat/history?course_id={course['id']}", headers=other).status_code == 404


def test_roman_urdu_explanation_is_cached(client, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    first = client.post("/api/explain", headers=auth, json={"lesson_id": lesson["id"]}).json()
    assert first["scope"] == "lesson" and first["cached"] is False
    assert "Roman Urdu" in first["markdown"]

    second = client.post("/api/explain", headers=auth, json={"lesson_id": lesson["id"]}).json()
    assert second["cached"] is True and second["markdown"] == first["markdown"]
    fresh = client.post("/api/explain", headers=auth, json={"lesson_id": lesson["id"], "force": True}).json()
    assert fresh["cached"] is False

    detail = client.get(f"/api/lessons/{lesson['id']}", headers=auth).json()["lesson"]
    assert detail["has_roman_urdu"] is True and detail["notes_roman_urdu"] == fresh["markdown"]


def test_explain_a_highlighted_part(client, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    r = client.post("/api/explain", headers=auth, json={"lesson_id": lesson["id"], "text": "SYN-ACK means the server agrees."})
    assert r.status_code == 200
    assert r.json()["scope"] == "snippet" and "SYN-ACK" in r.json()["markdown"]
    plain = client.post("/api/explain", headers=auth, json={"text": "Big O describes growth."}).json()
    assert plain["scope"] == "snippet"
    assert client.post("/api/explain", headers=auth, json={}).status_code == 422

    other = signup(client, email="other@example.com")
    assert client.post("/api/explain", headers=other, json={"lesson_id": lesson["id"]}).status_code == 404
