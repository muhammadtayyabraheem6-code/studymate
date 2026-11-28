from __future__ import annotations

from sqlalchemy import func, select

from conftest import TCP_TEXT, make_course, make_lesson, signup
from models import Course, Flashcard, Lesson, User


def test_health_reports_ai_mode(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["ai"]["mode"] == "mock" and body["ai"]["ready"] is True
    assert body["ai"]["model"] == "gemini-3.8-flash"
    assert body["limits"] == {"max_upload_mb": 2}


def test_signup_login_me(client):
    r = client.post("/api/auth/signup", json={"name": "  Sana   Khan ", "email": "Sana@Example.com", "password": "secret-pass"})
    assert r.status_code == 201
    user = r.json()["user"]
    assert user["name"] == "Sana Khan" and user["email"] == "sana@example.com"
    assert user["xp"] == 0 and user["level"] == 1

    r = client.post("/api/auth/login", json={"email": "SANA@example.com ", "password": "secret-pass"})
    assert r.status_code == 200
    token = r.json()["token"]
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200 and me.json()["user"]["email"] == "sana@example.com"


def test_signup_validation_messages(client):
    short = client.post("/api/auth/signup", json={"name": "A", "email": "a@b.co", "password": "short"})
    assert short.status_code == 422
    assert short.json()["detail"] == "Password must be at least 8 characters."

    bad_email = client.post("/api/auth/signup", json={"name": "A", "email": "not-an-email", "password": "longenough"})
    assert bad_email.status_code == 422 and "email" in bad_email.json()["detail"].lower()

    missing = client.post("/api/auth/signup", json={"email": "a@b.co", "password": "longenough"})
    assert missing.status_code == 422 and missing.json()["detail"] == "Name is required."


def test_duplicate_email_and_wrong_password(client):
    signup(client, email="dup@example.com")
    again = client.post("/api/auth/signup", json={"name": "X", "email": "DUP@example.com", "password": "password123"})
    assert again.status_code == 409

    wrong = client.post("/api/auth/login", json={"email": "dup@example.com", "password": "nope-nope"})
    unknown = client.post("/api/auth/login", json={"email": "ghost@example.com", "password": "nope-nope"})
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json()["detail"] == unknown.json()["detail"] == "Wrong email or password."


def test_token_required_and_checked(client):
    assert client.get("/api/courses").status_code == 401
    assert client.get("/api/courses", headers={"Authorization": "Bearer not-a-jwt"}).status_code == 401
    assert client.get("/api/home", headers={"Authorization": "Basic abc"}).status_code == 401


def test_password_change_logs_out_old_tokens(client):
    old = signup(client, email="pw@example.com", password="first-password")
    r = client.post("/api/auth/password", headers=old, json={"current_password": "wrong-one", "new_password": "second-password"})
    assert r.status_code == 403

    r = client.post("/api/auth/password", headers=old, json={"current_password": "first-password", "new_password": "second-password"})
    assert r.status_code == 200
    new = {"Authorization": f"Bearer {r.json()['token']}"}
    assert client.get("/api/auth/me", headers=old).status_code == 401
    assert client.get("/api/auth/me", headers=new).status_code == 200
    assert client.post("/api/auth/login", json={"email": "pw@example.com", "password": "second-password"}).status_code == 200


def test_logout_everywhere(client):
    first = signup(client, email="lo@example.com")
    r = client.post("/api/auth/logout-all", headers=first)
    assert r.status_code == 200
    assert client.get("/api/auth/me", headers=first).status_code == 401
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {r.json()['token']}"}).status_code == 200


def test_update_profile(client, auth):
    r = client.patch("/api/auth/me", headers=auth, json={"name": "Ali  R."})
    assert r.status_code == 200 and r.json()["user"]["name"] == "Ali R."


def test_delete_account_removes_everything(client, app, auth):
    course = make_course(client, auth, "Computer Networks")
    make_lesson(client, auth, source="text", text=TCP_TEXT, course_id=course["id"])
    other = signup(client, email="other@example.com")
    make_course(client, other, "Other course")

    assert client.request("DELETE", "/api/auth/me", headers=auth, json={"password": "wrong-pass"}).status_code == 403
    r = client.request("DELETE", "/api/auth/me", headers=auth, json={"password": "password123"})
    assert r.status_code == 200
    assert client.get("/api/auth/me", headers=auth).status_code == 401

    with app.state.Session() as db:
        assert db.scalar(select(func.count()).select_from(User)) == 1
        assert db.scalar(select(func.count()).select_from(Course)) == 1  # only the other user's
        assert db.scalar(select(func.count()).select_from(Lesson)) == 0
        assert db.scalar(select(func.count()).select_from(Flashcard)) == 0


def test_unknown_api_path_is_json_404(client):
    r = client.get("/api/does-not-exist")
    assert r.status_code == 404
    assert r.json()["detail"] == "No API endpoint at /api/does-not-exist."


def test_frontend_is_served(settings, tmp_path):
    from fastapi.testclient import TestClient

    from factory import create_app

    settings.frontend_dir.mkdir()
    (settings.frontend_dir / "index.html").write_text("<h1>StudyMate</h1>", encoding="utf-8")
    with TestClient(create_app(settings)) as c:
        page = c.get("/")
        assert page.status_code == 200 and "StudyMate" in page.text
        assert c.get("/api/health").json()["status"] == "ok"


def test_unexpected_errors_are_json(app, auth, monkeypatch):
    from fastapi.testclient import TestClient

    import routes.home

    def broken(*args, **kwargs):
        raise RuntimeError("database fell over")

    monkeypatch.setattr(routes.home, "review_numbers", broken)
    with TestClient(app, raise_server_exceptions=False) as c:
        r = c.get("/api/home", headers=auth)
    assert r.status_code == 500
    assert r.json() == {"detail": "Something went wrong on the server. Please try again."}
