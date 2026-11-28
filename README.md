# StudyMate AI

An AI study assistant for university students. Every course gets a semester outline. Any
material (a class recording, a PDF, slides, a YouTube lecture, a photo of notes) becomes notes,
flashcards and a quiz, filed into the right course and topic. Flashcards come back on a
spaced-repetition schedule, the tutor answers questions from all of a course's lessons, and
any lesson can be explained in Roman Urdu.

Web Technologies semester project. FastAPI and SQLite on the server, HTML, Tailwind and plain
JavaScript in the browser, WebGL for the glowing fibres on the landing page and Home, Google Gemini
for the AI, and Groq as the backup when Gemini is busy.

## Run it on Windows

1. Install Python 3.10 or newer from https://www.python.org/downloads/ and tick
   **Add python.exe to PATH** during setup. Skip this if Python is already installed.
   StudyMate needs the standard build; if you also have the free-threaded one
   (`python3.13t`), `run.bat` skips it and uses the standard one.
2. Unzip this folder and double-click **`run.bat`**.
3. The first run installs the packages, which takes a few minutes. Notepad then opens
   `backend\.env`. Paste your Gemini key right after `GEMINI_API_KEY=`, save, and close Notepad.
4. The script checks the key, starts the server and opens http://127.0.0.1:8000 in your browser.

Press `Ctrl+C` in the black window to stop. Next time, double-click `run.bat` again; it starts
in a few seconds. On macOS or Linux, run `sh run.sh` instead. To do every step by hand, see
`backend/README.md`.

**Backup AI (optional).** Gemini is sometimes too busy to answer. Get a free key at
https://console.groq.com (API Keys) and paste it after `GROQ_API_KEY=` in the same file; Groq then
answers whenever Gemini cannot. Restart the server after changing `.env`.

Keep the keys only in `backend\.env`. Never paste them into chat, code or a screenshot.

## Run it in VS Code

1. Run `run.bat` once, as above. It creates `backend\.venv`, installs the packages and makes
   `backend\.env`. Stop it with `Ctrl+C` when the website opens.
2. In VS Code, choose **File → Open Folder** and open this folder (the one with `run.bat`).
   Trust the folder, and install the **Python** extension when VS Code suggests it.
3. Press **F5**. The website starts with the debugger and opens in your browser.
   `Shift+F5` stops it. After changing a Python file, `Ctrl+Shift+F5` restarts it. Changes to
   HTML or JavaScript only need a browser refresh.

Without the debugger, open a terminal (`` Ctrl+` ``) and run:

```
cd backend
.\.venv\Scripts\python.exe main.py --open
```

Always open the website through this server at http://127.0.0.1:8000. The Live Server
extension only serves the files, so login and the AI cannot reach the backend there.

## Using the website

Open http://127.0.0.1:8000 and press **Create your account**. Then:

| Page | What you do there |
| --- | --- |
| **Home** | The next topic to study (the glowing knot in the fibres at the top), your numbers, every course as one line of topics, today's list (cards due, a quiz, notes being made, and your own tasks), where you stopped reading, and your week. |
| **Courses** | Add a course by name, or paste your teacher's outline so the topics follow it. Each course page lists its units and topics: make a lesson for any topic, edit the outline, and **ask the whole course** in the chat on the right. |
| **Studio** | Upload a file (PDF, Word, PowerPoint, Excel, text, photo or audio), **record a lecture**, paste a YouTube link or text, or write a lesson from an outline topic. StudyMate files it into the right course and topic unless you choose. |
| **Lesson** | Notes with diagrams and code, an **English / Roman Urdu** switch, and select any part to have it explained in Roman Urdu. A lesson opens where you stopped reading it last time. Flashcards (Space flips, keys 1 to 4 grade), a 5-question quiz, and a tutor for that lesson. |
| **Review** | All due flashcards across your courses, with Again, Hard, Good and Easy, plus what is coming in the next seven days. |
| **Library** | Every lesson, with search and course filters, and how much of each you have read. |
| **Settings** | Colour theme (Night desk, Lamplight, Aurora, Lagoon or Rose), name, password, AI status, download all your data, log out, delete the account. |
| **Admin** | Only for the admin (the first account, or the emails in `ADMIN_EMAILS`): how many people use StudyMate, whether Gemini and Groq are answering (with **Check now**), AI use over the week, every account with block, unblock and delete, and the latest AI requests with their errors. You can also choose which AI is asked first. |

**On every page** the rabbit button in the bottom corner opens **Ask StudyMate**, a chat about the lesson
or course on screen, or about anything. The sidebar can be made wider or narrower by dragging its right
edge (double-click resets it), and the button next to the logo hides it for a bar along the top.

**Notes and outlines are made in the background.** Gemini can take a few minutes for a long lecture. You do
not have to wait on the page: it shows under **Being made** in the sidebar and on Home, you can go anywhere
or close the browser, and a message with an **Open** link appears when it is ready. The tutor's answers
appear word by word as Gemini writes them. The server window, and the file `backend\studymate.log`, show
how long each Gemini call took (`... answered in 84.2 s`), which tells you whether Gemini itself is slow.

The lecture recorder needs microphone permission. Browsers only allow the microphone on
`localhost`, `127.0.0.1` or an https address, so record on the laptop that runs StudyMate. On a
phone, use its voice recorder and upload the file in the Studio.

For a viva or for testing, every feature is also reachable at http://127.0.0.1:8000/api/docs.

## Folders

| Folder | What is inside |
| --- | --- |
| `backend/` | The FastAPI server, AI, database and 188 tests. See `backend/README.md`. |
| `frontend/` | The landing page (`index.html`, `landing.css`, `landing.js`) and the pages you see after logging in (`app/`). Fonts and the markdown, diagram and code libraries are included, so nothing loads from a CDN. |
| `run.bat`, `run.sh` | One-click setup and start. |
| `.vscode/` | VS Code settings: F5 starts the website, and the editor uses `backend\.venv`. |

## Optional

**Tests.** In the `backend` folder, with the environment active:
`pip install -r requirements-dev.txt`, then `pytest`. They need no key and no internet.

**Changing styles.** The CSS is already built. Only if you edit Tailwind classes in
`frontend/`, install Node.js and run `npm install`, then `npm run css`. While you work,
`npm run css:app` rebuilds on every save. The landing page is plain CSS (`frontend/landing.css`) and
needs no build.

**Colours and motion.** Every colour is in `frontend/theme.css`: the night (`ink`, `panel`, `night`), the text
(`snow`, `haze`, `dim`), the light (`accent`) and the six course lines. The five themes there replace the
night and the light; the course lines stay the same in all of them. "Night desk" (black, one lime light,
Geist) is the default; Settings has the other four. The animations are CSS in
`frontend/app/app.css`, started from `frontend/app/js/motion.js`. Anyone who turns animations off in their
system settings gets none.
