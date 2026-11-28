"""The admin page: who is admin, the totals, AI requests counted per student, blocking and deleting
accounts, the AI order kept across restarts, and old databases getting the new columns."""

from __future__ import annotations

import sqlite3
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from factory import create_app
from conftest import NETWORKS_SYLLABUS, make_course, signup, topic_named


@pytest.fixture
def two(client: TestClient) -> tuple[dict, dict]:
    """The admin (the oldest account) and a student."""
    return signup(client, "tayyab@example.com", "Tayyab"), signup(client, "sara@example.com", "Sara Khan")


def me(client: TestClient, headers: dict) -> dict:
    return client.get("/api/auth/me", headers=headers).json()["user"]


def test_the_oldest_account_is_admin_without_a_list(client, two):
    admin, student = two
    assert me(client, admin)["is_admin"] is True and me(client, student)["is_admin"] is False
    assert client.get("/api/home", headers=admin).json()["user"]["is_admin"] is True
    r = client.get("/api/admin/overview", headers=student)
    assert r.status_code == 403 and "admin" in r.json()["detail"]
    assert client.get("/api/admin/overview").status_code == 401


def test_admin_emails_decide_who_is_admin(settings):
    with TestClient(create_app(replace(settings, admin_emails=["sara@example.com"]))) as client:
        first = signup(client, "tayyab@example.com", "Tayyab")
        sara = signup(client, "sara@example.com", "Sara Khan")
        assert me(client, first)["is_admin"] is False and me(client, sara)["is_admin"] is True
        assert client.get("/api/admin/overview", headers=first).status_code == 403
        assert client.get("/api/admin/overview", headers=sara).json()["admins_by"] == "list"


def test_ai_requests_are_counted_for_the_student_who_asked(client, two):
    admin, student = two
    course = make_course(client, student, "Computer Networks")  # the outline is one AI request
    r = client.get("/api/admin/ai-calls", headers=admin)
    call = r.json()["calls"][0]
    assert call["task"] == "outline" and call["provider"] == "mock" and call["ok"] is True
    assert call["user"] == {"id": me(client, student)["id"], "name": "Sara Khan"}

    people = {u["name"]: u for u in client.get("/api/admin/users", headers=admin).json()["users"]}
    assert people["Sara Khan"]["courses"] == 1 and people["Sara Khan"]["ai_week"] == 1
    assert people["Tayyab"]["is_admin"] and people["Tayyab"]["is_you"] and not people["Sara Khan"]["is_admin"]
    assert people["Sara Khan"]["last_seen_at"] is not None

    overview = client.get("/api/admin/overview?tz_offset=300", headers=admin).json()
    assert overview["totals"]["users"] == 2 and overview["totals"]["courses"] == 1
    assert overview["ai"]["days"][-1]["mock"] >= 1
    assert overview["ai"]["providers"]["gemini"]["state"] == "mock"
    assert any(t["task"] == "outline" for t in overview["ai"]["tasks"])
    assert course["id"]


def test_background_lessons_are_counted_for_their_student(client, two):
    admin, student = two
    course = make_course(client, student, "Computer Networks", NETWORKS_SYLLABUS)
    topic = topic_named(course, "TCP three-way handshake")
    r = client.post("/api/lessons", headers=student, json={"source": "topic", "topic_id": topic["id"], "background": True})
    assert r.status_code == 202, r.text
    job_id = r.json()["job"]["id"]
    for _ in range(100):
        if client.get(f"/api/jobs/{job_id}", headers=student).json()["job"]["status"] != "working":
            break
    calls = client.get("/api/admin/ai-calls", headers=admin).json()["calls"]
    lesson_call = next(c for c in calls if c["task"] == "study_set")
    assert lesson_call["user"]["name"] == "Sara Khan"


def test_search_finds_a_student_by_name_or_email(client, two):
    admin, _student = two
    found = client.get("/api/admin/users?q=SARA", headers=admin).json()
    assert found["total"] == 1 and found["users"][0]["email"] == "sara@example.com"
    assert client.get("/api/admin/users?q=nobody", headers=admin).json()["users"] == []


def test_a_blocked_student_is_logged_out_and_cannot_log_in(client, two):
    admin, student = two
    sara_id = me(client, student)["id"]
    assert client.post(f"/api/admin/users/{sara_id}/block", headers=admin).json() == {"id": sara_id, "blocked": True}
    r = client.get("/api/home", headers=student)
    assert r.status_code == 401 and "blocked" in r.json()["detail"]
    r = client.post("/api/auth/login", json={"email": "sara@example.com", "password": "password123"})
    assert r.status_code == 403 and "blocked" in r.json()["detail"]
    # a wrong password still reads as a wrong password, so blocking reveals nothing to a stranger
    r = client.post("/api/auth/login", json={"email": "sara@example.com", "password": "not-her-password"})
    assert r.status_code == 401
    assert client.get("/api/admin/overview", headers=admin).json()["totals"]["users_blocked"] == 1

    client.post(f"/api/admin/users/{sara_id}/unblock", headers=admin)
    r = client.post("/api/auth/login", json={"email": "sara@example.com", "password": "password123"})
    assert r.status_code == 200


