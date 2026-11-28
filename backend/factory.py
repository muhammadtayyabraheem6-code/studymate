"""Builds the FastAPI app. main.py runs it; the tests build their own with test settings."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager
from datetime import timedelta

from fastapi import FastAPI, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from sqlalchemy import delete

import auth
import models  # noqa: F401 - registers the tables on Base.metadata
import usage
from ai import AI, AIError
from config import Settings
from db import Base, add_missing_columns, make_engine, make_sessionmaker
from extract import ExtractError
import jobs
from models import AICall, AppSetting, utcnow
from routes import admin, chat, courses, explain, home, jobs as job_routes, lessons, public, study
from youtube import YouTubeError

VERSION = "2.1.0"
KEEP_AI_ROWS = timedelta(days=180)  # the admin page's record of AI requests
log = logging.getLogger("studymate")


class FrontendFiles(StaticFiles):
    """The website's files. Pages, scripts and styles change whenever StudyMate is updated, so the
    browser is told to check for a newer copy every time (a quick "not modified" when nothing
    changed). Without this it may keep an old page for hours, and an old page with new styles
    looks broken. The libraries in vendor/ never change and may be kept for a week."""

    async def get_response(self, path: str, scope):  # noqa: ANN001, ANN201
        response = await super().get_response(path, scope)
        steady = path.replace("\\", "/").startswith("vendor/")
        response.headers["Cache-Control"] = "public, max-age=604800" if steady else "no-cache"
        return response


def _validation_message(errors: list[dict]) -> str:
    if not errors:
        return "Invalid request."
    first = errors[0]
    loc = [str(p) for p in first.get("loc", []) if p not in ("body", "query", "path", "form")]
    field = (loc[-1] if loc else "").replace("_", " ").capitalize()
    ctx = first.get("ctx") or {}
    kind = first.get("type", "")
    if not field:
        return first.get("msg", "Invalid request.")
    if kind == "missing":
        return f"{field} is required."
    if kind == "string_too_short":
        return f"{field} must be at least {ctx.get('min_length')} characters."
    if kind == "string_too_long":
        return f"{field} can be at most {ctx.get('max_length')} characters."
    return f"{field}: {first.get('msg', 'is not valid')}."


def create_app(settings: Settings | None = None, ai: AI | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    engine = make_engine(settings.database_url)
    Base.metadata.create_all(engine)
    added = add_missing_columns(engine)
    if added:
        log.info("database updated: added %s", ", ".join(added))
    with make_sessionmaker(engine)() as db:
        jobs.fail_leftovers(db)
        db.execute(delete(AICall).where(AICall.at < utcnow() - KEEP_AI_ROWS))
        db.commit()
        first = db.get(AppSetting, "ai_first")

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        saver = asyncio.create_task(recorder.run())
        yield
        saver.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await saver
        recorder.flush()
        groq = getattr(app.state.ai, "groq", None)
        if groq is not None:
            await groq.close()
        engine.dispose()

    app = FastAPI(
        title="StudyMate AI",
        version=VERSION,
        lifespan=lifespan,
        docs_url="/api/docs",
        redoc_url=None,
        openapi_url="/api/openapi.json",
    )
    app.state.settings = settings
    app.state.engine = engine
    app.state.Session = make_sessionmaker(engine)
    app.state.ai = ai or AI(settings)
    app.state.outline_hits = {}  # visitor -> recent demo-outline times (routes/public.py)
    # Every AI request is noted for the admin page: who asked, for what, which model, how long.
    recorder = usage.Recorder(app.state.Session)
    app.state.recorder = recorder
    app.state.ai.record = recorder
    if first is not None and first.value in ("gemini", "groq"):
        app.state.ai.first = first.value  # the admin page's last choice
    app.add_middleware(usage.RequestContext)

    if settings.cors_origins:
        origins = ["*"] if "*" in settings.cors_origins else settings.cors_origins
        # Tokens travel in the Authorization header, never in cookies, so no credentials mode.
        app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["*"], allow_headers=["*"])

    @app.exception_handler(AIError)
    async def _ai_error(_request: Request, exc: AIError):
        return JSONResponse(status_code=exc.status, content={"detail": exc.message, "source": "ai"})

    @app.exception_handler(ExtractError)
    async def _extract_error(_request: Request, exc: ExtractError):
        return JSONResponse(status_code=exc.status, content={"detail": exc.message, "source": "file"})

    @app.exception_handler(YouTubeError)
    async def _youtube_error(_request: Request, exc: YouTubeError):
        return JSONResponse(status_code=exc.status, content={"detail": exc.message, "source": "youtube"})

    @app.exception_handler(Exception)
    async def _unexpected(_request: Request, exc: Exception):
        log.exception("unexpected error", exc_info=exc)
        return JSONResponse(
            status_code=500, content={"detail": "Something went wrong on the server. Please try again."}
        )

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_request: Request, exc: RequestValidationError):
        errors = exc.errors()
        return JSONResponse(
            status_code=422,
            content={"detail": _validation_message(errors), "errors": jsonable_encoder(errors)},
        )

    for module in (auth, courses, lessons, job_routes, study, chat, explain, home, public, admin):
        app.include_router(module.router)

    @app.get("/api/health", tags=["meta"])
    def health():
        return {
            "status": "ok",
            "version": VERSION,
            "ai": app.state.ai.status(),
            "limits": {"max_upload_mb": settings.max_upload_mb},
        }

    @app.api_route(
        "/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False
    )
    def unknown_api(path: str):
        raise HTTPException(404, f"No API endpoint at /api/{path}.")

    if settings.frontend_dir.is_dir():
        app.mount("/", FrontendFiles(directory=settings.frontend_dir, html=True), name="frontend")
    else:
        log.warning("frontend folder not found at %s; serving the API only", settings.frontend_dir)
    return app
