#!/bin/sh
# StudyMate AI: set up and start the website on macOS or Linux.   Run:  sh run.sh
set -e
cd "$(dirname "$0")/backend"

# StudyMate needs the standard Python build; the free-threaded one cannot install some packages yet.
STANDARD='import sys, sysconfig; sys.exit(0 if sys.version_info >= (3, 10) and not sysconfig.get_config_var("Py_GIL_DISABLED") else 1)'

if [ -x .venv/bin/python ] && ! .venv/bin/python -c "$STANDARD" 2>/dev/null; then
  echo "The old Python environment uses the free-threaded Python build. Making a new one ..."
  rm -rf .venv
fi

if [ ! -x .venv/bin/python ]; then
  PY=""
  for candidate in python3.13 python3.12 python3.14 python3.11 python3.10 python3; do
    if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c "$STANDARD" 2>/dev/null; then
      PY="$candidate"
      break
    fi
  done
  if [ -z "$PY" ]; then
    echo "No usable Python was found. Install the standard Python 3.10 or newer (not the free-threaded build)."
    exit 1
  fi
  echo "Creating a Python environment in backend/.venv using: $PY"
  "$PY" -m venv .venv
fi

echo "Checking packages. The first run downloads them and takes a few minutes ..."
.venv/bin/python -m pip install --disable-pip-version-check -q -r requirements.txt

if [ ! -f .env ]; then
  cp .env.example .env
  echo
  echo "Created backend/.env. Open it, paste your Gemini key right after GEMINI_API_KEY="
  echo "save it, then run this script again."
  exit 0
fi

echo
.venv/bin/python check_gemini.py --quick || true
echo
echo "Starting StudyMate. Your browser opens by itself. Press Ctrl+C to stop."
exec .venv/bin/python main.py --open
