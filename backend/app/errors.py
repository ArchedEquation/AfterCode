"""Application errors and the single error envelope every endpoint returns.

    {"error": {"code": "repository_not_found", "message": "...", "details": {...}}}
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger(__name__)


class AppError(Exception):
    status_code = 500
    code = "internal_error"

    def __init__(self, message: str, *, details: dict[str, Any] | None = None):
        super().__init__(message)
        self.message = message
        self.details = details or {}


class InvalidRepositoryURL(AppError):
    status_code = 422
    code = "invalid_repository_url"


class RepositoryNotFound(AppError):
    status_code = 404
    code = "repository_not_found"


class RepositoryNotAccessible(AppError):
    status_code = 403
    code = "repository_not_accessible"


class RepositoryTooLarge(AppError):
    status_code = 413
    code = "repository_too_large"


class RateLimited(AppError):
    status_code = 429
    code = "github_rate_limited"


class UpstreamError(AppError):
    status_code = 502
    code = "upstream_error"


class NotFound(AppError):
    status_code = 404
    code = "not_found"


class Conflict(AppError):
    status_code = 409
    code = "conflict"


class NotReady(AppError):
    status_code = 409
    code = "analysis_not_ready"


class LLMError(AppError):
    status_code = 502
    code = "llm_error"


class ModelUnavailable(AppError):
    """A feature that cannot work without a language model (it will not invent a substitute)."""

    status_code = 503
    code = "model_unavailable"


def _envelope(code: str, message: str, details: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"error": {"code": code, "message": message, "details": details or {}}}


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code, content=_envelope(exc.code, exc.message, exc.details)
        )

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        issues = [
            {"field": ".".join(str(p) for p in e["loc"][1:]), "message": e["msg"]}
            for e in exc.errors()
        ]
        return JSONResponse(
            status_code=422,
            content=_envelope("validation_error", "Request validation failed.", {"issues": issues}),
        )

    @app.exception_handler(StarletteHTTPException)
    async def _http(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, "http_error")
        return JSONResponse(status_code=exc.status_code, content=_envelope(code, str(exc.detail)))

    @app.exception_handler(Exception)
    async def _unhandled(_: Request, exc: Exception) -> JSONResponse:
        # Never leak internals (paths, tokens, stack traces) to the client.
        logger.exception("unhandled error", exc_info=exc)
        return JSONResponse(
            status_code=500, content=_envelope("internal_error", "An unexpected error occurred.")
        )
