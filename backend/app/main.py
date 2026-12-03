"""FastAPI application factory."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app import __version__
from app.api import conversations, experiences, repositories
from app.config import get_settings
from app.db import configure_engine, get_engine
from app.errors import install_error_handlers
from app.llm import analysis_mode
from app.logging_config import configure_logging

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    configure_logging(settings.log_level)
    engine = configure_engine()
    if settings.is_sqlite:
        # The SQLite fallback needs no migration step; PostgreSQL uses Alembic.
        from app.models import Base

        Base.metadata.create_all(engine)
    if settings.task_backend == "inline":
        from app.ingestion.pipeline import recover_interrupted

        if recovered := recover_interrupted():
            logger.warning("marked %s interrupted investigation(s) as failed", recovered)
    if settings.environment != "test":
        from app.db import session_scope
        from app.persona import name_unnamed_ghosts

        with session_scope() as session:
            if unnamed := name_unnamed_ghosts(session):
                logger.info("naming %s ghost(s) that have no persona yet", len(unnamed))
    mode = analysis_mode()
    logger.info("aftercode api started (analysis mode: %s, model: %s, github token: %s)",
                mode["mode"], mode["model"], "yes" if settings.github_token else "no")
    yield


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="Aftercode API",
        version=__version__,
        description="Evidence-first digital archaeology for abandoned software repositories.",
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware, allow_origins=settings.cors_origins, allow_methods=["GET", "POST"],
        allow_headers=["Content-Type"],
    )
    install_error_handlers(app)
    app.include_router(repositories.router)
    app.include_router(experiences.router)
    app.include_router(conversations.router)

    @app.get("/api/health", tags=["system"])
    def health() -> dict:
        with get_engine().connect() as conn:
            conn.execute(text("SELECT 1"))
        settings = get_settings()
        return {
            "status": "ok",
            "version": __version__,
            "database": get_engine().dialect.name,
            "task_backend": settings.task_backend,
            "analysis": analysis_mode(),
            "github_authenticated": bool(settings.github_token),
            "embedding_provider": settings.embedding_provider,
        }

    return app


app = create_app()
