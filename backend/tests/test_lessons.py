from __future__ import annotations

import pytest

import youtube
from conftest import (
    TCP_TEXT,
    make_docx,
    make_lesson,
    make_pdf,
    make_pptx,
    make_xlsx,
    signup,
    topic_named,
)

PDF_TEXT = (
    "Normalization removes redundancy from relational tables. First normal form needs atomic "
    "values. Second normal form removes partial dependency on a composite key. Third normal form "
    "removes transitive dependency. Normalization and normal forms keep updates consistent."
)


def upload(client, auth, name, data, ctype="application/octet-stream", **form):
    return client.post(
        "/api/lessons/upload",
        headers=auth,
        files={"file": (name, data, ctype)},
        data={k: str(v) for k, v in form.items()},
    )


def test_topic_lesson_is_filed_into_its_topic(client, auth, two_courses):
    networks, _ = two_courses
    tcp = topic_named(networks, "TCP three-way handshake")
    lesson = make_lesson(client, auth, source="topic", topic_id=tcp["id"])
    assert lesson["title"] == "TCP three-way handshake"
    assert lesson["source_type"] == "topic" and lesson["filed_by"] == "you"
    assert lesson["course"]["id"] == networks["id"] and lesson["topic"]["id"] == tcp["id"]
    assert 8 <= len(lesson["flashcards"]) <= 20 and len(lesson["quiz"]) == 5
    assert "answer_index" not in lesson["quiz"][0] and "explanation" not in lesson["quiz"][0]
    assert all(c["status"] == "new" and c["due"] for c in lesson["flashcards"])
    assert lesson["progress"] == {"notes": False, "cards": False, "quiz": False, "done": 0, "total": 3}

    detail = client.get(f"/api/courses/{networks['id']}", headers=auth).json()["course"]
    assert topic_named(detail, "TCP three-way handshake")["status"] == "started"
    assert detail["topics_covered"] == 1 and detail["lessons"] == 1


def test_pasted_text_is_auto_filed_by_ai(client, auth, two_courses):
    networks, _ = two_courses
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    assert lesson["filed_by"] == "ai"
    assert lesson["course"]["id"] == networks["id"]
    assert lesson["topic"]["title"] == "TCP three-way handshake"
    assert lesson["source_chars"] == len(TCP_TEXT)
    source = client.get(f"/api/lessons/{lesson['id']}/source", headers=auth).json()
    assert source["text"] == TCP_TEXT and source["source_type"] == "text"


def test_unrelated_text_stays_unfiled(client, auth, two_courses):
    text = "Photosynthesis lets plants turn sunlight, water and carbon dioxide into glucose and oxygen."
    lesson = make_lesson(client, auth, source="text", text=text)
    assert lesson["course"] is None and lesson["topic"] is None and lesson["filed_by"] is None


def test_chosen_course_is_respected_and_topic_picked(client, auth, two_courses):
    networks, databases = two_courses
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT, course_id=databases["id"])
    assert lesson["course"]["id"] == databases["id"] and lesson["filed_by"] == "you"
    assert lesson["topic"] is None  # nothing about TCP in the database outline

    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT, course_id=networks["id"], title="My TCP notes")
    assert lesson["title"] == "My TCP notes"
    assert lesson["topic"]["title"] == "TCP three-way handshake"


def test_text_too_short(client, auth):
    r = client.post("/api/lessons", headers=auth, json={"source": "text", "text": "tiny"})
    assert r.status_code == 422


def test_youtube_lesson(client, auth, two_courses, monkeypatch):
    def fake_fetch(url):
        assert youtube.video_id(url) == "dQw4w9WgXcQ"
        return youtube.Video(video_id="dQw4w9WgXcQ", title="TCP explained", text=TCP_TEXT, via="test")

    monkeypatch.setattr(youtube, "fetch", fake_fetch)
    lesson = make_lesson(client, auth, source="youtube", url="https://youtu.be/dQw4w9WgXcQ?t=42")
    assert lesson["source_type"] == "youtube" and lesson["source_name"] == "TCP explained"
    assert lesson["source_url"] == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    assert lesson["topic"]["title"] == "TCP three-way handshake"


def test_youtube_errors_are_readable(client, auth, monkeypatch):
    def blocked(url):
        raise youtube.YouTubeError("YouTube is blocking transcript requests from this network.", 422)

    monkeypatch.setattr(youtube, "fetch", blocked)
    r = client.post("/api/lessons", headers=auth, json={"source": "youtube", "url": "https://youtu.be/dQw4w9WgXcQ"})
    assert r.status_code == 422 and "blocking" in r.json()["detail"]
    r = client.post("/api/lessons", headers=auth, json={"source": "youtube", "url": " "})
    assert r.status_code == 422


