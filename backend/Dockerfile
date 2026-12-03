FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    DATA_DIR=/data

# git is required to read repository history (read-only, bare clones).
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY pyproject.toml ./
COPY app ./app
RUN pip install .

COPY alembic.ini ./
COPY alembic ./alembic
COPY scripts ./scripts
# optional first-boot seed (see seed/README.md)
COPY seed ./seed

# Run as an unprivileged user; /data holds temporary clones and caches.
RUN useradd --create-home --uid 10001 aftercode && mkdir -p /data && chown -R aftercode /data /app
USER aftercode

# Fetch the tree-sitter grammars at build time so analysis works without network access later.
# If the download is unavailable the build still succeeds and analysis falls back to regex parsing.
RUN python -c "import tree_sitter_language_pack as t; t.download(['python','javascript','typescript','tsx','go','rust','java','ruby','c','cpp','csharp','php','kotlin'])" || true

EXPOSE 8000
# Hosts such as Railway assign the port through $PORT; 8000 otherwise.
CMD ["sh", "-c", "DB=\"${DATA_DIR:-/data}/aftercode.db\"; if [ ! -f \"$DB\" ]; then if [ -f seed/aftercode.db.gz ]; then gzip -dc seed/aftercode.db.gz > \"$DB\"; elif [ -f seed/aftercode.db ]; then cp seed/aftercode.db \"$DB\"; fi; fi; uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
