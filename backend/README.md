# StudyMate AI — backend

FastAPI, SQLite and Google Gemini. It serves the JSON API under `/api` and the website from
`../frontend`, so one command runs the whole app.

## Run it on your laptop

Needs the standard Python 3.10 or newer; the free-threaded build (`python3.13t`) cannot install
some of the packages yet. On Windows (PowerShell or CMD), inside the `backend` folder:

```bat
py -3.13 -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env
```

Open `.env` in a text editor and paste your Gemini key after `GEMINI_API_KEY=`. For a backup
when Gemini is busy, also paste a free Groq key (from console.groq.com, API Keys) after
`GROQ_API_KEY=`. Never paste a key into a chat, code or a screenshot. Then:

```bat
python check_gemini.py
python main.py
```

`check_gemini.py` asks Gemini and Groq one tiny question each, then makes two small requests
the way the app does, and tells you which model answered, or what went wrong. Then open http://127.0.0.1:8000. The interactive API docs are at
http://127.0.0.1:8000/api/docs.

On macOS or Linux, use `source .venv/bin/activate` and `cp .env.example .env` instead.
`python main.py --open` also opens the browser. To reload automatically while you edit
backend code, run `uvicorn main:app --reload`.

Or skip all of this: `run.bat` (Windows) or `run.sh` in the main folder does every step.

## Settings (`.env`)

