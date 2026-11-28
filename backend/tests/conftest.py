"""Shared fixtures. Every test gets a fresh SQLite file and the mock AI, so no key or network."""

from __future__ import annotations

import io
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from config import Settings  # noqa: E402
from factory import create_app  # noqa: E402

NETWORKS_SYLLABUS = """
Computer Networks, Fall semester
Grading: mids 30 marks, finals 50 marks
Unit 1: Network basics
Week 1: Network models and the OSI layers
Week 2: Physical layer and transmission media
Unit 2: Transport layer
Week 3: TCP three-way handshake
Week 4: UDP and port numbers
Week 5: Congestion control
Textbook: Kurose and Ross
"""

DATABASE_SYLLABUS = """
Unit 1: Relational design
1. Entity relationship diagrams
2. Normalization and normal forms
Unit 2: Querying
3. SQL joins and subqueries
4. Transactions and ACID properties
"""

TCP_TEXT = (
    "The TCP three-way handshake opens a connection. The client sends SYN, the server answers "
    "with SYN-ACK, and the client replies ACK. After the handshake TCP gives reliable, ordered "
    "delivery. TCP uses sequence numbers so that lost segments can be sent again."
)


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        ai_mode="mock",
        database_url=f"sqlite:///{(tmp_path / 'test.db').as_posix()}",
        jwt_secret="test-secret-" + "x" * 40,
        frontend_dir=tmp_path / "frontend",
        max_upload_mb=2,
    )


@pytest.fixture
def app(settings: Settings):
    return create_app(settings)


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        yield c


def signup(client: TestClient, email: str = "ali@example.com", name: str = "Ali Raza", password: str = "password123") -> dict:
    r = client.post("/api/auth/signup", json={"name": name, "email": email, "password": password})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


@pytest.fixture
def auth(client: TestClient) -> dict:
    return signup(client)


def make_course(client: TestClient, auth: dict, name: str, syllabus: str | None = None, **extra) -> dict:
    body = {"name": name, **extra}
    if syllabus:
        body["syllabus"] = syllabus
    r = client.post("/api/courses", json=body, headers=auth)
    assert r.status_code == 201, r.text
    return r.json()["course"]


def topics_of(course: dict) -> list[dict]:
    return [t for u in course["units"] for t in u["topics"]]


def topic_named(course: dict, title: str) -> dict:
    return next(t for t in topics_of(course) if t["title"] == title)


@pytest.fixture
def two_courses(client: TestClient, auth: dict) -> tuple[dict, dict]:
    return (
        make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS, code="CS-342"),
        make_course(client, auth, "Database Systems", DATABASE_SYLLABUS),
    )


def make_lesson(client: TestClient, auth: dict, **body) -> dict:
    r = client.post("/api/lessons", json=body, headers=auth)
    assert r.status_code == 201, r.text
    return r.json()["lesson"]


def make_pdf(text: str | None) -> bytes:
    """A tiny valid PDF. With text=None it has no text layer, like a scanned page."""
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>"]
    if text:
        stream = f"BT /F1 11 Tf 40 720 Td ({text}) Tj ET".encode("latin-1")
        objects += [
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
            b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        ]
    else:
        objects.append(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>")
    out, offsets = b"%PDF-1.4\n", []
    for i, obj in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + obj + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    out += b"".join(b"%010d 00000 n \n" % off for off in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)
    return out


def make_docx(paragraphs: list[str]) -> bytes:
    import docx

    d = docx.Document()
    for p in paragraphs:
        d.add_paragraph(p)
    table = d.add_table(rows=1, cols=2)
    table.rows[0].cells[0].text = "Normal form"
    table.rows[0].cells[1].text = "Rule"
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def make_pptx(slides: list[tuple[str, str]]) -> bytes:
    from pptx import Presentation

    deck = Presentation()
    for title, body in slides:
        slide = deck.slides.add_slide(deck.slide_layouts[1])
        slide.shapes.title.text = title
        slide.placeholders[1].text = body
        slide.notes_slide.notes_text_frame.text = f"Say more about {title}"
    buf = io.BytesIO()
    deck.save(buf)
    return buf.getvalue()


def make_xlsx(rows: list[list]) -> bytes:
    import openpyxl

    book = openpyxl.Workbook()
    sheet = book.active
    sheet.title = "Marks"
    for row in rows:
        sheet.append(row)
    buf = io.BytesIO()
    book.save(buf)
    return buf.getvalue()
