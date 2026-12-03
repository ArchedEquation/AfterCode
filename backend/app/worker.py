"""Celery application. Start with:

    celery -A app.worker worker --loglevel=info
"""

from __future__ import annotations

import uuid

from celery import Celery

from app.config import get_settings
from app.logging_config import configure_logging

settings = get_settings()
configure_logging(settings.log_level)

celery_app = Celery("aftercode", broker=settings.redis_url, backend=settings.redis_url)
celery_app.conf.update(
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    task_time_limit=60 * 60,
    task_serializer="json",
    accept_content=["json"],
    result_expires=3600,
)


@celery_app.task(name="aftercode.investigate")
def investigate(repository_id: str, analysis_only: bool = False) -> None:
    from app.ingestion.pipeline import run_pipeline

    run_pipeline(uuid.UUID(repository_id), analysis_only=analysis_only)
