Optional first-boot seed: if seed/aftercode.db.gz (or seed/aftercode.db) is present at build time and the data directory has no
database yet, the container copies it in on startup. The .db file itself is never committed.
