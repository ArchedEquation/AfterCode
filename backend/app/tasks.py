"""Background job dispatch.

`TASK_BACKEND=celery` sends work to a Celery worker over Redis (the Docker
Compose setup). `TASK_BACKEND=inline` runs it on a thread pool inside the API
process, for machines without Redis.
"""

from __future__ import annotations

import logging
import uuid
from concurrent.futures import ThreadPoolExecutor

from app.config import get_settings

logger = logging.getLogger(__name__)

_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="summoning")


def enqueue_investigation(repository_id: uuid.UUID, *, analysis_only: bool = False) -> None:
    if get_settings().task_backend == "celery":
        from app.worker import investigate

        investigate.delay(str(repository_id), analysis_only)
        return
    from app.ingestion.pipeline import run_pipeline

    _executor.submit(run_pipeline, repository_id, analysis_only=analysis_only)
