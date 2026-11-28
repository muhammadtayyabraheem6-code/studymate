"""Background work: lessons and outlines made after the request has already been answered."""

from __future__ import annotations

import asyncio
import time

import generate
from ai import AIError
from conftest import NETWORKS_SYLLABUS, TCP_TEXT, make_course, make_pdf, signup, topics_of
from factory import create_app
from models import Job


def wait_job(client, auth, job_id: int, timeout: float = 10) -> dict:
    end = time.monotonic() + timeout
    while True:
        job = client.get(f"/api/jobs/{job_id}", headers=auth).json()["job"]
        if job["status"] != "working" or time.monotonic() > end:
            return job
        time.sleep(0.05)


def test_topic_lesson_in_background(client, auth):
    course = make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS)
    topic = topics_of(course)[0]
    r = client.post("/api/lessons", json={"source": "topic", "topic_id": topic["id"], "background": True}, headers=auth)
    assert r.status_code == 202, r.text
    job = r.json()["job"]
    assert job["kind"] == "lesson" and job["title"] == topic["title"] and job["topic_id"] == topic["id"]

    job = wait_job(client, auth, job["id"])
    assert job["status"] == "done" and job["lesson_id"] and job["finished_at"]
    lesson = client.get(f"/api/lessons/{job['lesson_id']}", headers=auth).json()["lesson"]
    assert lesson["topic"]["id"] == topic["id"] and lesson["flashcards"]

    # Listed (also on the home screen) until the student dismisses it.
    assert [j["id"] for j in client.get("/api/jobs", headers=auth).json()["jobs"]] == [job["id"]]
    assert [j["id"] for j in client.get("/api/home", headers=auth).json()["jobs"]] == [job["id"]]
    assert client.delete(f"/api/jobs/{job['id']}", headers=auth).json() == {"ok": True, "stopped": False}
    assert client.get("/api/jobs", headers=auth).json()["jobs"] == []


def test_text_lesson_in_background_is_filed(client, auth):
    make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS)
    r = client.post("/api/lessons", json={"source": "text", "text": TCP_TEXT, "background": True}, headers=auth)
    assert r.status_code == 202
    job = wait_job(client, auth, r.json()["job"]["id"])
    assert job["status"] == "done"
    lesson = client.get(f"/api/lessons/{job['lesson_id']}", headers=auth).json()["lesson"]
    assert lesson["course"]["name"] == "Computer Networks"


def test_background_checks_the_request_first(client, auth):
    r = client.post("/api/lessons", json={"source": "text", "text": "too short", "background": True}, headers=auth)
    assert r.status_code == 422
    r = client.post("/api/lessons", json={"source": "topic", "topic_id": 999, "background": True}, headers=auth)
    assert r.status_code == 404
    r = client.post("/api/lessons", json={"source": "text", "text": TCP_TEXT, "course_id": 999, "background": True}, headers=auth)
    assert r.status_code == 404
    assert client.get("/api/jobs", headers=auth).json()["jobs"] == []


def test_upload_in_background(client, auth):
    pdf = make_pdf("TCP three-way handshake: SYN, SYN-ACK, ACK. Reliable ordered delivery with sequence numbers.")
    r = client.post(
        "/api/lessons/upload",
        files={"file": ("tcp-notes.pdf", pdf, "application/pdf")},
        data={"background": "true"},
        headers=auth,
    )
    assert r.status_code == 202, r.text
    assert r.json()["job"]["title"] == "tcp-notes.pdf" and r.json()["job"]["source"] == "file"
    job = wait_job(client, auth, r.json()["job"]["id"])
    assert job["status"] == "done"
    assert client.get(f"/api/lessons/{job['lesson_id']}", headers=auth).json()["lesson"]["source_name"] == "tcp-notes.pdf"


def test_failed_job_keeps_the_reason(client, auth, monkeypatch):
    course = make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS)

    async def busy(*_args, **_kwargs):
        raise AIError("Gemini is busy right now. Please try again in a minute.", 503)

    monkeypatch.setattr(generate, "study_set_from_topic", busy)
    r = client.post("/api/lessons", json={"source": "topic", "topic_id": topics_of(course)[0]["id"], "background": True}, headers=auth)
    job = wait_job(client, auth, r.json()["job"]["id"])
    assert job["status"] == "failed" and job["error"].startswith("Gemini is busy") and job["lesson_id"] is None


def test_stop_a_running_job(client, auth, monkeypatch):
    course = make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS)

    async def slow(*_args, **_kwargs):
        await asyncio.sleep(30)

    monkeypatch.setattr(generate, "study_set_from_topic", slow)
    r = client.post("/api/lessons", json={"source": "topic", "topic_id": topics_of(course)[0]["id"], "background": True}, headers=auth)
    job_id = r.json()["job"]["id"]
    time.sleep(0.1)
    assert client.get(f"/api/jobs/{job_id}", headers=auth).json()["job"]["status"] == "working"
    assert client.delete(f"/api/jobs/{job_id}", headers=auth).json()["stopped"] is True
    job = wait_job(client, auth, job_id)
    assert job["status"] == "failed" and job["error"] == "Stopped."
    assert client.get("/api/jobs", headers=auth).json()["jobs"] == []


def test_course_outline_in_background(client, auth):
    r = client.post("/api/courses", json={"name": "Operating Systems", "background": True}, headers=auth)
    assert r.status_code == 201, r.text
    course = r.json()["course"]
    assert course["units"] == [] and course["outline_job"]["status"] in ("working", "done")

    job = wait_job(client, auth, course["outline_job"]["id"])
    assert job["status"] == "done" and job["kind"] == "outline" and job["course_id"] == course["id"]
    course = client.get(f"/api/courses/{course['id']}", headers=auth).json()["course"]
    assert len(topics_of(course)) >= 10 and course["outline_source"] == "ai"
    assert course["outline_job"]["status"] == "done"

    client.delete(f"/api/jobs/{job['id']}", headers=auth)
    assert client.get(f"/api/courses/{course['id']}", headers=auth).json()["course"]["outline_job"] is None


def test_rebuild_outline_in_background(client, auth):
    course = make_course(client, auth, "Computer Networks", generate=False)
    r = client.post(f"/api/courses/{course['id']}/outline", json={"syllabus": NETWORKS_SYLLABUS, "background": True}, headers=auth)
    assert r.status_code == 202
    job = wait_job(client, auth, r.json()["job"]["id"])
    assert job["status"] == "done" and job["source"] == "syllabus"
    course = client.get(f"/api/courses/{course['id']}", headers=auth).json()["course"]
    assert "TCP three-way handshake" in [t["title"] for t in topics_of(course)]


def test_jobs_are_private(client, auth):
    r = client.post("/api/courses", json={"name": "Operating Systems", "background": True}, headers=auth)
    job_id = r.json()["course"]["outline_job"]["id"]
    other = signup(client, "sara@example.com", "Sara Khan")
    assert client.get(f"/api/jobs/{job_id}", headers=other).status_code == 404
    assert client.delete(f"/api/jobs/{job_id}", headers=other).status_code == 404
    assert client.get("/api/jobs", headers=other).json()["jobs"] == []


def test_restart_fails_unfinished_jobs(settings, client, auth, app):
    with app.state.Session() as db:
        db.add(Job(user_id=1, kind="lesson", title="Half made", status="working"))
        db.commit()
    restarted = create_app(settings)
    with restarted.state.Session() as db:
        job = db.query(Job).filter_by(title="Half made").one()
        assert job.status == "failed" and "server stopped" in job.error