def test_lecture_recording_is_transcribed_and_filed(client, auth, two_courses):
    networks, _ = two_courses
    r = upload(client, auth, "Lecture 2026-11-08.webm", b"\x1aE\xdf\xa3" + b"0" * 4000, "audio/webm;codecs=opus", lecture="true")
    assert r.status_code == 201, r.text
    lesson = r.json()["lesson"]
    assert lesson["source_type"] == "lecture" and lesson["source_name"] == "Lecture 2026-11-08.webm"
    assert lesson["course"]["id"] == networks["id"] and lesson["filed_by"] == "ai"
    source = client.get(f"/api/lessons/{lesson['id']}/source", headers=auth).json()["text"]
    assert "three-way handshake" in source

    r = upload(client, auth, "voice-note.m4a", b"0" * 3000, "audio/x-m4a")
    assert r.status_code == 201 and r.json()["lesson"]["source_type"] == "audio"


@pytest.mark.parametrize(
    "name,maker,ctype",
    [
        ("normalization.pdf", lambda: make_pdf(PDF_TEXT), "application/pdf"),
        ("normalization.docx", lambda: make_docx(PDF_TEXT.split(". ")), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        ("normalization.pptx", lambda: make_pptx([("Normalization and normal forms", PDF_TEXT)]), "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        ("normalization.txt", lambda: PDF_TEXT.encode("utf-8"), "text/plain"),
        ("normalization.md", lambda: ("﻿# Notes\n" + PDF_TEXT).encode("utf-8"), "text/markdown"),
    ],
)
def test_documents_are_read_and_filed(client, auth, two_courses, name, maker, ctype):
    _, databases = two_courses
    r = upload(client, auth, name, maker(), ctype)
    assert r.status_code == 201, r.text
    lesson = r.json()["lesson"]
    assert lesson["source_type"] == "file" and lesson["source_name"] == name
    assert lesson["course"]["id"] == databases["id"]
    assert lesson["topic"]["title"] == "Normalization and normal forms"
    source = client.get(f"/api/lessons/{lesson['id']}/source", headers=auth).json()["text"]
    assert "Third normal form" in source


def test_spreadsheet_and_slide_details(client, auth):
    data = make_xlsx([["Student", "Marks"], ["Ali", 41], ["Sana", 47], ["Normalization quiz average", 44]])
    r = upload(client, auth, "marks.xlsx", data)
    assert r.status_code == 201, r.text
    text = client.get(f"/api/lessons/{r.json()['lesson']['id']}/source", headers=auth).json()["text"]
    assert "[Sheet Marks]" in text and "Ali | 41" in text

    r = upload(client, auth, "deck.pptx", make_pptx([("Joins", "Inner joins keep matching rows only, outer joins keep the rest")]))
    text = client.get(f"/api/lessons/{r.json()['lesson']['id']}/source", headers=auth).json()["text"]
    assert "[Slide 1]" in text and "Speaker notes: Say more about Joins" in text


def test_images_and_scanned_pdfs_go_to_the_ai(client, auth, two_courses):
    _, databases = two_courses
    r = upload(client, auth, "whiteboard.jpg", b"\xff\xd8\xff" + b"0" * 500, "image/jpeg")
    assert r.status_code == 201, r.text
    assert r.json()["lesson"]["source_type"] == "image"
    assert r.json()["lesson"]["course"]["id"] == databases["id"]

    r = upload(client, auth, "scan.pdf", make_pdf(None), "application/pdf")
    assert r.status_code == 201, r.text
    text = client.get(f"/api/lessons/{r.json()['lesson']['id']}/source", headers=auth).json()["text"]
    assert "Mock AI" in text  # came from the (mock) model, not the empty text layer


def test_upload_rejections(client, auth):
    r = upload(client, auth, "setup.exe", b"MZ" + b"0" * 100)
    assert r.status_code == 400 and "not supported" in r.json()["detail"]
    r = upload(client, auth, "empty.txt", b"", "text/plain")
    assert r.status_code == 422
    r = upload(client, auth, "big.txt", b"a" * (2 * 1024 * 1024 + 10), "text/plain")
    assert r.status_code == 413 and "2 MB" in r.json()["detail"]
    r = upload(client, auth, "broken.docx", b"this is not a zip file at all" * 10)
    assert r.status_code == 400 and "damaged" in r.json()["detail"]
    r = upload(client, auth, "notes.txt", PDF_TEXT.encode(), "text/plain", course_id="abc")
    assert r.status_code == 422
    r = upload(client, auth, "notes.txt", PDF_TEXT.encode(), "text/plain", course_id="", topic_id="")
    assert r.status_code == 201  # blank form fields mean "not chosen"


def test_list_search_and_filters(client, auth, two_courses):
    networks, databases = two_courses
    tcp = make_lesson(client, auth, source="text", text=TCP_TEXT)
    norm = make_lesson(client, auth, source="text", text=PDF_TEXT)
    loose = make_lesson(client, auth, source="text", text="Photosynthesis turns sunlight into chemical energy in plants.")

    everything = client.get("/api/lessons", headers=auth).json()
    assert everything["total"] == 3
    assert [l["id"] for l in everything["lessons"]] == [loose["id"], norm["id"], tcp["id"]]
    first = everything["lessons"][-1]
    assert first["cards_total"] >= 8 and first["cards_due"] == first["cards_total"] and first["quiz_total"] == 5

    by_course = client.get(f"/api/lessons?course_id={networks['id']}", headers=auth).json()
    assert [l["id"] for l in by_course["lessons"]] == [tcp["id"]]
    unfiled = client.get("/api/lessons?unfiled=true", headers=auth).json()
    assert [l["id"] for l in unfiled["lessons"]] == [loose["id"]]
    found = client.get("/api/lessons?q=SYN-ACK", headers=auth).json()
    assert [l["id"] for l in found["lessons"]] == [tcp["id"]]
    assert client.get("/api/lessons?q=100%25_", headers=auth).json()["total"] == 0  # wildcards are literal
    by_title = client.get("/api/lessons?sort=title&limit=2", headers=auth).json()
    assert by_title["total"] == 3 and len(by_title["lessons"]) == 2


def test_refile_rename_and_mark_read(client, auth, two_courses):
    networks, databases = two_courses
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    udp = topic_named(networks, "UDP and port numbers")

    r = client.patch(f"/api/lessons/{lesson['id']}", headers=auth, json={"topic_id": udp["id"], "title": "  TCP vs UDP "})
    moved = r.json()["lesson"]
    assert moved["topic"]["id"] == udp["id"] and moved["filed_by"] == "you" and moved["title"] == "TCP vs UDP"

    moved = client.patch(f"/api/lessons/{lesson['id']}", headers=auth, json={"course_id": databases["id"]}).json()["lesson"]
    assert moved["course"]["id"] == databases["id"] and moved["topic"] is None

    moved = client.patch(f"/api/lessons/{lesson['id']}", headers=auth, json={"course_id": None}).json()["lesson"]
    assert moved["course"] is None and moved["filed_by"] is None

    read = client.patch(f"/api/lessons/{lesson['id']}", headers=auth, json={"notes_read": True}).json()["lesson"]
    assert read["progress"]["notes"] is True and read["progress"]["done"] == 1
    unread = client.patch(f"/api/lessons/{lesson['id']}", headers=auth, json={"notes_read": False}).json()["lesson"]
    assert unread["progress"]["notes"] is False


def test_lessons_are_private(client, auth, two_courses):
    networks, _ = two_courses
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    other = signup(client, email="other@example.com")
    for method, path in (
        ("GET", f"/api/lessons/{lesson['id']}"),
        ("GET", f"/api/lessons/{lesson['id']}/source"),
        ("DELETE", f"/api/lessons/{lesson['id']}"),
    ):
        assert client.request(method, path, headers=other).status_code == 404
    assert client.get("/api/lessons", headers=other).json()["total"] == 0

    mine = make_lesson(client, other, source="text", text=TCP_TEXT)
    tcp = topic_named(networks, "TCP three-way handshake")
    r = client.patch(f"/api/lessons/{mine['id']}", headers=other, json={"topic_id": tcp["id"]})
    assert r.status_code == 404  # cannot file into someone else's topic
    r = client.post("/api/lessons", headers=other, json={"source": "topic", "topic_id": tcp["id"]})
    assert r.status_code == 404


def test_delete_lesson(client, auth):
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT)
    assert client.delete(f"/api/lessons/{lesson['id']}", headers=auth).json() == {"deleted": True}
    assert client.get(f"/api/lessons/{lesson['id']}", headers=auth).status_code == 404
    assert client.get("/api/review/due", headers=auth).json()["total"] == 0
