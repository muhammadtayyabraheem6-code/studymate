from __future__ import annotations

from conftest import NETWORKS_SYLLABUS, TCP_TEXT, make_course, make_lesson, signup, topic_named, topics_of


def test_outline_generated_from_name(client, auth):
    course = make_course(client, auth, "  Operating   Systems ", code="CS-330")
    assert course["name"] == "Operating Systems" and course["code"] == "CS-330"
    assert course["outline_source"] == "ai"
    assert 4 <= len(course["units"]) <= 6
    topics = topics_of(course)
    assert 15 <= len(topics) <= 36
    assert all(t["status"] == "todo" for t in topics)
    assert course["topics_total"] == len(topics) and course["topics_covered"] == 0
    assert [u["position"] for u in course["units"]] == list(range(len(course["units"])))


def test_outline_from_pasted_syllabus_keeps_teacher_order(client, auth):
    course = make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS)
    assert course["outline_source"] == "syllabus"
    assert [u["title"] for u in course["units"]] == ["Network basics", "Transport layer"]
    titles = [t["title"] for t in topics_of(course)]
    assert titles == [
        "Network models and the OSI layers",
        "Physical layer and transmission media",
        "TCP three-way handshake",
        "UDP and port numbers",
        "Congestion control",
    ]


def test_empty_course_and_colors_rotate(client, auth):
    first = make_course(client, auth, "Course A", generate=False)
    second = make_course(client, auth, "Course B", generate=False)
    assert first["outline_source"] == "empty" and first["units"] == []
    assert first["color"] == "blue" and second["color"] == "emerald"
    assert second["position"] == first["position"] + 1


def test_list_patch_reorder_delete(client, auth):
    a = make_course(client, auth, "Alpha", generate=False)
    b = make_course(client, auth, "Beta", generate=False)
    listed = client.get("/api/courses", headers=auth).json()["courses"]
    assert [c["name"] for c in listed] == ["Alpha", "Beta"]

    r = client.patch(f"/api/courses/{a['id']}", headers=auth, json={"name": "Alpha 2", "code": "", "color": "violet"})
    assert r.status_code == 200
    assert r.json()["course"]["name"] == "Alpha 2" and r.json()["course"]["code"] is None
    assert r.json()["course"]["color"] == "violet"
    assert client.patch(f"/api/courses/{a['id']}", headers=auth, json={"color": "pink"}).status_code == 422

    r = client.post("/api/courses/reorder", headers=auth, json={"ids": [b["id"], a["id"]]})
    assert [c["name"] for c in r.json()["courses"]] == ["Beta", "Alpha 2"]
    assert client.post("/api/courses/reorder", headers=auth, json={"ids": [b["id"]]}).status_code == 422

    assert client.delete(f"/api/courses/{a['id']}", headers=auth).status_code == 200
    assert client.get(f"/api/courses/{a['id']}", headers=auth).status_code == 404


def test_delete_course_keeps_lessons_unless_asked(client, auth):
    course = make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS)
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT, course_id=course["id"])
    r = client.delete(f"/api/courses/{course['id']}", headers=auth)
    assert r.json() == {"deleted": True, "lessons_deleted": 0, "lessons_kept": 1}
    kept = client.get(f"/api/lessons/{lesson['id']}", headers=auth).json()["lesson"]
    assert kept["course"] is None and kept["topic"] is None and kept["filed_by"] is None

    course = make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS)
    lesson = make_lesson(client, auth, source="text", text=TCP_TEXT, course_id=course["id"])
    r = client.delete(f"/api/courses/{course['id']}?delete_lessons=true", headers=auth)
    assert r.json()["lessons_deleted"] == 1
    assert client.get(f"/api/lessons/{lesson['id']}", headers=auth).status_code == 404