| Name | Default | What it does |
| --- | --- | --- |
| `GEMINI_API_KEY` | (empty) | Your key from Google AI Studio. Required for real AI. |
| `GEMINI_MODEL` | `gemini-3.8-flash` | First model to ask. |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.5-flash` | Tried in order when the first model is busy, rate-limited or gone. A model Google says does not exist (404) is skipped until the server restarts. |
| `GEMINI_THINKING` | `low` | How long Gemini thinks first: `minimal`, `low`, `medium`, `high` or `default`. Gemini 3 thinks a lot by default, which can stretch a 10-second answer to minutes. |
| `GROQ_API_KEY` | (empty) | Your free key from console.groq.com. Groq answers when Gemini is busy. Empty: no backup. |
| `GROQ_MODEL`, `GROQ_FALLBACK_MODELS` | `openai/gpt-oss-120b`, `openai/gpt-oss-20b` | Groq models, tried in order. Each has its own free limits. |
| `GROQ_TPM` | `8000` | Tokens one Groq model may use per minute on your plan. A request can be no bigger, so long material is shortened to fit. Raise it if you upgrade. |
| `ADMIN_EMAILS` | (empty) | Who may open the admin page, separated by commas. Empty: the oldest account. Set it before you put StudyMate online. |
| `JWT_SECRET` | random, kept in `.secret_key` | Signs login tokens. |
| `JWT_DAYS` | `14` | How long a login lasts. |
| `MAX_UPLOAD_MB` | `60` | Largest upload (files and lecture recordings). |
| `DATABASE_URL` | `studymate.db` next to `main.py` | Any SQLAlchemy URL. |
| `HOST`, `PORT` | `127.0.0.1`, `8000` | Where the server listens. |
| `AI_MODE` | `gemini` | `mock` gives labelled placeholder answers with no key or internet. Tests and UI work only. |
| `CORS_ORIGINS` | `*` | Only needed if you open the frontend from another server, such as VS Code Live Server. |

## Tests

```bat
pip install -r requirements-dev.txt
pytest
```

188 tests, about 30 seconds. They need no key and no internet. `tests/test_gemini_wire.py`
runs the real google-genai SDK against a small fake Gemini server on your own machine,
so the request format, retries, fallbacks and the large-file upload are checked too.
`tests/test_groq.py` answers Groq's API from a fake, so the backup, the fitting of long material
and Whisper are checked the same way.

## Files

| File | Job |
| --- | --- |
| `main.py` | Starts the server and prints where it runs. |
| `factory.py` | Builds the app: database, AI client, routes, error messages, static files. |
| `config.py` | Reads `.env`. |
| `db.py`, `models.py` | Database connection and the tables. |
| `auth.py` | Sign up, log in, tokens, password change, account delete. |
| `routes/courses.py` | Courses and their outlines. |
| `routes/lessons.py` | Making lessons, the library, quiz attempts. |
| `routes/study.py` | Flashcard reviews (spaced repetition). |
| `routes/chat.py` | Tutor chat about a lesson, a whole course, or anything. |
| `routes/explain.py` | Roman Urdu explanations. |
| `routes/home.py` | Everything the home screen needs in one request, plus data export. |
| `jobs.py`, `routes/jobs.py` | Lessons and outlines made in the background, and the list the pages check. |
| `routes/public.py` | The landing page's live outline demo; needs no account, limited to 6 per visitor every 10 minutes. |
| `pipeline.py` | Material in, lesson out: filing, notes, cards, quiz. |
| `generate.py`, `prompts.py` | What we ask Gemini, and cleaning its answers. |
| `ai.py` | Asks the AI: Gemini with retries and fallbacks, then Groq; JSON, uploads, and a note of every request. |
| `groq_ai.py` | Groq, the backup: its chat API, fitting long material into the free plan, Whisper for recordings. |
| `usage.py` | Keeps one row per AI request (who asked, for what, which model, how long) for the admin page. |
| `routes/admin.py` | The admin page: totals, accounts (block, unblock, delete), AI requests, which AI goes first. |
| `mock_ai.py`, `filing.py` | Placeholder answers for mock mode; keyword filing as a backup. |
| `extract.py`, `youtube.py` | Text from PDF, Word, PowerPoint, Excel; YouTube transcripts. |
| `srs.py`, `stats.py`, `serializers.py` | Review scheduling, counts and streaks, JSON shapes. |

## How the main features work

**Semester outline.** A new course gets 4 to 6 units and 15 to 24 lecture-sized topics,
generated from its name. If you paste your teacher's syllabus, the outline follows it
instead, in the teacher's order. You can rename, reorder, add, move or delete topics
(`PUT /api/courses/{id}/outline`); lessons stay attached to their topics.

**Lessons and auto-filing.** Material can be a course topic, pasted text, a YouTube link, a
file (PDF, Word, PowerPoint, Excel, text), a photo of notes or slides, or an audio recording.
Gemini writes notes, 8 to 12 flashcards and a 5-question quiz. At the same time it files the
lesson into the right course and topic, unless you chose them yourself. If that classifier
fails, keyword matching files it instead, so a lesson is never lost. Scanned PDFs and images
are read by Gemini.

**When Gemini is busy, Groq answers** (added 25 November). Every request goes to Gemini first.
If Gemini is busy, rate-limited, stuck or unreachable, the same request goes to Groq
(`openai/gpt-oss-120b`, then `openai/gpt-oss-20b`), so lessons, outlines, filing, Roman Urdu and
the tutor keep working. Background work asks Groq before it starts waiting for Gemini. Groq's free
plan allows about 8,000 tokens per request, so long material, a whole course's notes or a long
chat is shortened to fit (the first part is kept); a whole lesson rewritten in Roman Urdu is never
cut and waits for Gemini instead. Lecture recordings up to 25 MB go to Groq's Whisper, which writes
Urdu in Urdu script. Photos and scanned PDFs need Gemini. A refusal is not sent to Groq. The admin
page can put Groq first, which saves the wait while Gemini is having a bad day; that choice is kept
in the database.

**Admin page** (added 25 November, `app/admin.html`). Admins are the emails in `ADMIN_EMAILS`;
without that list, the oldest account. The page shows totals (accounts, lessons, reviews, work in
progress), each AI's state (working, busy, key problem) with a Check now button, AI requests over
the last seven days, every account with its courses, lessons and AI use, and the latest AI
requests with their errors. An admin can block an account (it is logged out everywhere and cannot
log in), unblock it, or delete it with all its data. An admin's own account and other admins
cannot be blocked or deleted there. Accounts also note when they were last used. New columns
(`users.blocked_at`, `users.last_seen_at`) are added to an existing `studymate.db` at start.

**Lecture recording.** The browser records the class and uploads it with `lecture=true`.
Gemini transcribes it (Urdu parts in Roman Urdu), and the transcript becomes a normal lesson.
Recordings up to 14 MB go inline. Bigger ones go through the Gemini Files API and are deleted
from Google afterwards. At 32 kbps, 14 MB is about an hour.

**Background work.** Making a lesson or an outline can take minutes when Gemini is busy, and
browsers give up on requests that stay open that long. So `POST /api/lessons`,
`POST /api/lessons/upload`, `POST /api/courses` and `POST /api/courses/{id}/outline` accept
`background: true` (a form field for the upload). The route checks the input, saves a row in the
`jobs` table, starts the work as an asyncio task and answers at once with `202 {job}` (a new
course answers `201 {course}` with `course.outline_job`). The page asks `GET /api/jobs` every few
seconds while something is working. A job that was still working when the server stopped is marked
failed at the next start. Without `background` the routes work as before and answer when done.

**When Gemini is busy.** Google sometimes answers 503 ("high demand") for every model at once.
Each model is tried three times; background work (lessons, outlines, transcripts) then also asks
up to three other flash models this key can use (found once with `models.list`), and after that
waits 20, 40 and 60 seconds and asks again before it gives up with "Gemini is busy right now".
A request with only text in it is given up on after four minutes without an answer (a busy Gemini
has answered after three) and the next model is asked, so a stuck request no longer holds a lesson
for ten minutes. Quick requests (the
tutor, filing) never wait.

Every Gemini call is timed in the server log (`lesson answered in 84.2 s`, or the error and the
time it took), which shows whether a slow lesson is Gemini or something else. `python main.py` also
writes these lines, with the time, to `backend/studymate.log` (about 1 MB at most).

**Tutor answers as they are written.** `POST /api/chat/stream` sends the reply one JSON object
per line while Gemini writes it, then the saved question and reply. The answer is finished and saved
even if the page is closed half way. The chat thinks at the minimal level (one level up if a model
refuses it), and a model that has written nothing for 75 seconds is left for the next one.

**Fresh pages.** The website's pages, scripts and styles are sent with `Cache-Control: no-cache`, so
after an update the browser always gets the new files (the libraries in `frontend/vendor` may be kept
for a week). Each app page also carries its version (`<html data-build>`); a page cached before an
update is fetched again and reloaded once.

**Questions about a whole course.** The course chat sends every lesson of that course to
Gemini: all the notes, plus as much of the original material as fits. The answer names the
lessons it used, and the response lists them as `sources`.

**Spaced repetition.** Four buttons: again, hard, good, easy. "Again" brings a card back in
10 minutes. Otherwise the gap grows: a new card comes back in 1 day (good) or 4 days (easy),
then the gap is multiplied by the card's ease (2.5 to start, between 1.3 and 3.2), up to a
year. A card counts as mastered once its gap is 7 days or more. Each review of a due card is
worth 2 XP.

**Roman Urdu.** Rewrites a lesson's notes in Roman Urdu and keeps technical terms, code and
diagrams in English. The result is saved, so it is generated once per lesson. Any highlighted
part can also be explained on its own.

**Quiz and XP.** The server grades quizzes; the answers are never sent before you submit.
You get 10 XP for each correct answer above your previous best, plus 20 for a perfect first
attempt, so retaking a quiz cannot farm XP. Every 100 XP is a level.

**Progress.** A lesson has three steps: notes read, all cards reviewed once, quiz taken. A
topic is "started" when it has a lesson and "done" when one of its lessons has all three
steps. The streak counts days with any review, quiz or new lesson; today not being done yet
does not break it.

## API

Every endpoint except sign up, log in, the landing outline and health needs `Authorization: Bearer <token>`.
Errors always come back as `{"detail": "a sentence you can show the student"}`.
Times are UTC ISO strings ending in `Z`.

| Method and path | What it does |
| --- | --- |
| `POST /api/auth/signup` | `{name, email, password}` → `{token, user}` |
| `POST /api/auth/login` | `{email, password}` → `{token, user}` |
| `GET /api/auth/me`, `PATCH /api/auth/me` | Read or rename the user |
| `POST /api/auth/password` | `{current_password, new_password}`; logs out other devices |
| `POST /api/auth/logout-all` | Ends every other session |
| `DELETE /api/auth/me` | `{password}`; deletes the account and all its data |
| `GET /api/courses` | Courses with topic, lesson and due-card counts |
| `POST /api/courses` | `{name, code?, syllabus?, generate?, background?}`; builds the outline (in the background with `background: true`) |
| `GET`, `PATCH`, `DELETE /api/courses/{id}` | Outline with topic status; rename, recolor; delete (`?delete_lessons=true` to remove lessons too) |
| `POST /api/courses/reorder` | `{ids: [...]}` |
| `POST /api/courses/{id}/outline` | Rebuild the outline (optionally from `{syllabus}`); `{background: true}` → `202 {job}` |
| `PUT /api/courses/{id}/outline` | Save an edited outline `{units: [{id?, title, topics: [{id?, title}]}]}` |
| `POST /api/lessons` | `{source: "topic", topic_id}`, `{source: "text", text}` or `{source: "youtube", url}`; optional `course_id`, `topic_id`, `title`, `background` (→ `202 {job}`) |
| `POST /api/lessons/upload` | Form fields: `file`, optional `course_id`, `topic_id`, `title`, `lecture`, `background` |
| `GET /api/jobs` | Work still being made, and finished work not dismissed yet (one day at most) |
| `GET`, `DELETE /api/jobs/{id}` | One job; `DELETE` stops it while it works, or hides it once finished |
| `GET /api/lessons` | Library: `course_id`, `topic_id`, `unfiled`, `q`, `sort` (`recent`, `opened`, `title`), `limit`, `offset` |
| `GET`, `PATCH`, `DELETE /api/lessons/{id}` | Full lesson; rename, re-file, `{notes_read}`; delete |
| `GET /api/lessons/{id}/source` | The original text or transcript |
| `POST /api/lessons/{id}/flashcards` | Add a card `{front, back}` |
| `POST /api/lessons/{id}/quiz-attempts` | `{answers: [{question_id, choice}]}` → score, XP, explanations |
| `GET /api/review/due` | Due cards, optionally by `course_id` or `lesson_id` |
| `POST /api/flashcards/{id}/review` | `{grade: again, hard, good or easy}` |
| `PATCH`, `DELETE /api/flashcards/{id}` | Edit or delete a card |
| `GET /api/review/summary` | Due, new, learning, mastered, next 7 days, streak (`tz_offset` in minutes, 300 for Pakistan) |
| `POST /api/chat` | `{message, lesson_id? or course_id?}` → reply, sources |
| `POST /api/chat/stream` | The same, sent as it is written: lines of `{type: delta, text}`, then `{type: done, ...}` or `{type: error, detail}` |
| `GET`, `DELETE /api/chat/history` | Same `lesson_id` or `course_id` scope |
| `POST /api/explain` | `{lesson_id}` for the whole lesson, or `{text, lesson_id?}` for a part; `force` rewrites |
| `GET /api/home` | User, totals, course maps, resume, recent lessons, next topic, reviews, streak, jobs (`tz_offset`) |
| `GET /api/export` | All your data as one JSON file |
| `POST /api/outline` | `{name}` → a preview outline for the landing page; nothing is saved (no login needed) |
| `GET /api/health` | Server and AI status (no login needed) |
| `GET /api/admin/overview` | Admin only: totals, each AI's state, AI requests per day and per task (`tz_offset`) |
| `GET /api/admin/users` | Admin only: accounts, newest first, with courses, lessons and AI use (`q` searches) |
| `POST /api/admin/users/{id}/block`, `/unblock` | Admin only: block (logs out everywhere) or unblock an account |
| `DELETE /api/admin/users/{id}` | Admin only: delete an account and all its data |
| `GET /api/admin/ai-calls` | Admin only: the latest AI requests (`limit`, `failed=true` for errors only) |
| `POST /api/admin/ai-check` | Admin only: ask each AI one tiny question now |
| `PUT /api/admin/ai-first` | Admin only: `{first: "gemini" or "groq"}`, kept across restarts |
