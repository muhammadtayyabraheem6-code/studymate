"""Check that your AI keys and models work before you start the app:

    python check_gemini.py

It asks Gemini and Groq (the backup, if GROQ_API_KEY is set) one tiny question each, then makes
two small requests the way the app does (a course outline and a tutor reply) and prints which
model answered. Your keys are never printed.

run.bat and run.sh use `python check_gemini.py --quick`: only the tiny questions, at most about a
minute, so a busy Gemini never holds up the start of the server.
"""

from __future__ import annotations

import asyncio
import sys
import time

import generate
from ai import AI, AIError
from config import Settings


QUICK_LIMIT_S = 50


async def main(quick: bool = False) -> int:
    settings = Settings.from_env()
    if settings.ai_mode == "mock":
        print("AI_MODE is set to mock in .env, so no real AI is used. Remove that line and try again.")
        return 1
    if not settings.gemini_api_key and not settings.groq_api_key:
        print("GEMINI_API_KEY is empty. Open backend/.env and paste your key after GEMINI_API_KEY=")
        return 1

    ai = AI(settings)
    print(f"Gemini models: {', '.join(ai.models)} · thinking: {ai.thinking}")
    if ai.groq.ready:
        print(f"Groq models (backup): {', '.join(ai.groq.models)}")
    elif ai.groq.problem:
        print(f"Groq: {ai.groq.problem}")
    else:
        print("Groq: no key, so there is no backup. Add GROQ_API_KEY to backend/.env to use one.")
    try:
        results = await asyncio.wait_for(ai.check(), QUICK_LIMIT_S if quick else None)
    except asyncio.TimeoutError:
        print(f"   No answer within {QUICK_LIMIT_S} s. The AI may be busy; StudyMate starts anyway.")
        return 1
    for name, label in (("gemini", "Gemini"), ("groq", "Groq")):
        r = results[name]
        if r["ok"]:
            print(f"   {label:7}OK in {r['seconds']:4.1f}s from {r['model']}")
        elif name == "gemini" and settings.gemini_api_key or name == "groq" and ai.groq.ready:
            print(f"   {label:7}FAILED: {r['message']}")
    if quick:
        return 0 if any(r["ok"] for r in results.values()) else 1
    try:
        start = time.perf_counter()
        units = await generate.outline_from_name(ai, "Computer Networks")
        print(f"1/2 outline   OK in {time.perf_counter() - start:4.1f}s from {ai.last_model}")
        for unit in units[:3]:
            print(f"      {unit['title']}: {', '.join(unit['topics'][:3])}")

        start = time.perf_counter()
        reply = await generate.tutor(ai, "You are a concise tutor.", [], "TCP handshake ek line mein samjhao.")
        print(f"2/2 tutor     OK in {time.perf_counter() - start:4.1f}s from {ai.last_model}")
        print(f"      {reply.strip()[:160]}")
    except AIError as exc:
        print(f"FAILED: {exc.message}")
        return 1
    print("\nThe AI is ready. Start the app with:  python main.py")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(quick="--quick" in sys.argv[1:])))