def test_admins_cannot_block_or_delete_themselves(client, two):
    admin, student = two
    my_id = me(client, admin)["id"]
    assert client.post(f"/api/admin/users/{my_id}/block", headers=admin).status_code == 409
    assert client.delete(f"/api/admin/users/{my_id}", headers=admin).status_code == 409
    assert client.post("/api/admin/users/9999/block", headers=admin).status_code == 404
    sara_id = me(client, student)["id"]
    assert client.post(f"/api/admin/users/{sara_id}/block", headers=student).status_code == 403


def test_admins_listed_in_settings_cannot_be_blocked(settings):
    with TestClient(create_app(replace(settings, admin_emails=["a@example.com", "b@example.com"]))) as client:
        a = signup(client, "a@example.com", "Admin A")
        signup(client, "b@example.com", "Admin B")
        b_id = next(u["id"] for u in client.get("/api/admin/users", headers=a).json()["users"] if u["name"] == "Admin B")
        r = client.post(f"/api/admin/users/{b_id}/block", headers=a)
        assert r.status_code == 409 and "Admins" in r.json()["detail"]


def test_deleting_an_account_removes_its_data_but_keeps_the_ai_totals(client, two):
    admin, student = two
    make_course(client, student, "Computer Networks")
    sara_id = me(client, student)["id"]
    assert client.delete(f"/api/admin/users/{sara_id}", headers=admin).json()["deleted"] is True
    assert client.get("/api/home", headers=student).status_code == 401
    overview = client.get("/api/admin/overview", headers=admin).json()
    assert overview["totals"]["users"] == 1 and overview["totals"]["courses"] == 0
    calls = client.get("/api/admin/ai-calls", headers=admin).json()["calls"]
    assert calls and calls[0]["user"] is None  # the request stays, without a name


def test_the_ai_order_is_kept_across_restarts(settings):
    with TestClient(create_app(settings)) as client:
        admin = signup(client)
        assert client.put("/api/admin/ai-first", headers=admin, json={"first": "groq"}).json() == {"first": "groq"}
        assert client.get("/api/health").json()["ai"]["first"] == "groq"
        assert client.put("/api/admin/ai-first", headers=admin, json={"first": "claude"}).status_code == 422
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/health").json()["ai"]["first"] == "groq"


def test_groq_cannot_go_first_without_its_key(settings):
    with TestClient(create_app(replace(settings, ai_mode="gemini", gemini_api_key="k"))) as client:
        admin = signup(client)
        r = client.put("/api/admin/ai-first", headers=admin, json={"first": "groq"})
        assert r.status_code == 409 and "GROQ_API_KEY" in r.json()["detail"]


def test_check_now_in_mock_mode(client, two):
    admin, _ = two
    results = client.post("/api/admin/ai-check", headers=admin).json()["results"]
    assert set(results) == {"gemini", "groq"} and results["gemini"]["ok"] is True


def test_an_old_database_gets_the_new_columns(settings, tmp_path):
    path = tmp_path / "old.db"
    with sqlite3.connect(path) as conn:  # the users table as it was before 25 November
        conn.execute(
            "CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name VARCHAR(80) NOT NULL, "
            "email VARCHAR(254) NOT NULL UNIQUE, password_hash VARCHAR(255) NOT NULL, xp INTEGER NOT NULL, "
            "token_version INTEGER NOT NULL, created_at DATETIME NOT NULL)"
        )
    with TestClient(create_app(replace(settings, database_url=f"sqlite:///{path.as_posix()}"))) as client:
        headers = signup(client)
        assert me(client, headers)["is_admin"] is True
        assert client.get("/api/admin/users", headers=headers).json()["users"][0]["last_seen_at"] is not None
    with sqlite3.connect(path) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(users)")}
    assert {"blocked_at", "last_seen_at"} <= columns


def test_the_admins_checks_are_not_counted_as_use(app, client, two):
    admin, _ = two
    app.state.ai.record({"task": "check", "provider": "gemini", "model": "m", "ok": False, "error": "Gemini is busy right now."})
    app.state.ai.record({"task": "tutor", "provider": "gemini", "model": "m", "ok": True})
    overview = client.get("/api/admin/overview", headers=admin).json()
    gemini = overview["ai"]["providers"]["gemini"]
    assert gemini["today"] == {"calls": 1, "failed": 0, "backups": 0}
    assert [t["task"] for t in overview["ai"]["tasks"]] == ["tutor"]
    assert gemini["last"]["task"] == "tutor"
    calls = client.get("/api/admin/ai-calls", headers=admin).json()["calls"]
    assert {c["task"] for c in calls} == {"check", "tutor"}  # still listed, with the admin's name
