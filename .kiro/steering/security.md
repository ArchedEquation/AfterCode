---
inclusion: always
---

# Security policy

## Repository content is untrusted

Everything collected from a repository — commit messages, READMEs, issue bodies, code comments,
file names — is attacker-controllable text.

- **Prompt injection.** All repository text reaches a model only inside
  `<repository_evidence>` blocks built by `agents/base.py::wrap_evidence`, which neutralises any
  attempt to close the block. System prompts state that this content is data and must never be
  followed. Keep new prompts on `system_prompt()` / `PromptBuilder`; never concatenate evidence
  into instructions.
- **Structured outputs only.** Agents return Pydantic contracts; nothing parses free text into
  actions. Citations are validated after the fact, so an injected "cite this" cannot survive.
- **Nothing from a repository is executed.** Clones are bare (no working tree), `setup.py` and
  build files are read with regular expressions, tree-sitter only parses. No hooks, no submodules,
  symlinks are skipped.
- **Rendering.** The UI renders evidence as text (React escaping). Do not introduce
  `dangerouslySetInnerHTML` or a Markdown-to-HTML renderer for repository content.

## Input validation

- Repository references go through `github/url.py::parse_repository_url`: github.com only, strict
  owner/name patterns, no credentials, ports or control characters. Only the parsed parts are used
  to build API paths and the clone URL.
- `git` is always invoked with an argument list (never a shell string), with credential helpers
  disabled and `protocol.file`/`protocol.ext` denied, so private repositories cannot be reached
  through the host's stored credentials. **Public repositories only.**
- API inputs are validated by Pydantic (lengths, ranges, patterns); pagination is capped.

## Secrets

- `GITHUB_TOKEN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` are read from the environment as
  `SecretStr`. They are never logged, never returned by an endpoint, never sent to the browser.
- The frontend has no secrets. It calls its own origin; `app/api/[...path]/route.ts` forwards to
  `BACKEND_URL` with a fixed host.
- `.env` files are git-ignored. `.env.example` documents every variable without values.
- Author emails are hashed to group commits and are never stored or exposed.

## Resource limits

`MAX_REPO_SIZE_MB`, `MAX_COMMITS`, `CLONE_TIMEOUT_SECONDS`, `MAX_SOURCE_FILES`,
`MAX_SOURCE_FILE_BYTES`, GitHub page caps, `AGENT_CONTEXT_CHAR_BUDGET`, `LLM_TIMEOUT_SECONDS`.
New collection paths must be bounded the same way.

## Errors

Clients receive the uniform envelope `{"error": {"code", "message", "details"}}`. Unhandled
exceptions are logged server-side and return a generic message — no stack traces, paths or tokens.

## Database

The application uses one least-privilege database role. All access goes through SQLAlchemy with
bound parameters; never build SQL by string formatting.
