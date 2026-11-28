"""Start StudyMate:  python main.py   then open http://127.0.0.1:8000

For auto-reload while editing backend code:  uvicorn main:app --reload
"""

from __future__ import annotations

import logging
from logging.handlers import RotatingFileHandler
from pathlib import Path

from factory import VERSION, create_app

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
# The same lines also go to backend/studymate.log (at most about 1 MB), with the time, so how long
# Gemini took can be checked after the server window is closed.
LOG_FILE = Path(__file__).with_name("studymate.log")
try:
    _file = RotatingFileHandler(LOG_FILE, maxBytes=512_000, backupCount=1, encoding="utf-8")
    _file.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logging.getLogger().addHandler(_file)
except OSError:  # a read-only folder: the server window still shows everything
    pass
app = create_app()


def _banner() -> str:
    s = app.state.settings
    ai = app.state.ai.status()
    if ai["mode"] == "mock":
        ai_line = "MOCK (AI_MODE=mock): answers are placeholders, not real AI"
    elif ai["key_set"]:
        ai_line = f"Gemini, model {ai['model']} (fallbacks: {', '.join(ai['fallbacks']) or 'none'})"
    else:
        ai_line = "NOT READY: add GEMINI_API_KEY to backend/.env and restart"
    return (
        f"\n  StudyMate AI {VERSION}\n"
        f"  Website:  http://{s.host}:{s.port}\n"
        f"  API docs: http://{s.host}:{s.port}/api/docs\n"
        f"  AI:       {ai_line}\n"
    )


if __name__ == "__main__":
    import sys
    import threading
    import webbrowser

    import uvicorn

    s = app.state.settings
    print(_banner(), flush=True)
    status = app.state.ai.status()
    logging.getLogger("studymate").info(
        "started %s: AI %s, model %s, thinking %s", VERSION, status["mode"], status["model"], status["thinking"]
    )
    if "--open" in sys.argv:  # used by run.bat / run.sh: open the browser once the server is up
        threading.Timer(2.0, webbrowser.open, [f"http://{s.host}:{s.port}"]).start()
    uvicorn.run(app, host=s.host, port=s.port)