def test_manual_outline_edit_keeps_ids_and_moves_topics(client, auth):
    course = make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS)
    u1, u2 = course["units"]
    tcp = topic_named(course, "TCP three-way handshake")
    lesson = make_lesson(client, auth, source="topic", topic_id=tcp["id"])
    osi = topic_named(course, "Network models and the OSI layers")
    physical = topic_named(course, "Physical layer and transmission media")

    body = {
        "units": [
            {"id": u1["id"], "title": "Basics", "topics": [{"id": osi["id"], "title": "OSI and TCP/IP models"}]},
            {
                "id": u2["id"],
                "title": "Transport",
                "topics": [
                    {"id": tcp["id"], "title": tcp["title"]},
                    {"id": physical["id"], "title": physical["title"]},  # moved from unit 1
                    {"title": "Flow control"},  # new
                ],
            },
            {"title": "Application layer", "topics": [{"title": "HTTP and DNS"}]},
        ]
    }
    r = client.put(f"/api/courses/{course['id']}/outline", headers=auth, json=body)
    assert r.status_code == 200, r.text
    edited = r.json()["course"]
    assert edited["outline_source"] == "manual"
    assert [u["title"] for u in edited["units"]] == ["Basics", "Transport", "Application layer"]
    assert [u["id"] for u in edited["units"][:2]] == [u1["id"], u2["id"]]
    transport = [t["title"] for t in edited["units"][1]["topics"]]
    assert transport == ["TCP three-way handshake", "Physical layer and transmission media", "Flow control"]
    assert edited["units"][1]["topics"][1]["id"] == physical["id"]
    assert topic_named(edited, "OSI and TCP/IP models")["id"] == osi["id"]
    assert len(topics_of(edited)) == 5  # UDP and congestion control were dropped

    still = client.get(f"/api/lessons/{lesson['id']}", headers=auth).json()["lesson"]
    assert still["topic"]["id"] == tcp["id"]  # the lesson kept its topic

    dup = {"units": [{"title": "X", "topics": [{"id": tcp["id"], "title": "a"}, {"id": tcp["id"], "title": "b"}]}]}
    assert client.put(f"/api/courses/{course['id']}/outline", headers=auth, json=dup).status_code == 422


def test_removing_a_topic_unlinks_its_lessons(client, auth):
    course = make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS)
    tcp = topic_named(course, "TCP three-way handshake")
    lesson = make_lesson(client, auth, source="topic", topic_id=tcp["id"])
    keep = [{"title": u["title"], "id": u["id"], "topics": [{"id": t["id"], "title": t["title"]} for t in u["topics"] if t["id"] != tcp["id"]]} for u in course["units"]]
    r = client.put(f"/api/courses/{course['id']}/outline", headers=auth, json={"units": keep})
    assert r.status_code == 200
    moved = client.get(f"/api/lessons/{lesson['id']}", headers=auth).json()["lesson"]
    assert moved["topic"] is None and moved["course"]["id"] == course["id"]
    detail = client.get(f"/api/courses/{course['id']}", headers=auth).json()["course"]
    assert [l["id"] for l in detail["unsorted_lessons"]] == [lesson["id"]]


def test_regenerating_relinks_lessons_by_title(client, auth):
    course = make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS)
    tcp = topic_named(course, "TCP three-way handshake")
    lesson = make_lesson(client, auth, source="topic", topic_id=tcp["id"])
    shorter = "Unit 1: Transport\nWeek 1: TCP three-way handshake\nWeek 2: Sliding windows\n"
    r = client.post(f"/api/courses/{course['id']}/outline", headers=auth, json={"syllabus": shorter})
    assert r.status_code == 200, r.text
    regenerated = r.json()["course"]
    new_tcp = topic_named(regenerated, "TCP three-way handshake")
    assert new_tcp["id"] != tcp["id"]  # ids are never reused
    assert new_tcp["status"] == "started"
    relinked = client.get(f"/api/lessons/{lesson['id']}", headers=auth).json()["lesson"]
    assert relinked["topic"]["id"] == new_tcp["id"]


def test_courses_are_private(client, auth):
    course = make_course(client, auth, "Computer Networks", NETWORKS_SYLLABUS)
    intruder = signup(client, email="intruder@example.com")
    assert client.get(f"/api/courses/{course['id']}", headers=intruder).status_code == 404
    assert client.patch(f"/api/courses/{course['id']}", headers=intruder, json={"name": "x"}).status_code == 404
    assert client.delete(f"/api/courses/{course['id']}", headers=intruder).status_code == 404
    assert client.put(f"/api/courses/{course['id']}/outline", headers=intruder, json={"units": []}).status_code == 404
    assert client.get("/api/courses", headers=intruder).json()["courses"] == []


def test_landing_page_outline_demo_needs_no_account(client):
    r = client.post("/api/outline", json={"name": "  Artificial   Intelligence "})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["name"] == "Artificial Intelligence" and body["mock"] is True
    assert body["units"] >= 4 and len(body["topics"]) >= 15
    assert set(body["topics"][0]) == {"unit", "title"}
    assert client.post("/api/outline", json={"name": "   "}).status_code == 422
    assert client.post("/api/outline", json={"name": "x" * 81}).status_code == 422


def test_landing_page_outline_demo_is_rate_limited(client):
    for _ in range(6):
        assert client.post("/api/outline", json={"name": "Compilers"}).status_code == 200
    r = client.post("/api/outline", json={"name": "Compilers"})
    assert r.status_code == 429 and "Try again" in r.json()["detail"]
